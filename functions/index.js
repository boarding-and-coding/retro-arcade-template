// rom-indexer: keeps Firestore `games` in sync with bucket `roms/`.
const { onObjectFinalized, onObjectDeleted } = require("firebase-functions/v2/storage");
const { logger } = require("firebase-functions");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const { buildGameDoc, gameId } = require("./parse");

initializeApp();
const db = getFirestore();

// No bucket set = the project's default bucket. Works for dev and prod.
const opts = {
  region: "us-central1",
  serviceAccount: "rom-indexer@",
  memory: "256MiB",
  maxInstances: 5,
};

exports.indexRom = onObjectFinalized(opts, async (event) => {
  const { name, size } = event.data;
  const doc = buildGameDoc(name, size);
  if (!doc) return;
  await db.collection("games").doc(doc.id).set({
    ...doc,
    updatedAt: FieldValue.serverTimestamp(),
  });
  logger.info("Indexed", { path: name, system: doc.system });
});

exports.unindexRom = onObjectDeleted(opts, async (event) => {
  const { name, bucket } = event.data;
  if (!name.startsWith("roms/")) return;
  // Overwrites also fire delete. Skip if the object still exists.
  const [exists] = await getStorage().bucket(bucket).file(name).exists();
  if (exists) return;
  await db.collection("games").doc(gameId(name)).delete();
  logger.info("Unindexed", { path: name });
});
