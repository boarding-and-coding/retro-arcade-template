#!/usr/bin/env node
// Removes extra copies of the same game from the bucket (see copies.js), plus leftover junk
// (videos, handheld saves/states). Copies that anyone has save states for are always kept.
// The indexer drops the deleted games' docs on its own.
// Usage: node dedupe.js <project-id> [--go]    (dry run without --go)
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const { pickCopies, loadRules } = require("./copies");

// Same idea as JUNK in scripts/upload-library.sh: never worth storing.
const JUNK = /(^|\/)(\._[^/]*|\.DS_Store|Thumbs\.db)$|(^|\/)(videos|manuals|savestates)\/|\.(mp4|mkv|avi|srm|sav|auto|rtc|state\d*)$/i;

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function main() {
  const projectId = process.argv[2];
  const go = process.argv.includes("--go");
  if (!projectId) {
    console.error("Usage: node dedupe.js <project-id> [--go]");
    process.exit(1);
  }
  initializeApp({ credential: applicationDefault(), projectId });
  const db = getFirestore();
  const bucket = getStorage().bucket(`${projectId}.firebasestorage.app`);

  const [files] = await bucket.getFiles({ prefix: "roms/" });
  const size = new Map(files.map((f) => [f.name, Number(f.metadata.size) || 0]));
  const saved = new Set((await db.collectionGroup("saves").select("gameId").get()).docs.map((d) => d.get("gameId")));

  const { keep, drop, groups } = pickCopies([...size.keys()], {
    rules: loadRules(),
    protect: (c) => saved.has(c.id),
  });
  const junk = [...size.keys()].filter((n) => JUNK.test(n));

  console.log(`Games: ${keep.length + drop.length} copies of ${groups} titles. Keeping ${keep.length}.`);
  const forced = keep.filter((k) => k.keptBy);
  if (forced.length) {
    console.log(`\nKept anyway (${forced.length}):`);
    for (const k of forced) console.log(`  ${k.path}  [${k.keptBy === "rule" ? "keep rule" : "has saves"}]`);
  }
  for (const reason of ["another copy is better", "not English", "drop rule"]) {
    const list = drop.filter((d) => d.reason === reason).sort((a, b) => a.path.localeCompare(b.path));
    if (!list.length) continue;
    console.log(`\nRemove: ${reason} (${list.length}, ${mb(list.reduce((n, d) => n + size.get(d.path), 0))})`);
    for (const d of list) console.log(`  ${d.path}${d.keptAs ? `\n      kept: ${d.keptAs}` : ""}`);
  }
  if (junk.length) {
    console.log(`\nRemove: junk (${junk.length}, ${mb(junk.reduce((n, p) => n + size.get(p), 0))})`);
    for (const p of junk) console.log(`  ${p}`);
  }

  const doomed = [...drop.map((d) => d.path), ...junk];
  console.log(`\nTotal to remove: ${doomed.length} objects, ${mb(doomed.reduce((n, p) => n + size.get(p), 0))}`);
  if (!go) return console.log("Dry run. Nothing deleted. Add keep/drop lines to metadata/copies.txt to adjust, then re-run with --go.");

  for (let i = 0; i < doomed.length; i += 20) {
    await Promise.all(doomed.slice(i, i + 20).map((p) => bucket.file(p).delete({ ignoreNotFound: true })));
  }
  console.log("Done. Refresh descriptions/art with: node functions/import-gamelists.js", projectId, "--fetch-art");
}

main().catch((e) => { console.error(e.message); process.exit(1); });
