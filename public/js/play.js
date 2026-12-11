// Player page: fetch the ROM with getBlob (never a download URL), cache it, start EmulatorJS.
import { db, storage, currentUser } from "./firebase.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore-lite.js";
import { ref, getBlob } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js";
import { getCachedRom, putCachedRom } from "./romcache.js";
import { metaFor } from "./systems.js";
import { renderControls } from "./controls.js";
import { createSave, listSaves, loadStateBytes, loadShot, deleteSave } from "./saves.js";

const EJS_DATA = "https://cdn.emulatorjs.org/4.2.3/data/";
const $ = (id) => document.getElementById(id);

function status(text) {
  $("status").hidden = false;
  $("status-text").textContent = text;
}

// Phones have no handy console, so surface uncaught errors on the page.
function showError(e) {
  const msg = e?.reason?.message || e?.reason || e?.message || String(e);
  $("err").textContent = `Error: ${msg}`;
  $("err").hidden = false;
}
addEventListener("error", showError);
addEventListener("unhandledrejection", showError);

async function main() {
  const id = new URLSearchParams(location.search).get("id");
  if (!id) return status("No game selected.");

  const user = await currentUser();
  if (!user) return location.replace("./");

  let game;
  try {
    const snap = await getDoc(doc(db, "games", id));
    if (!snap.exists()) return status("Game not found. It may have been renamed or removed.");
    game = snap.data();
  } catch (e) {
    return status(`Couldn't load the game: ${e.code || e.message}`);
  }
  if (!game.supported) return status(`${game.systemName} isn't supported yet.`);

  document.title = `${game.title} · Retro Arcade`;
  document.body.dataset.theme = metaFor(game.system).theme;
  $("title").textContent = game.title;
  renderControls($("controls-table"), game.core);
  const btn = $("controls-btn");
  btn.hidden = false;
  btn.addEventListener("click", () => {
    const open = $("controls-panel").hidden;
    if (open && !$("saves-panel").hidden) closeSaves();
    $("controls-panel").hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    btn.blur(); // keep Enter/Space going to the game, not this button
  });

  let blob = await getCachedRom(game.path, game.size);
  if (!blob) {
    status(`Downloading ${(game.size / 1024 / 1024).toFixed(1)} MB…`);
    try {
      blob = await getBlob(ref(storage, game.path));
    } catch (e) {
      return status(`Download failed: ${e.code || e.message}`);
    }
    await putCachedRom(game.path, game.size, blob);
  }

  $("status").hidden = true;
  $("game-wrap").hidden = false;

  // A File keeps the real filename, which cores use to pick a loader.
  window.EJS_player = "#game";
  window.EJS_core = game.core;
  window.EJS_gameUrl = new File([blob], game.file);
  // Unique per object path so same-titled regions don't share SRAM.
  window.EJS_gameName = `${game.file.replace(/\.[^.]+$/, "")} ${id.slice(0, 8)}`;
  window.EJS_pathtodata = EJS_DATA;
  // Touch browsers (iOS especially) only start audio/video from a real tap,
  // so show EmulatorJS's Start button there instead of autostarting.
  window.EJS_startOnLoaded = !matchMedia("(pointer: coarse)").matches;
  window.EJS_color = getComputedStyle(document.body).getPropertyValue("--accent").trim() || undefined;
  // Route the emulator's own save/load buttons to cloud slots.
  window.EJS_onSaveState = () => saveSlot(user.uid, id, game.core);
  window.EJS_onLoadState = () => openSaves(user.uid, id, game.core);
  window.EJS_onGameStart = () => {
    $("save-btn").hidden = false;
    $("load-btn").hidden = false;
    $("ff-btn").hidden = false;
    $("fs-btn").hidden = !fullscreenSupported();
  };
  $("ff-btn").addEventListener("click", (e) => { e.currentTarget.blur(); toggleFastForward(); });
  $("fs-btn").addEventListener("click", (e) => { e.currentTarget.blur(); toggleFullscreen(); });
  $("save-btn").addEventListener("click", (e) => { e.currentTarget.blur(); saveSlot(user.uid, id, game.core); });
  $("load-btn").addEventListener("click", (e) => { e.currentTarget.blur(); openSaves(user.uid, id, game.core); });
  $("saves-close").addEventListener("click", closeSaves);

  const loader = document.createElement("script");
  loader.src = `${EJS_DATA}loader.js`;
  loader.onerror = () => status("Couldn't load the emulator.");
  document.body.append(loader);
}

// ---- Fast forward / fullscreen (EmulatorJS's own menu bar is hidden in app.css) ----

const FF_RATIO = "2.0";

function toggleFastForward() {
  const e = window.EJS_emulator;
  if (!e?.gameManager) return;
  const on = !e.isFastForward;
  // Same setting path as EJS's menu, so its internal state stays in sync.
  e.changeSettingOption("ff-ratio", FF_RATIO);
  e.changeSettingOption("fastForward", on ? "enabled" : "disabled");
  $("ff-btn").setAttribute("aria-pressed", String(on));
}

const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
// iPhone Safari has no element fullscreen; hide the button there.
const fullscreenSupported = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);

// Fullscreen the whole page, not just the game, so the header buttons stay reachable.
function toggleFullscreen() {
  const root = document.documentElement;
  if (fsElement()) {
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    return;
  }
  const req = root.requestFullscreen || root.webkitRequestFullscreen;
  Promise.resolve(req.call(root, { navigationUI: "hide" })).then(() => {
    if (matchMedia("(pointer: coarse)").matches) {
      screen.orientation?.lock?.(window.EJS_core === "nds" ? "portrait" : "landscape").catch(() => {});
    }
  }).catch(() => {});
}

for (const ev of ["fullscreenchange", "webkitfullscreenchange"]) {
  document.addEventListener(ev, () => {
    $("fs-btn").setAttribute("aria-label", fsElement() ? "Exit fullscreen" : "Fullscreen");
    $("fs-btn").title = $("fs-btn").getAttribute("aria-label");
  });
}

// ---- Save states ----

const emu = () => window.EJS_emulator;
const toast = (msg) => emu()?.displayMessage?.(msg, 2500);
let saving = false;
let pausedByPicker = false;

function screenshot() {
  // EJS 4.2.3's saveState event drops the screenshot, so take our own. Never block a save on it.
  const shot = new Promise((resolve) => emu().screenshot((blob) => resolve(blob), null, "png", 1));
  return Promise.race([shot, new Promise((r) => setTimeout(() => r(null), 3000))]).catch(() => null);
}

async function saveSlot(uid, gameId, core) {
  if (saving || !emu()?.gameManager) return;
  saving = true;
  $("save-btn").disabled = true;
  try {
    const state = emu().gameManager.getState();
    const shot = await screenshot();
    toast("Saving…");
    await createSave(uid, gameId, core, state, shot);
    toast("Saved to cloud");
    if (!$("saves-panel").hidden) renderSaves(uid, gameId, core);
  } catch (e) {
    console.error(e);
    toast(`Save failed: ${e.code || e.message}`);
  } finally {
    saving = false;
    $("save-btn").disabled = false;
  }
}

function openSaves(uid, gameId, core) {
  if (!emu()?.gameManager) return;
  if (!emu().paused) { emu().pause(); pausedByPicker = true; }
  $("controls-panel").hidden = true;
  $("controls-btn").setAttribute("aria-expanded", "false");
  $("saves-panel").hidden = false;
  $("load-btn").setAttribute("aria-expanded", "true");
  renderSaves(uid, gameId, core);
}

function closeSaves() {
  $("saves-panel").hidden = true;
  $("load-btn").setAttribute("aria-expanded", "false");
  if (pausedByPicker) { emu()?.play(); pausedByPicker = false; }
}

const thumbUrls = [];

async function renderSaves(uid, gameId, core) {
  const list = $("saves-list");
  thumbUrls.splice(0).forEach(URL.revokeObjectURL);
  list.replaceChildren();
  $("saves-empty").textContent = "Loading…";
  $("saves-empty").hidden = false;
  let slots;
  try {
    slots = await listSaves(uid, gameId);
  } catch (e) {
    $("saves-empty").textContent = `Couldn't load saves: ${e.code || e.message}`;
    return;
  }
  $("saves-empty").textContent = "No saves yet. Press Save during play.";
  $("saves-empty").hidden = slots.length > 0;

  for (const slot of slots) {
    const li = document.createElement("li");
    const img = document.createElement("img");
    img.alt = "";
    loadShot(slot).then((b) => {
      if (!b) return;
      const url = URL.createObjectURL(b);
      thumbUrls.push(url);
      img.src = url;
    }).catch(() => {});
    const when = document.createElement("time");
    when.dateTime = new Date(slot.created).toISOString();
    when.textContent = new Date(slot.created).toLocaleString();
    const load = document.createElement("button");
    load.textContent = "Load";
    load.addEventListener("click", async () => {
      load.disabled = true;
      try {
        if (slot.core !== core) toast("Saved with a different core; may not load");
        emu().gameManager.loadState(await loadStateBytes(slot));
        closeSaves();
        toast("Loaded");
      } catch (e) {
        load.disabled = false;
        toast(`Load failed: ${e.code || e.message}`);
      }
    });
    const del = document.createElement("button");
    del.className = "ghost";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      if (!confirm(`Delete the save from ${when.textContent}? This can't be undone.`)) return;
      del.disabled = true;
      try {
        await deleteSave(uid, slot);
        renderSaves(uid, gameId, core);
      } catch (e) {
        del.disabled = false;
        toast(`Delete failed: ${e.code || e.message}`);
      }
    });
    const actions = document.createElement("div");
    actions.append(load, del);
    li.append(img, when, actions);
    list.append(li);
  }
  list.querySelector("button")?.focus();
}

main();
