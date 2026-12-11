// One copy per game. Groups ROM paths by system family + loose title, keeps the best copy,
// and drops the rest plus non-English releases. Pure: used by dedupe.js and the upload stager.
// Rules in metadata/copies.txt ("keep <regex>" / "drop <regex>") override the ranking.
const fs = require("fs");
const path = require("path");
const { buildGameDoc, titleKey } = require("./parse");

// Folders that hold the same games (GB titles turn up in gbc folders and vice versa).
const FAMILY = { gbc: "gb", gbch: "gbh", sfc: "snes", famicom: "nes", genesis: "megadrive", "megadrive-japan": "megadrive" };
const ENGLISH = new Set(["USA", "World", "Europe", "UK", "Australia", "Canada"]);
// GoodTools-style short region codes, e.g. "Final Fantasy V (J)".
const CODE_ENGLISH = new Set(["U", "E", "UE", "JU", "JUE", "W", "A", "UK"]);
const CODE_OTHER = new Set(["J", "F", "G", "S", "I", "B", "K", "C", "Ch", "D", "Nl", "Sw", "FC", "FN", "Gr", "Hk"]);
const BAD = /\b(beta|proto(type)?|demo|sample|pirate|kiosk|debug)\b/i;
const LANG = /^[A-Z][a-z](\+?[A-Z][a-z])*$/; // "En", "Fr", "Pt-BR" style language-list pieces
// Translation tags and region-named folders like "# PT-BR #" or "# SUPER FAMICOM (JP) #".
const NON_ENGLISH_MARK = /PT-BR|\(JP\)|\[T-(?!En)[^\]]*\]|\((BR|T-(?!En)[^)]*)\)/i;

const RULES_FILE = path.join(__dirname, "..", "metadata", "copies.txt");

/** Reads "keep <regex>" / "drop <regex>" lines. Missing file means no rules. */
function loadRules(file = RULES_FILE) {
  const rules = { keep: [], drop: [] };
  if (!fs.existsSync(file)) return rules;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(keep|drop)\s+(.+)$/.exec(line);
    if (!m) throw new Error(`${file}: can't read "${line}" (expected "keep <regex>" or "drop <regex>")`);
    rules[m[1]].push(new RegExp(m[2], "i"));
  }
  return rules;
}

/**
 * Non-English: a translation tag or region folder, a language list without English, or only
 * non-English regions. Japan counts as non-English; add a keep rule for Japan-only games you want.
 */
function foreign(d) {
  if (NON_ENGLISH_MARK.test(d.path)) return true;
  const langs = d.flags.flatMap((f) => f.split(",").map((s) => s.trim())).filter((s) => LANG.test(s));
  if (langs.length) return !langs.includes("En");
  if (d.regions.some((r) => ENGLISH.has(r)) || d.flags.some((f) => CODE_ENGLISH.has(f))) return false;
  return d.regions.length > 0 || d.flags.some((f) => CODE_OTHER.has(f));
}

/** Higher is better. */
function rank(d) {
  const r = d.regions;
  let s = r.includes("USA") ? 40 : r.includes("World") ? 35 : r.some((x) => ENGLISH.has(x)) ? 30
    : r.length === 0 ? 20 : 0;
  if (d.flags.some((f) => BAD.test(f))) s -= 100;
  const rev = d.flags.map((f) => /^Rev\s*([A-Z]|\d+)$/i.exec(f)).find(Boolean);
  if (rev) s += /\d/.test(rev[1]) ? Number(rev[1]) : rev[1].toUpperCase().charCodeAt(0) - 64;
  if (d.path.split("/").length === 3) s += 5; // straight in the system folder: the curated copy
  return s;
}

const byRank = (a, b) => b.rank - a.rank || a.path.length - b.path.length || a.path.localeCompare(b.path);

/**
 * `paths` are bucket-style object names (roms/<folder>/...). Non-game paths are ignored.
 * Returns { keep: [doc], drop: [{ ...doc, reason, keptAs }] }. `protect(doc)` keeps a copy no matter what.
 */
function pickCopies(paths, { rules = { keep: [], drop: [] }, protect = () => false } = {}) {
  const groups = new Map();
  for (const p of paths) {
    const d = buildGameDoc(p, 0);
    if (!d || !d.supported) continue;
    const key = `${FAMILY[d.folder] || d.folder}|${titleKey(d.file)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...d, key, rank: rank(d), foreign: foreign(d) });
  }

  // Numbered/untagged copies often shorten the title ("003 Pokemon-Yellow Version" vs
  // "Pokemon - Yellow Version - Special Pikachu Edition (USA, Europe)"). Fold a 3+ word untagged
  // key into the one longer title in its family that starts with it.
  for (const [key, copies] of groups) {
    if (copies.some((c) => c.regions.length || c.flags.length)) continue;
    const [fam, title] = key.split("|");
    if (title.split(" ").length < 3) continue;
    const longer = [...groups.keys()].filter((k) => k !== key && k.startsWith(`${fam}|${title} `));
    if (longer.length !== 1) continue;
    groups.get(longer[0]).push(...copies);
    groups.delete(key);
  }

  const keep = [], drop = [];
  for (const copies of groups.values()) {
    copies.sort(byRank);
    copies.forEach((c) => { c.key = copies[0].key; });
    const best = copies.find((c) => !c.foreign) || null;
    for (const c of copies) {
      const forced = rules.keep.some((re) => re.test(c.path)) ? "rule"
        : protect(c) ? "protected" : null;
      let reason = null;
      if (rules.drop.some((re) => re.test(c.path))) reason = "drop rule";
      else if (c.foreign) reason = "not English";
      else if (c !== best) reason = "another copy is better";
      if (forced || !reason) keep.push({ ...c, keptBy: forced });
      else drop.push({ ...c, reason, keptAs: reason === "another copy is better" ? best.path : null });
    }
  }
  return { keep, drop, groups: groups.size };
}

module.exports = { pickCopies, loadRules, foreign, rank };
