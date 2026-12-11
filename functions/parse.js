// Turns a bucket object path into a game index document.
// Shared by the Cloud Function and the backfill script.
const crypto = require("crypto");
const path = require("path");

// Folder name -> EmulatorJS core. Unlisted folders are indexed as unsupported.
const SYSTEMS = {
  gb:               { core: "gb",       name: "Game Boy" },
  gbc:              { core: "gb",       name: "Game Boy Color" },
  gba:              { core: "gba",      name: "Game Boy Advance" },
  nds:              { core: "nds",      name: "Nintendo DS" },
  nes:              { core: "nes",      name: "NES" },
  famicom:          { core: "nes",      name: "Famicom" },
  fds:              { core: "nes",      name: "Famicom Disk System" },
  snes:             { core: "snes",     name: "Super Nintendo" },
  sfc:              { core: "snes",     name: "Super Famicom" },
  n64:              { core: "n64",      name: "Nintendo 64" },
  virtualboy:       { core: "vb",       name: "Virtual Boy" },
  psx:              { core: "psx",      name: "PlayStation" },
  megadrive:        { core: "segaMD",   name: "Mega Drive" },
  "megadrive-japan":{ core: "segaMD",   name: "Mega Drive (Japan)" },
  genesis:          { core: "segaMD",   name: "Genesis" },
  mastersystem:     { core: "segaMS",   name: "Master System" },
  gamegear:         { core: "segaGG",   name: "Game Gear" },
  segacd:           { core: "segaCD",   name: "Sega CD" },
  sega32x:          { core: "sega32x",  name: "Sega 32X" },
  pcengine:         { core: "pce",      name: "PC Engine" },
  ngp:              { core: "ngp",      name: "Neo Geo Pocket" },
  ngpc:             { core: "ngp",      name: "Neo Geo Pocket Color" },
  wonderswan:       { core: "ws",       name: "WonderSwan" },
  wonderswancolor:  { core: "ws",       name: "WonderSwan Color" },
  atari2600:        { core: "atari2600",name: "Atari 2600" },
  atari7800:        { core: "atari7800",name: "Atari 7800" },
  atarilynx:        { core: "lynx",     name: "Atari Lynx" },
  colecovision:     { core: "coleco",   name: "ColecoVision" },
  fbneo:            { core: "arcade",   name: "Arcade (FBNeo)" },
};

// R36-style hack folders -> base system.
const HACK_FOLDERS = {
  gbh: "gb", gbch: "gbc", gbah: "gba", ndsh: "nds", nesh: "nes", snesh: "snes",
  genh: "genesis", gamegearh: "gamegear", mastersystemh: "mastersystem",
};

const REGIONS = new Set([
  "USA", "Europe", "Japan", "World", "Australia", "Brazil", "Canada", "China",
  "France", "Germany", "Italy", "Korea", "Netherlands", "Spain", "Sweden",
  "Asia", "Taiwan", "Hong Kong", "UK", "Scandinavia", "Russia",
]);

const SKIP_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".mp4", ".xml", ".txt",
  ".db", ".dat", ".cfg", ".ini", ".json", ".md", ".pdf", ".srm", ".sav", ".state", ".rtc",
]);
// Disc systems: index the playable entry file, not track files.
const DISC_CORES = new Set(["psx", "segaCD"]);
const DISC_SKIP_EXT = new Set([".bin", ".img", ".sub", ".ccd", ".wav", ".ecm"]);
const SKIP_DIRS = new Set(["images", "imgs", "media", "manuals", "videos", "snap", "boxart"]);

function gameId(objectName) {
  return crypto.createHash("sha1").update(objectName).digest("hex").slice(0, 20);
}

function searchKey(s) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Returns a doc, or null if the object should not be indexed. */
function buildGameDoc(objectName, size) {
  if (!objectName.startsWith("roms/") || objectName.endsWith("/")) return null;

  const parts = objectName.split("/");          // roms/<folder>/.../<file>
  if (parts.length < 3) return null;
  const folder = parts[1].toLowerCase();
  if (parts.slice(2, -1).some((d) => SKIP_DIRS.has(d.toLowerCase()))) return null;

  const file = parts[parts.length - 1];
  if (file.startsWith(".")) return null;
  const ext = path.extname(file).toLowerCase();
  if (SKIP_EXT.has(ext)) return null;

  const isHackFolder = folder in HACK_FOLDERS;
  const system = isHackFolder ? HACK_FOLDERS[folder] : folder;
  const sys = SYSTEMS[system];
  if (sys && DISC_CORES.has(sys.core) && DISC_SKIP_EXT.has(ext)) return null;

  const base = file.slice(0, file.length - ext.length);
  const tags = [...base.matchAll(/[(\[]([^)\]]+)[)\]]/g)].map((m) => m[1].trim());
  const title = base.replace(/\s*[(\[].*$/, "").trim() || base;

  const regions = [];
  const flags = [];
  for (const t of tags) {
    const pieces = t.split(",").map((p) => p.trim());
    if (pieces.every((p) => REGIONS.has(p))) regions.push(...pieces);
    else flags.push(t);
  }

  const isHack = isHackFolder || flags.some((f) => /hack/i.test(f));

  return {
    id: gameId(objectName),
    path: objectName,
    file,
    folder,
    system,
    systemName: sys ? sys.name : system,
    core: sys ? sys.core : null,
    supported: Boolean(sys),
    title,
    sortTitle: searchKey(title).replace(/^the /, ""),
    searchKey: searchKey(`${title} ${sys ? sys.name : system} ${flags.join(" ")}`),
    regions,
    flags,
    isHack,
    ext,
    size: Number(size) || 0,
  };
}

const ROMAN = { 1: "i", 2: "ii", 3: "iii", 4: "iv", 5: "v", 6: "vi", 7: "vii", 8: "viii", 9: "ix", 10: "x" };

/**
 * Loose title key: "022 Final Fantasy Adventure", "Final Fantasy Adventure (USA)" and
 * "Legend, The" style names all reduce to the same lowercase words ("the" and a trailing "1" dropped).
 */
function titleKey(name) {
  let t = path.posix.basename(name).replace(/\.[^.]+$/, "").replace(/\s*[(\[].*$/, "");
  t = t.replace(/^\d{2,4}\s+(?!-)/, "").replace(/,\s*the$/i, "").replace(/^the\s+/i, "");
  return t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim()
    .replace(/\b([1-9]|10)\b/g, (n) => ROMAN[n])
    .replace(/\bthe\b/g, "").replace(/\s+i$/, "").replace(/\s+/g, " ").trim();
}

module.exports = { buildGameDoc, gameId, titleKey, SYSTEMS, HACK_FOLDERS };
