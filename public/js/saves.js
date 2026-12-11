// Save-state slots. Every save is a new slot; nothing is overwritten.
// Files: saves/{uid}/{gameId}/{created}.state + .png (Storage).
// Metadata: users/{uid}/saves/{gameId}_{created} (Firestore).
// Rules restrict both paths to the signed-in owner, so a user can only ever see their own slots.
import { db, storage } from "./firebase.js";
import {
  collection, doc, setDoc, deleteDoc, getDocs, query, where,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore-lite.js";
import {
  ref, uploadBytes, getBlob, deleteObject,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js";

const savesCol = (uid) => collection(db, "users", uid, "saves");

/** Uploads state + screenshot, then writes the metadata doc. Returns the slot. */
export async function createSave(uid, gameId, core, state, shot) {
  const created = Date.now();
  const base = `saves/${uid}/${gameId}/${created}`;
  const slot = {
    gameId, core, created,
    statePath: `${base}.state`,
    shotPath: shot ? `${base}.png` : null,
    size: state.byteLength,
  };
  await Promise.all([
    uploadBytes(ref(storage, slot.statePath), state, { contentType: "application/octet-stream" }),
    shot && uploadBytes(ref(storage, slot.shotPath), shot, { contentType: "image/png" }),
  ]);
  await setDoc(doc(savesCol(uid), `${gameId}_${created}`), slot);
  return { id: `${gameId}_${created}`, ...slot };
}

/** This user's slots for one game, newest first. */
export async function listSaves(uid, gameId) {
  const snap = await getDocs(query(savesCol(uid), where("gameId", "==", gameId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => b.created - a.created);
}

export async function loadStateBytes(slot) {
  return new Uint8Array(await (await getBlob(ref(storage, slot.statePath))).arrayBuffer());
}

export function loadShot(slot) {
  return slot.shotPath ? getBlob(ref(storage, slot.shotPath)) : Promise.resolve(null);
}

/** Files first, so a failure leaves the slot visible rather than orphaning files. */
export async function deleteSave(uid, slot) {
  const gone = (e) => { if (e.code !== "storage/object-not-found") throw e; };
  await Promise.all([slot.statePath, slot.shotPath].filter(Boolean)
    .map((p) => deleteObject(ref(storage, p)).catch(gone)));
  await deleteDoc(doc(savesCol(uid), slot.id));
}
