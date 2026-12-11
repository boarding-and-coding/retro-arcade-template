// Library page: column browser. Systems | Games | Preview, like a file manager's column view.
// Wide screens show all three; narrow screens show one column at a time and drill in on tap.
import { db, storage, signIn, logOut, currentUser, redirectResult } from "./firebase.js";
import { collection, doc, getDoc, getDocs, query, where } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore-lite.js";
import { ref, getBlob } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js";
import Fuse from "https://cdn.jsdelivr.net/npm/fuse.js@7.0.0/dist/fuse.mjs";
import { metaFor, systemRank } from "./systems.js";
import { renderControls } from "./controls.js";

const $ = (id) => document.getElementById(id);
const POS_KEY = "ra.pos";
const narrow = matchMedia("(max-width: 719px)");

let groups = [];          // [{ key, name, system, games }]
const lastIndex = {};     // group key -> selected game index
let gi = 0;               // selected group
let xi = 0;               // selected game within group
let col = 0;              // focused column: 0 systems, 1 games
let view = "systems";     // narrow screens: which column is showing
let fuse = null;
let searchOpen = false;
let results = [];
let ri = 0;

function showStatus(text, withSignIn = false) {
  $("status").hidden = false;
  $("library").hidden = true;
  $("status-text").textContent = text;
  $("signin-btn").hidden = !withSignIn;
}

function buildGroups(games) {
  const byKey = new Map();
  for (const g of games) {
    const key = g.isHack ? `${g.system}:hack` : g.system;
    if (!byKey.has(key)) {
      byKey.set(key, { key, system: g.system, hack: g.isHack,
        name: g.isHack ? `${g.systemName} Hacks` : g.systemName, games: [] });
    }
    byKey.get(key).games.push(g);
  }
  const list = [...byKey.values()];
  for (const grp of list) {
    grp.games.sort((a, b) => a.sortTitle.localeCompare(b.sortTitle) || a.file.localeCompare(b.file));
  }
  return list.sort((a, b) => systemRank(a.system) - systemRank(b.system) || a.hack - b.hack);
}

function savePos() {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify({ key: groups[gi].key, id: groups[gi].games[xi].id }));
  } catch {}
}

/** Returns true if a saved position was restored. */
function restorePos() {
  try {
    const pos = JSON.parse(localStorage.getItem(POS_KEY) || "null");
    if (!pos) return false;
    const g = groups.findIndex((grp) => grp.key === pos.key);
    if (g < 0) return false;
    gi = g;
    xi = Math.max(0, groups[g].games.findIndex((x) => x.id === pos.id));
    lastIndex[groups[g].key] = xi;
    return true;
  } catch {
    return false;
  }
}

const current = () => groups[gi].games[xi];

function formatSize(bytes) {
  const mb = bytes / 1024 / 1024;
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

function row(text, side, selected, onClick) {
  const li = document.createElement("li");
  li.setAttribute("role", "option");
  li.setAttribute("aria-selected", String(selected));
  const t = document.createElement("span");
  t.className = "row-title";
  t.textContent = text;
  const s = document.createElement("span");
  s.className = "row-side";
  s.textContent = side;
  li.append(t, s);
  li.addEventListener("click", onClick);
  return li;
}

// ---- Rendering ----

function renderSystems() {
  $("systems").replaceChildren(...groups.map((grp, i) =>
    row(grp.name, `${grp.games.length} ›`, i === gi, () => {
      col = 0;
      selectSystem(i);
      if (narrow.matches) setView("games");
    })));
  renderFocus();
}

function renderGames() {
  const grp = groups[gi];
  const short = metaFor(grp.system).short;
  $("games-head").textContent = grp.name;
  $("back-games").textContent = `‹ ${grp.name}`;
  $("games").replaceChildren(...grp.games.map((g, i) => {
    const li = row(g.title, [g.isHack ? "Hack" : "", g.regions[0] || short].filter(Boolean).join(" · "), i === xi, () => {
      col = 1;
      selectGame(i);
      if (narrow.matches) setView("preview");
    });
    li.addEventListener("dblclick", play);
    return li;
  }));
  renderFocus();
}

// gameMeta docs and cover art, fetched lazily per selected game and kept for the session.
// Art uses getBlob (never download URLs) like ROMs do.
const metaCache = new Map();
const artCache = new Map();
let metaTimer = 0;

function loadMeta(id) {
  if (!metaCache.has(id)) {
    metaCache.set(id, getDoc(doc(db, "gameMeta", id)).then((s) => (s.exists() ? s.data() : null)).catch(() => null));
  }
  return metaCache.get(id);
}

function loadArt(path) {
  if (!artCache.has(path)) {
    artCache.set(path, getBlob(ref(storage, path)).then((b) => URL.createObjectURL(b)).catch(() => null));
  }
  return artCache.get(path);
}

function renderMetaRows(g, m) {
  const rows = [
    ["System", groups[gi].name],
    ["Released", m?.year],
    ["Developer", m?.developer],
    ["Publisher", m?.publisher !== m?.developer && m?.publisher],
    ["Genre", m?.genre],
    ["Players", m?.players],
    ["Region", g.regions.join(", ")],
    ["Type", g.isHack ? "ROM hack" : ""],
    ["Size", formatSize(g.size)],
    ["File", g.file],
  ].filter(([, v]) => v);
  $("p-meta").replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    return [dt, dd];
  }));
}

function renderPreview() {
  const g = current();
  const grp = groups[gi];
  $("art-label").textContent = metaFor(g.system).short;
  $("art-label").hidden = false;
  $("art-img").hidden = true;
  $("p-title").textContent = g.title;
  $("p-desc").hidden = true;
  renderMetaRows(g, null);
  renderControls($("p-controls"), g.core);
  $("path").textContent = `${grp.name} › ${g.title}`;

  // Short delay so holding an arrow key doesn't fetch every game it passes.
  clearTimeout(metaTimer);
  metaTimer = setTimeout(async () => {
    const m = await loadMeta(g.id);
    if (current() !== g || !m) return;
    renderMetaRows(g, m);
    $("p-desc").textContent = m.desc || "";
    $("p-desc").hidden = !m.desc;
    const url = m.art && await loadArt(m.art);
    if (current() !== g || !url) return;
    $("art-img").src = url;
    $("art-img").hidden = false;
    $("art-label").hidden = true;
  }, metaCache.has(g.id) ? 0 : 150);
}

/** Marks selected rows and which column has focus, and keeps them scrolled into view. */
function renderFocus() {
  [["systems", gi, 0], ["games", xi, 1]].forEach(([id, sel, c]) => {
    const list = $(id);
    list.classList.toggle("active", col === c);
    [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === sel)));
    list.children[sel]?.scrollIntoView({ block: "nearest" });
  });
}

function setView(v) {
  view = v;
  $("browser").dataset.view = v;
  col = v === "systems" ? 0 : 1;
  renderFocus();
}

function selectSystem(i) {
  gi = (i + groups.length) % groups.length;
  xi = lastIndex[groups[gi].key] || 0;
  document.body.dataset.theme = metaFor(groups[gi].system).theme;
  renderGames();
  renderPreview();
  savePos();
}

function selectGame(i) {
  xi = Math.min(Math.max(i, 0), groups[gi].games.length - 1);
  lastIndex[groups[gi].key] = xi;
  renderFocus();
  renderPreview();
  savePos();
}

function play() {
  location.href = `play.html?id=${encodeURIComponent(current().id)}`;
}

// ---- Search ----

function openSearch() {
  searchOpen = true;
  $("search").hidden = false;
  $("search-input").value = "";
  results = [];
  renderResults();
  $("search-input").focus();
}

function closeSearch() {
  searchOpen = false;
  $("search").hidden = true;
  $("search-input").blur();
}

function renderResults() {
  const list = $("search-results");
  list.replaceChildren(...results.map((g, i) => {
    const li = document.createElement("li");
    li.classList.toggle("selected", i === ri);
    const t = document.createElement("span");
    t.textContent = g.title;
    const s = document.createElement("small");
    s.textContent = [g.systemName, g.isHack ? "Hack" : "", g.regions[0]].filter(Boolean).join(" · ");
    li.append(t, s);
    li.addEventListener("click", () => jumpTo(g));
    return li;
  }));
  list.children[ri]?.scrollIntoView({ block: "nearest" });
}

function moveResult(d) {
  if (!results.length) return;
  ri = (ri + d + results.length) % results.length;
  renderResults();
}

function jumpTo(game) {
  const g = groups.findIndex((grp) => grp.games.includes(game));
  if (g < 0) return;
  closeSearch();
  lastIndex[groups[g].key] = groups[g].games.indexOf(game);
  selectSystem(g);
  renderSystems();
  setView(narrow.matches ? "preview" : "games");
}

// ---- Type to select: letters jump to the first row starting with what was typed ----

let typed = "";
let typedAt = 0;
function typeSelect(ch) {
  const now = Date.now();
  typed = now - typedAt > 800 ? ch : typed + ch;
  typedAt = now;
  const items = col === 0 ? groups.map((g) => g.name) : groups[gi].games.map((g) => g.sortTitle);
  const i = items.findIndex((t) => t.toLowerCase().startsWith(typed));
  if (i < 0) return;
  if (col === 0) { selectSystem(i); renderSystems(); } else selectGame(i);
}

// ---- Input ----

function move(d) {
  if (searchOpen) return moveResult(d);
  if (col === 0) { selectSystem(gi + d); renderSystems(); } else selectGame(xi + d);
}

function forward() {
  if (col === 0) setView("games");
  else if (narrow.matches && view !== "preview") setView("preview");
}

function back() {
  if (searchOpen) return closeSearch();
  if (narrow.matches && view === "preview") setView("games");
  else if (col === 1) setView("systems");
}

const actions = {
  up:    () => move(-1),
  down:  () => move(1),
  left:  () => !searchOpen && back(),
  right: () => !searchOpen && forward(),
  a:     () => (searchOpen ? results[ri] && jumpTo(results[ri]) : col === 0 ? forward() : play()),
  b:     back,
  search:() => (searchOpen ? closeSearch() : openSearch()),
  pageUp:   () => !searchOpen && (col === 0 ? move(-gi) : selectGame(xi - 10)),
  pageDown: () => !searchOpen && (col === 0 ? move(groups.length - 1 - gi) : selectGame(xi + 10)),
};

const KEYS = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  Enter: "a", Escape: "b", Backspace: "b", "/": "search", PageUp: "pageUp", PageDown: "pageDown",
};

function onKey(e) {
  if (e.target instanceof HTMLElement && e.target.matches("button, summary") && (e.key === "Enter" || e.key === " ")) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    return actions.search();
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  let action = KEYS[e.key];
  if (searchOpen && ["left", "right", "search", "pageUp", "pageDown"].includes(action)) return; // let the input have them
  if (searchOpen && e.key === "Backspace") return;
  if (!action && !searchOpen && /^[\p{L}\p{N} ]$/u.test(e.key)) {
    e.preventDefault();
    return typeSelect(e.key.toLowerCase());
  }
  if (!action) return;
  e.preventDefault();
  actions[action]();
}

// Gamepad API has no events for buttons, so poll. Directions auto-repeat when held.
const held = {};
function pollPads(t) {
  const state = { up: false, down: false, left: false, right: false, a: false, b: false, search: false, pageUp: false, pageDown: false };
  for (const p of navigator.getGamepads?.() || []) {
    if (!p) continue;
    const btn = (i) => Boolean(p.buttons[i]?.pressed);
    const [ax = 0, ay = 0] = p.axes;
    state.up ||= btn(12) || ay < -0.5;
    state.down ||= btn(13) || ay > 0.5;
    state.left ||= btn(14) || ax < -0.5;
    state.right ||= btn(15) || ax > 0.5;
    state.a ||= btn(0);
    state.b ||= btn(1);
    state.search ||= btn(3) || btn(9);
    state.pageUp ||= btn(4);
    state.pageDown ||= btn(5);
  }
  for (const [k, down] of Object.entries(state)) {
    if (!down) { delete held[k]; continue; }
    const h = held[k];
    if (!h) {
      held[k] = { since: t, last: t };
      actions[k]();
    } else if (["up", "down", "pageUp", "pageDown"].includes(k) && t - h.since > 400 && t - h.last > 90) {
      h.last = t;
      actions[k]();
    }
  }
  requestAnimationFrame(pollPads);
}

// ---- Startup ----

async function main() {
  $("signin-btn").addEventListener("click", () => signIn());
  $("signout-btn").addEventListener("click", () => logOut().then(() => location.reload()));

  let signInError = null;
  try { await redirectResult; } catch (e) { signInError = e; }
  const user = await currentUser();
  if (!user) {
    showStatus(signInError ? `Sign-in failed: ${signInError.code || signInError.message}` : "Sign in to open the library.", true);
    return;
  }
  $("signout-btn").hidden = false;
  showStatus("Loading library…");

  let games;
  try {
    const snap = await getDocs(query(collection(db, "games"), where("supported", "==", true)));
    games = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (e) {
    showStatus(e.code === "permission-denied"
      ? `${user.email} isn't on the allowlist.`
      : `Couldn't load the library: ${e.message}`);
    return;
  }
  if (!games.length) {
    showStatus("No playable games yet. Upload ROMs to the bucket.");
    return;
  }

  groups = buildGroups(games);
  fuse = new Fuse(games, {
    keys: [{ name: "title", weight: 0.7 }, { name: "systemName", weight: 0.2 }, { name: "flags", weight: 0.1 }],
    threshold: 0.35,
    ignoreLocation: true,
  });

  const restored = restorePos();
  $("status").hidden = true;
  $("library").hidden = false;
  $("search-btn").hidden = false;
  selectSystem(gi);
  renderSystems();
  setView(restored ? "games" : "systems");

  $("play-btn").addEventListener("click", play);
  $("back-systems").addEventListener("click", () => setView("systems"));
  $("back-games").addEventListener("click", () => setView("games"));
  $("search-btn").addEventListener("click", openSearch);
  $("search").addEventListener("click", (e) => e.target === $("search") && closeSearch());
  $("search-input").addEventListener("input", (e) => {
    const q = e.target.value.trim();
    results = q ? fuse.search(q, { limit: 30 }).map((r) => r.item) : [];
    ri = 0;
    renderResults();
  });
  window.addEventListener("keydown", onKey);
  requestAnimationFrame(pollPads);
}

main();
