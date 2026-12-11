#!/usr/bin/env node
// Picks what scripts/upload-library.sh uploads: one copy per game (copies.js), compared against
// what the bucket already has, plus each game's art and the folder's gamelist.xml.
// Builds a staging folder of symlinks that the shell script rsyncs. No dependencies, no network.
// Usage: node stage-library.js --src DIR --stage DIR --bucket-list FILE
//          [--only REGEX] [--all-copies] [--show-skipped] [folder ...]
const fs = require("fs");
const path = require("path");
const { buildGameDoc, SYSTEMS, HACK_FOLDERS } = require("./parse");
const { pickCopies, loadRules } = require("./copies");

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const ART_DIRS = ["downloaded_images", "media/images", "images", "boxart", "image"];
// Matches scripts/upload-library.sh JUNK (relative paths inside a system folder).
const JUNK = new RegExp(process.env.JUNK || "^$", "i");

function args() {
  const a = { only: null, allCopies: false, showSkipped: false, folders: [] };
  const argv = process.argv.slice(2);
  while (argv.length) {
    const k = argv.shift();
    if (k === "--src") a.src = argv.shift();
    else if (k === "--stage") a.stage = argv.shift();
    else if (k === "--bucket-list") a.bucketList = argv.shift();
    else if (k === "--only") a.only = new RegExp(argv.shift(), "i");
    else if (k === "--all-copies") a.allCopies = true;
    else if (k === "--show-skipped") a.showSkipped = true;
    else a.folders.push(k.toLowerCase());
  }
  if (!a.src || !a.stage || !a.bucketList) throw new Error("need --src, --stage and --bucket-list");
  return a;
}

function walk(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/** Track files a .cue/.m3u points at, so disc games upload whole. */
function discParts(abs) {
  const ext = path.extname(abs).toLowerCase();
  if (ext !== ".cue" && ext !== ".m3u") return [];
  const text = fs.readFileSync(abs, "utf8");
  const names = ext === ".cue"
    ? [...text.matchAll(/^\s*FILE\s+"?(.+?)"?\s+\w+\s*$/gim)].map((m) => m[1])
    : text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith("#"));
  return names.flatMap((n) => {
    const p = path.join(path.dirname(abs), n);
    return fs.existsSync(p) ? [p, ...discParts(p)] : [];
  });
}

const mb = (n) => (n / 1024 / 1024).toFixed(1);

function main() {
  const a = args();
  const playable = new Set([...Object.keys(SYSTEMS), ...Object.keys(HACK_FOLDERS)].map((s) => s.toLowerCase()));
  const inBucket = new Set(fs.readFileSync(a.bucketList, "utf8").split("\n")
    .map((l) => l.trim().replace(/^gs:\/\/[^/]+\//, "")).filter((l) => l && !l.endsWith("/")));

  // Local files per playable folder, keyed by the object name they'd get in the bucket.
  const local = new Map(); // objectName -> { abs, folder, rel }
  const folders = [];
  for (const e of fs.readdirSync(a.src, { withFileTypes: true })) {
    const lower = e.name.toLowerCase();
    if (!e.isDirectory() || !playable.has(lower)) continue;
    if (a.folders.length && !a.folders.includes(lower)) continue;
    folders.push(e.name);
    for (const rel of walk(path.join(a.src, e.name))) {
      if (JUNK.test(rel)) continue;
      local.set(`roms/${e.name}/${rel}`, { abs: path.join(a.src, e.name, rel), folder: e.name, rel });
    }
  }

  const isGame = (n) => buildGameDoc(n, 0)?.supported;
  const wanted = [...local.keys()].filter((n) => isGame(n) && (!a.only || a.only.test(n)));
  let chosen, skipped = [], superseded = [];
  if (a.allCopies) {
    chosen = wanted;
  } else {
    const bucketGames = [...inBucket].filter(isGame);
    const { keep, drop } = pickCopies([...new Set([...bucketGames, ...wanted])], { rules: loadRules() });
    const wantedSet = new Set(wanted);
    chosen = keep.map((k) => k.path).filter((p) => wantedSet.has(p));
    skipped = drop.filter((d) => wantedSet.has(d.path) && !inBucket.has(d.path));
    superseded = drop.filter((d) => inBucket.has(d.path) && d.keptAs && !inBucket.has(d.keptAs));
  }
  const newGames = chosen.filter((p) => !inBucket.has(p));
  const isNew = new Set(newGames);

  // Companions: disc tracks, art named after the ROM, and gamelist.xml where games are added.
  const stage = new Set(newGames);
  for (const p of newGames) {
    const { abs, folder } = local.get(p);
    for (const part of discParts(abs)) stage.add(`roms/${folder}/${path.relative(path.join(a.src, folder), part).split(path.sep).join("/")}`);
    const dir = path.posix.dirname(p);
    const stem = path.posix.basename(p).replace(/\.[^.]+$/, "");
    for (const sub of ART_DIRS) {
      const prefix = `${dir}/${sub}/${stem}`;
      for (const n of local.keys()) if (n.startsWith(prefix) && IMAGE_EXT.test(n)) stage.add(n);
    }
  }
  const newFolders = new Set(newGames.map((p) => local.get(p).folder));
  for (const [n, f] of local) {
    if (newFolders.has(f.folder) && path.posix.basename(n).toLowerCase() === "gamelist.xml") stage.add(n);
  }

  fs.mkdirSync(a.stage, { recursive: true });
  const totals = new Map();
  for (const n of stage) {
    if (!local.has(n)) continue;
    const { abs, folder, rel } = local.get(n);
    const dest = path.join(a.stage, folder, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(abs, dest);
    const t = totals.get(folder) || { games: 0, files: 0, bytes: 0 };
    t.files++; t.bytes += fs.statSync(abs).size;
    if (isNew.has(n)) t.games++;
    totals.set(folder, t);
  }

  for (const folder of folders.sort()) {
    const t = totals.get(folder);
    if (!t || !t.games) continue;
    console.log(`${folder.padEnd(16)} ${String(t.games).padStart(5)} new games  ${String(t.files).padStart(5)} files  ${mb(t.bytes).padStart(8)} MB  -> roms/${folder}`);
    for (const p of newGames.filter((g) => local.get(g).folder === folder).sort()) console.log(`    + ${local.get(p).rel}`);
  }
  console.log(`\nNew games: ${newGames.length}  Already in bucket: ${chosen.length - newGames.length}`);
  if (skipped.length) {
    const why = {};
    for (const s of skipped) why[s.reason] = (why[s.reason] || 0) + 1;
    console.log(`Skipped copies: ${skipped.length} (${Object.entries(why).map(([k, v]) => `${v} ${k}`).join(", ")})${a.showSkipped ? "" : "  — --show-skipped lists them"}`);
    if (a.showSkipped) for (const s of skipped) console.log(`    - ${s.path}${s.keptAs ? `  (kept: ${s.keptAs})` : ""}`);
  }
  if (superseded.length) {
    console.log(`Bucket copies these replace: ${superseded.length}. After uploading, remove them with: node functions/dedupe.js <project>`);
  }
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
