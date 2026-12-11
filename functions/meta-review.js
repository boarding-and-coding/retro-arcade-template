// Hand corrections for gameMeta: metadata/overrides.json (committed) and art files in metadata/art/.
// Also the review spreadsheet round trip: export every game's current meta to CSV, edit it in
// Numbers/Excel/Sheets, and apply the edited cells back into overrides.json.
// Pure helpers; import-gamelists.js does the bucket and Firestore work.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const META_DIR = path.join(__dirname, "..", "metadata");
const OVERRIDES_FILE = path.join(META_DIR, "overrides.json");
const ART_DIR = path.join(META_DIR, "art");
const ART_EXT = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

// Text fields as stored. year is a number; rating is stored 0-1 but written 0-10 by people.
const FIELDS = ["desc", "developer", "publisher", "genre", "players", "year", "rating"];
const COLUMNS = ["path", "system", "title", "needs", "art", "art_source", ...FIELDS, "desc_source"];

const stem = (p) => path.posix.basename(p).replace(/\.[^.]+$/, "");

function loadOverrides(file = OVERRIDES_FILE) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

function saveOverrides(overrides, file = OVERRIDES_FILE) {
  const sorted = Object.fromEntries(Object.keys(overrides).sort().map((k) => [k, overrides[k]]));
  fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

/** One override value -> stored value. "" clears the field. */
function storedValue(field, v) {
  if (v === "" || v === null || v === undefined) return null;
  if (field === "year") return Number(v) || null;
  if (field === "rating") return Math.min(Math.max(Number(v) / 10, 0), 1) || null;
  return String(v);
}

/** Stored value -> what people read and type (rating 0-10, one decimal). */
function shownValue(field, v) {
  if (v === null || v === undefined) return "";
  if (field === "rating") return String(Math.round(v * 100) / 10);
  return String(v);
}

/** Art convention: metadata/art/<folder>/<rom file name without extension>.<png|jpg|...>. */
function conventionArt(game, artDir = ART_DIR) {
  const dir = path.join(artDir, game.folder);
  if (!fs.existsSync(dir)) return null;
  const want = stem(game.path);
  const hit = fs.readdirSync(dir).find((f) => stem(f) === want && ART_EXT[path.extname(f).toLowerCase()]);
  return hit ? `${game.folder}/${hit}` : null;
}

/**
 * Applies overrides to `meta` (gameId -> doc) in place. Returns art uploads to do,
 * [{ game, from: "https://..." | "<file under metadata/art>" }], and override paths with no game.
 */
function applyOverrides(games, meta, overrides, empty, artDir = ART_DIR) {
  const art = [];
  const byPath = new Map([...games.values()].map((g) => [g.path, g]));
  const unknown = Object.keys(overrides).filter((p) => !byPath.has(p));
  for (const game of games.values()) {
    const o = overrides[game.path] || {};
    const from = o.art || conventionArt(game, artDir);
    if (!Object.keys(o).length && !from) continue;
    const doc = { ...empty, ...meta.get(game.id) };
    for (const f of FIELDS) if (f in o) doc[f] = storedValue(f, o[f]);
    if (from) art.push({ game, from });
    meta.set(game.id, doc);
  }
  return { art, unknown };
}

/** Where an art upload lands, its content type, and a signature to skip unchanged re-uploads. */
function artTarget({ game, from }, artDir = ART_DIR) {
  if (/^https?:\/\//i.test(from)) {
    const ext = (/\.(png|jpe?g|webp|gif)(\?|$)/i.exec(from)?.[1] || "png").toLowerCase().replace("jpeg", "jpg");
    return { dest: `art/${game.id}.${ext}`, contentType: ART_EXT[`.${ext}`], source: from };
  }
  const file = path.join(artDir, from);
  if (!fs.existsSync(file)) throw new Error(`art file not found: metadata/art/${from} (for ${game.path})`);
  const ext = path.extname(file).toLowerCase();
  if (!ART_EXT[ext]) throw new Error(`unsupported art type: ${from}`);
  const data = fs.readFileSync(file);
  const md5 = crypto.createHash("md5").update(data).digest("hex");
  return { dest: `art/${game.id}${ext === ".jpeg" ? ".jpg" : ext}`, contentType: ART_EXT[ext], source: `file:${from}:${md5}`, data };
}

// ---- CSV (RFC 4180; UTF-8 BOM so Excel reads accents) ----

function toCsv(rows) {
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return `﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

function parseCsv(text) {
  text = text.replace(/^﻿/, "");
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

// ---- Review spreadsheet ----

function artSource(doc, override, artMeta) {
  if (!doc?.art) return "none";
  if (override) return "override";
  if (doc.art.startsWith("art/")) return (artMeta.get(doc.art) || "").startsWith("libretro:") ? "libretro" : "bucket art/";
  return "scraper";
}

/** One row per game, sorted by folder then title. */
function reviewRows(games, meta, overrides, artMeta) {
  const rows = [...games.values()].sort((a, b) => a.folder.localeCompare(b.folder) || a.sortTitle.localeCompare(b.sortTitle));
  return [COLUMNS, ...rows.map((g) => {
    const d = meta.get(g.id) || {};
    const o = overrides[g.path] || {};
    const needs = [!d.art && "art", !d.desc && "desc"].filter(Boolean).join(" ");
    return [g.path, g.systemName, g.title, needs, d.art || "", artSource(d, o.art || conventionArt(g), artMeta),
      ...FIELDS.map((f) => shownValue(f, d[f])), d.source || ""];
  })];
}

const norm = (v) => String(v ?? "").replace(/\r\n?/g, "\n").trim();
// Spreadsheets turn "1-2" into a date; reject anything that isn't a player count.
const VALID = {
  players: (v) => /^\d+(\s*-\s*\d+)?\+?$/.test(v),
  year: (v) => /^\d{4}$/.test(v),
  rating: (v) => Number(v) >= 0 && Number(v) <= 10,
};

/**
 * Compares an edited review sheet with the current meta and merges changed cells into `overrides`.
 * Returns { changes: [{ path, field, from, to }], warnings: [string] }.
 */
function applyReview(csvText, games, meta, overrides) {
  const [head, ...rows] = parseCsv(csvText);
  const col = Object.fromEntries(head.map((h, i) => [h.trim(), i]));
  if (!("path" in col)) throw new Error("review sheet needs its header row (path, system, title, ...)");
  const byPath = new Map([...games.values()].map((g) => [g.path, g]));
  const changes = [], warnings = [];
  for (const r of rows) {
    const p = norm(r[col.path]);
    const g = byPath.get(p);
    if (!g) { warnings.push(`no game at ${p}`); continue; }
    const d = meta.get(g.id) || {};
    for (const f of [...FIELDS, "art"]) {
      if (!(f in col)) continue;
      const now = f === "art" ? norm(d.art) : norm(shownValue(f, d[f]));
      const to = norm(r[col[f]]);
      if (to === now || (["year", "rating"].includes(f) && to && Number(to) === Number(now))) continue;
      if (to && VALID[f] && !VALID[f](to)) { warnings.push(`${p}: ${f} "${to}" doesn't look right, skipped`); continue; }
      if (f === "art" && to && !/^https?:\/\//i.test(to) && !fs.existsSync(path.join(ART_DIR, to))) {
        warnings.push(`${p}: art must be an image URL or a file under metadata/art/, got "${to}"`); continue;
      }
      if (f === "art" && !to) { warnings.push(`${p}: clearing art isn't supported, skipped`); continue; }
      overrides[p] = { ...overrides[p], [f]: to };
      changes.push({ path: p, field: f, from: now, to });
    }
  }
  return { changes, warnings };
}

module.exports = {
  FIELDS, OVERRIDES_FILE, ART_DIR, loadOverrides, saveOverrides, applyOverrides, artTarget,
  toCsv, parseCsv, reviewRows, applyReview, storedValue, shownValue,
};
