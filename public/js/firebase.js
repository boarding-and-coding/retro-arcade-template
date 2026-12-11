// Firebase setup shared by the library and player pages.
// Config comes from Hosting's reserved URL, so the same code works in dev and prod.
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore-lite.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js";

const config = await (await fetch("/__/firebase/init.json")).json();
// Redirect sign-in through our own Hosting domain avoids third-party storage
// issues and keeps working if COOP headers are added for threaded cores.
if (/\.(web\.app|firebaseapp\.com)$/.test(location.hostname)) config.authDomain = location.hostname;

export const app = initializeApp(config);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const storage = getStorage(app);

export const redirectResult = getRedirectResult(auth);

export function signIn() {
  return signInWithRedirect(auth, new GoogleAuthProvider());
}

export function logOut() {
  return signOut(auth);
}

/** Resolves with the signed-in user, or null, once auth state is known. */
export function currentUser() {
  return new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (user) => { stop(); resolve(user); });
  });
}

export { onAuthStateChanged };
