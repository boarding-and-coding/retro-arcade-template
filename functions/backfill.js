#!/usr/bin/env node
// Indexes ROMs already in the bucket. Removes docs for deleted ROMs.
// Usage: node backfill.js <project-id> [--dry-run]
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const { buildGameDoc } = require("./parse");

const projectId = process.argv[2];
const dryRun = process.argv.includes("--dry-run");
if (!projectId) {
  console.error("Usage: node backfill.js <project-id> [--dry-run]");
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId });
const db = getFirestore();
const bucket = getStorage().bucket(`${projectId}.firebasestorage.app`);

(async () => {
  const [files] = await bucket.getFiles({ prefix: "roms/" });
  const docs = files.map((f) => buildGameDoc(f.name, f.metadata.size)).filter(Boolean);

  const bySystem = {};
  for (const d of docs) bySystem[d.system] = (bySystem[d.system] || 0) + 1;
  console.log(`Objects: ${files.length}  Games: ${docs.length}`);
  console.table(bySystem);
  const unsupported = [...new Set(docs.filter((d) => !d.supported).map((d) => d.folder))];
  if (unsupported.length) console.log("Unsupported folders:", unsupported.join(", "));

  const keep = new Set(docs.map((d) => d.id));
  const existing = await db.collection("games").select().get();
  const stale = existing.docs.filter((s) => !keep.has(s.id));
  console.log(`Stale docs to remove: ${stale.length}`);

  if (dryRun) return console.log("Dry run. Nothing written.");

  let batch = db.batch(), n = 0;
  const flush = async () => { if (n) { await batch.commit(); batch = db.batch(); n = 0; } };
  for (const d of docs) {
    batch.set(db.collection("games").doc(d.id), { ...d, updatedAt: FieldValue.serverTimestamp() });
    if (++n === 400) await flush();
  }
  for (const s of stale) {
    batch.delete(s.ref);
    if (++n === 400) await flush();
  }
  await flush();
  console.log("Done.");
})().catch((e) => { console.error(e.message); process.exit(1); });
