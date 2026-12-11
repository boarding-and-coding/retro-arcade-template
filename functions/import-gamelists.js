#!/usr/bin/env node
// Imports descriptions and cover art into the Firestore `gameMeta` collection (doc ID = games doc ID).
// Sources, in order: EmulationStation-style gamelist.xml files in the bucket, scraper art uploaded
// next to the ROMs, and (with --fetch-art) libretro-thumbnails box art copied into art/{gameId}.png.
// Hand corrections in metadata/overrides.json and metadata/art/ win over all of these (meta-review.js).
// Separate from `games` so the indexer's set() never wipes it.
// Usage: node import-gamelists.js <project-id> [--dry-run] [--fetch-art]
//        node import-gamelists.js <project-id> --export-review metadata/review.csv
//        node import-gamelists.js <project-id> --apply-review metadata/review.csv [--dry-run]
const fs = require("fs");
const path = require("path").posix;
const review = require("./meta-review");
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const { buildGameDoc, titleKey } = require("./parse");

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const THUMBS = "https://thumbnails.libretro.com";

// Folders whose gamelists and thumbnails overlap (GB games often live in gbc lists, etc.).
const RELATED = {
  gb: ["gbc"], gbc: ["gb"], gbh: ["gb"], gbch: ["gbc"], gbah: ["gba"], ndsh: ["nds"],
  snes: ["sfc"], sfc: ["snes"], snesh: ["snes"], nes: ["famicom"], famicom: ["nes"], nesh: ["nes"],
  megadrive: ["genesis"], genesis: ["megadrive"], genh: ["megadrive"],
};

// parse.js system -> libretro-thumbnails playlist name.
const LIBRETRO = {
  gb: "Nintendo - Game Boy", gbc: "Nintendo - Game Boy Color", gba: "Nintendo - Game Boy Advance",
  nds: "Nintendo - Nintendo DS", nes: "Nintendo - Nintendo Entertainment System",
  famicom: "Nintendo - Nintendo Entertainment System", fds: "Nintendo - Family Computer Disk System",
  snes: "Nintendo - Super Nintendo Entertainment System", sfc: "Nintendo - Super Nintendo Entertainment System",
  n64: "Nintendo - Nintendo 64", virtualboy: "Nintendo - Virtual Boy",
  megadrive: "Sega - Mega Drive - Genesis", genesis: "Sega - Mega Drive - Genesis",
  mastersystem: "Sega - Master System - Mark III", gamegear: "Sega - Game Gear", sega32x: "Sega - 32X",
  segacd: "Sega - Mega-CD - Sega CD", psx: "Sony - PlayStation", pcengine: "NEC - PC Engine - TurboGrafx 16",
  ngp: "SNK - Neo Geo Pocket", ngpc: "SNK - Neo Geo Pocket Color", wonderswan: "Bandai - WonderSwan",
  wonderswancolor: "Bandai - WonderSwan Color", atari2600: "Atari - 2600", atari7800: "Atari - 7800",
  atarilynx: "Atari - Lynx", colecovision: "Coleco - ColecoVision",
};
const LIBRETRO_RELATED = { gb: ["gbc"], gbc: ["gb"] };

function decode(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** gamelist.xml is flat and simple, so a regex parse avoids a dependency. */
function parseGamelist(xml) {
  return [...xml.matchAll(/<game\b[^>]*>([\s\S]*?)<\/game>/g)].map(([, body]) => {
    const g = {};
    for (const [, tag, value] of body.matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)) g[tag] = decode(value).trim();
    return g;
  });
}

/** Resolves a gamelist-relative path ("./x/y.png") to a bucket object name. */
function resolve(dir, rel) {
  return rel ? path.normalize(path.join(dir, rel)) : null;
}

const stem = (p) => path.basename(p).replace(/\.[^.]+$/, "");

const tagsOf = (name) => [...stem(name).matchAll(/\(([^)]+)\)/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()));

/** Higher is better: same file name, then shared region, then a USA/World release. */
function score(game, candidateName) {
  if (stem(candidateName) === stem(game.path)) return 100;
  const tags = tagsOf(candidateName);
  let s = 0;
  if (game.regions.some((r) => tags.includes(r))) s += 10;
  if (tags.includes("USA") || tags.includes("World")) s += 5;
  if (tags.includes("Europe")) s += 2;
  if (/beta|proto|demo|sample|pirate/i.test(candidateName)) s -= 20;
  return s;
}

/** Fallback when a gamelist has no usable <image>: scraper art named after the ROM in a sibling folder. */
function findArt(objectName, imagesByDir) {
  const dir = path.dirname(objectName);
  const base = stem(objectName);
  const candidates = ["downloaded_images", "media/images", "images", "boxart"]
    .flatMap((sub) => imagesByDir.get(path.join(dir, sub)) || []);
  const named = candidates.filter((f) => path.basename(f).startsWith(base));
  return named.find((f) => stem(f) === base)
    || named.find((f) => /boxart|cover/i.test(f))
    || named.find((f) => /mix/i.test(f))
    || named[0] || null;
}

function year(releasedate) {
  const m = /^(\d{4})/.exec(releasedate || "");
  return m ? Number(m[1]) : null;
}

/** ES uses 0-1; some scrapers write 0-10. Stored as 0-1, null when unrated. */
function rating(r) {
  const n = Number(r);
  if (!n || n < 0) return null;
  return Math.min(n > 1 ? n / 10 : n, 1);
}

// The R36 gamelists come from a Brazilian build: translate their genres to English.
const GENRES = {
  "Aventura": "Adventure", "Ação": "Action", "Luta": "Fighting", "Quebra-cabeças": "Puzzle",
  "Jogos de RPG": "RPG", "Aventura-Jogos de RPG": "RPG", "Luta-Jogos de RPG": "RPG",
  "Shoot'em Up-Jogos de RPG": "RPG", "Jogos de RPG-Ação / Aventura-Ação": "Action RPG",
  "Aventura-Ação": "Action Adventure", "Ação-Aventura": "Action Adventure",
  "Ação / Aventura-Ação": "Action Adventure", "Variados-Ação": "Action",
};
const genre = (g) => (g ? GENRES[g] || g : null);

/** Repairs scraper damage: UTF-8 read as Latin-1, and dashes/Japanese turned into "?". */
function cleanText(s) {
  if (!s) return null;
  if (/Ã./.test(s)) s = Buffer.from(s, "latin1").toString("utf8");
  return s
    .replace(/\s*\(\?{2,}[^)]*\)/g, "")
    .replace(/ \? /g, " — ")
    .replace(/([a-z])\?([a-z])/g, "$1—$2");
}

/** Flags gamelist text that is still Portuguese so it can get an English override. */
const looksPortuguese = (s) =>
  /(?<!\p{L})(não|são|é|jogador|jogo|lançado|também|chamado|ventos)(?!\p{L})|ção(?!\p{L})/iu.test(s || "");

const EMPTY = { desc: null, developer: null, publisher: null, genre: null, players: null,
  year: null, rating: null, art: null, source: null };

/**
 * Pure matching step. `files` is [{ name, size }] for everything under roms/ and art/;
 * `lists` is [{ name, xml }] for each gamelist.xml. Returns { games, meta, stats }.
 */
function buildMeta(files, lists) {
  const names = new Set(files.map((f) => f.name));
  const games = new Map();
  for (const f of files) {
    const d = buildGameDoc(f.name, f.size);
    if (d && d.supported) games.set(f.name, d);
  }
  const imagesByDir = new Map();
  for (const n of names) {
    if (!IMAGE_EXT.test(n)) continue;
    const dir = path.dirname(n);
    if (!imagesByDir.has(dir)) imagesByDir.set(dir, []);
    imagesByDir.get(dir).push(n);
  }

  // Index every gamelist entry by exact path, by file name, and by loose title, per top folder.
  const byPath = new Map();
  const byFolder = new Map(); // folder -> { byStem: Map, byKey: Map }
  let entries = 0;
  for (const f of lists) {
    const dir = path.dirname(f.name);
    const folder = f.name.split("/")[1].toLowerCase();
    if (!byFolder.has(folder)) byFolder.set(folder, { byStem: new Map(), byKey: new Map() });
    const idx = byFolder.get(folder);
    for (const e of parseGamelist(f.xml)) {
      if (!e.path) continue;
      entries++;
      const item = { e, dir, list: f.name, rom: resolve(dir, e.path) };
      byPath.set(item.rom, item);
      for (const [map, k] of [[idx.byStem, stem(e.path)], [idx.byKey, titleKey(e.path)]]) {
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(item);
      }
    }
  }

  function lookup(game) {
    const exact = byPath.get(game.path);
    if (exact?.e.desc) return exact;
    const folders = [game.folder, ...(RELATED[game.folder] || [])];
    const pool = folders.flatMap((fo) => {
      const idx = byFolder.get(fo);
      return idx ? [...(idx.byStem.get(stem(game.path)) || []), ...(idx.byKey.get(titleKey(game.path)) || [])] : [];
    }).filter((i) => i.e.desc || i.e.image);
    pool.sort((a, b) => score(game, b.e.path) - score(game, a.e.path));
    return pool[0] || exact || null;
  }

  const meta = new Map(); // gameId -> doc
  let matched = 0;
  for (const game of games.values()) {
    const hit = lookup(game);
    const image = hit && resolve(hit.dir, hit.e.image);
    const ownArt = names.has(`art/${game.id}.png`) ? `art/${game.id}.png` : null;
    const art = (image && names.has(image) ? image : null) || findArt(game.path, imagesByDir) || ownArt;
    if (!hit && !art) continue;
    if (hit) matched++;
    const e = hit ? hit.e : {};
    meta.set(game.id, {
      ...EMPTY,
      desc: cleanText(e.desc),
      developer: e.developer || null,
      publisher: e.publisher || null,
      genre: genre(e.genre),
      players: e.players || null,
      year: year(e.releasedate),
      rating: rating(e.rating),
      art,
      source: hit ? hit.list : null,
    });
  }
  return { games, meta, stats: { lists: lists.length, entries, matched } };
}

// ---- libretro-thumbnails ----

const listings = new Map();
/** File stems in a playlist's Named_Boxarts folder (Apache index page). */
async function listing(system) {
  const playlist = LIBRETRO[system];
  if (!playlist) return [];
  if (!listings.has(playlist)) {
    listings.set(playlist, (async () => {
      const res = await fetch(`${THUMBS}/${encodeURIComponent(playlist)}/Named_Boxarts/`);
      if (!res.ok) return [];
      const html = await res.text();
      return [...html.matchAll(/href="([^"?/][^"]*\.png)"/g)].map((m) => ({
        playlist, file: decodeURIComponent(m[1]), stem: decodeURIComponent(m[1]).replace(/\.png$/, ""),
      }));
    })());
  }
  return listings.get(playlist);
}

/** libretro names replace these characters with "_". */
const thumbStem = (s) => s.replace(/[&*/:`<>?\\|"]/g, "_");

function matchThumb(game, items) {
  const want = thumbStem(stem(game.path));
  const exact = items.find((i) => i.stem === want);
  if (exact) return exact;
  const key = titleKey(game.path);
  const pool = items.filter((i) => titleKey(i.stem) === key);
  pool.sort((a, b) => score(game, b.stem) - score(game, a.stem));
  return pool[0] || null;
}

async function findThumb(game) {
  const systems = [game.system, ...(LIBRETRO_RELATED[game.system] || [])];
  for (const s of systems) {
    const hit = matchThumb(game, await listing(s));
    if (hit) return hit;
  }
  return null;
}

// ---- Main ----

async function main() {
  const projectId = process.argv[2];
  const dryRun = process.argv.includes("--dry-run");
  const fetchArt = process.argv.includes("--fetch-art");
  const opt = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
  const exportFile = opt("--export-review");
  const applyFile = opt("--apply-review");
  if (!projectId) {
    console.error("Usage: node import-gamelists.js <project-id> [--dry-run] [--fetch-art] [--export-review FILE | --apply-review FILE]");
    process.exit(1);
  }
  initializeApp({ credential: applicationDefault(), projectId });
  const db = getFirestore();
  const bucket = getStorage().bucket(`${projectId}.firebasestorage.app`);

  const [roms] = await bucket.getFiles({ prefix: "roms/" });
  const [art] = await bucket.getFiles({ prefix: "art/" });
  const files = [...roms, ...art].map((f) => ({ name: f.name, size: f.metadata.size }));
  const lists = await Promise.all(roms
    .filter((f) => path.basename(f.name).toLowerCase() === "gamelist.xml")
    .map(async (f) => ({ name: f.name, xml: (await f.download())[0].toString("utf8") })));
  const { games, meta, stats } = buildMeta(files, lists);
  const artMeta = new Map(art.map((f) => [f.name, f.metadata.metadata?.source || ""]));

  // Hand corrections win. Their art destinations are set now so --fetch-art skips those games.
  const overrides = review.loadOverrides();
  const { art: artJobs, unknown } = review.applyOverrides(games, meta, overrides, EMPTY);
  if (unknown.length) console.log(`overrides.json entries with no game (moved or deleted?):\n  ${unknown.join("\n  ")}`);
  const artUploads = artJobs.map((j) => ({ ...j, ...review.artTarget(j) }));
  for (const u of artUploads) meta.get(u.game.id).art = u.dest;

  if (exportFile) {
    fs.writeFileSync(exportFile, review.toCsv(review.reviewRows(games, meta, overrides, artMeta)));
    return console.log(`Wrote ${games.size} games to ${exportFile}. Edit desc/developer/publisher/genre/players/year/rating/art, then --apply-review.`);
  }
  if (applyFile) {
    const { changes, warnings } = review.applyReview(fs.readFileSync(applyFile, "utf8"), games, meta, overrides);
    for (const w of warnings) console.log(`! ${w}`);
    for (const c of changes) console.log(`${c.path}\n    ${c.field}: ${JSON.stringify(c.from.slice(0, 60))} -> ${JSON.stringify(c.to.slice(0, 60))}`);
    console.log(`${changes.length} changes, ${warnings.length} warnings.`);
    if (dryRun || !changes.length) return console.log("Nothing written.");
    review.saveOverrides(overrides);
    return console.log(`Saved to metadata/overrides.json. Commit it, then run: node functions/import-gamelists.js ${projectId}`);
  }

  if (fetchArt) {
    let found = 0, miss = [];
    for (const game of games.values()) {
      if (meta.get(game.id)?.art) continue;
      const thumb = await findThumb(game);
      if (!thumb) { miss.push(game.path); continue; }
      found++;
      const dest = `art/${game.id}.png`;
      if (!dryRun) {
        const res = await fetch(`${THUMBS}/${encodeURIComponent(thumb.playlist)}/Named_Boxarts/${encodeURIComponent(thumb.file)}`);
        if (!res.ok) { miss.push(game.path); found--; continue; }
        await bucket.file(dest).save(Buffer.from(await res.arrayBuffer()), {
          contentType: "image/png", metadata: { metadata: { source: `libretro:${thumb.playlist}/${thumb.file}` } },
        });
      }
      meta.set(game.id, { ...EMPTY, ...meta.get(game.id), art: dest });
    }
    console.log(`libretro box art: ${found} matched${dryRun ? " (not downloaded, dry run)" : " and uploaded"}, ${miss.length} not found`);
  }

  // Override art: uploaded only when new or changed (signature kept in the object's metadata).
  const pending = artUploads.filter((u) => artMeta.get(u.dest) !== u.source);
  for (const u of dryRun ? [] : pending) {
    let data = u.data;
    if (!data) {
      const res = await fetch(u.from);
      if (!res.ok) { console.log(`! art download failed (${res.status}): ${u.from}`); continue; }
      data = Buffer.from(await res.arrayBuffer());
    }
    await bucket.file(u.dest).save(data, { contentType: u.contentType, metadata: { metadata: { source: u.source } } });
  }
  console.log(`Override art: ${artUploads.length} (${pending.length} new or changed${dryRun && pending.length ? ", not uploaded, dry run" : ""})`);

  const docs = [...meta.values()];
  console.log(`Gamelists: ${stats.lists}  Entries: ${stats.entries}`);
  console.log(`Playable games: ${games.size}  Matched a gamelist entry: ${stats.matched}`);
  console.log(`  with art: ${docs.filter((d) => d.art).length}  with description: ${docs.filter((d) => d.desc).length}`);
  const missing = [...games.values()].filter((g) => !meta.get(g.id)?.art).map((g) => g.path);
  if (missing.length) console.log(`No art (${missing.length}):\n  ${missing.slice(0, 40).join("\n  ")}${missing.length > 40 ? "\n  …" : ""}`);

  const noDesc = [...games.values()].filter((g) => !meta.get(g.id)?.desc).map((g) => g.path);
  if (noDesc.length) console.log(`No description (${noDesc.length}):\n  ${noDesc.join("\n  ")}`);
  const pt = [...games.values()].filter((g) => looksPortuguese(meta.get(g.id)?.desc)).map((g) => g.path);
  if (pt.length) console.log(`Description looks Portuguese, add an override (${pt.length}):\n  ${pt.join("\n  ")}`);
  const odd = [...new Set(docs.map((d) => d.genre).filter((g) => g && /[^\x00-\x7f]/.test(g)))];
  if (odd.length) console.log(`Untranslated genres, add to GENRES: ${odd.join(", ")}`);

  const keep = new Set(meta.keys());
  const existing = await db.collection("gameMeta").select().get();
  const stale = existing.docs.filter((s) => !keep.has(s.id));
  console.log(`Stale gameMeta docs to remove: ${stale.length}`);

  if (dryRun) return console.log("Dry run. Nothing written.");

  let batch = db.batch(), n = 0;
  const flush = async () => { if (n) { await batch.commit(); batch = db.batch(); n = 0; } };
  for (const [id, d] of meta) {
    batch.set(db.collection("gameMeta").doc(id), { ...d, updatedAt: FieldValue.serverTimestamp() });
    if (++n === 400) await flush();
  }
  for (const s of stale) {
    batch.delete(s.ref);
    if (++n === 400) await flush();
  }
  await flush();
  console.log("Done.");
}

module.exports = { buildMeta, parseGamelist, titleKey, matchThumb, findThumb };

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
