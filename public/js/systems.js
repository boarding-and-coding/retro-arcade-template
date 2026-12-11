// Display order and theme per system folder (see functions/parse.js SYSTEMS).
// Themes are original, loosely era-inspired palettes defined in css/app.css.
export const SYSTEM_META = {
  gb:               { theme: "lcd",     short: "GB" },
  gbc:              { theme: "pocket",  short: "GBC" },
  gba:              { theme: "indigo",  short: "GBA" },
  nds:              { theme: "dual",    short: "NDS" },
  nes:              { theme: "eight",   short: "NES" },
  famicom:          { theme: "eight",   short: "FC" },
  fds:              { theme: "eight",   short: "FDS" },
  snes:             { theme: "sixteen", short: "SNES" },
  sfc:              { theme: "sixteen", short: "SFC" },
  n64:              { theme: "poly",    short: "N64" },
  virtualboy:       { theme: "redline", short: "VB" },
  megadrive:        { theme: "blast",   short: "MD" },
  "megadrive-japan":{ theme: "blast",   short: "MD" },
  genesis:          { theme: "blast",   short: "GEN" },
  mastersystem:     { theme: "blast",   short: "SMS" },
  gamegear:         { theme: "blast",   short: "GG" },
  segacd:           { theme: "disc",    short: "SCD" },
  sega32x:          { theme: "blast",   short: "32X" },
  psx:              { theme: "disc",    short: "PS" },
  pcengine:         { theme: "arcade",  short: "PCE" },
  ngp:              { theme: "arcade",  short: "NGP" },
  ngpc:             { theme: "arcade",  short: "NGPC" },
  wonderswan:       { theme: "lcd",     short: "WS" },
  wonderswancolor:  { theme: "pocket",  short: "WSC" },
  atari2600:        { theme: "wood",    short: "2600" },
  atari7800:        { theme: "wood",    short: "7800" },
  atarilynx:        { theme: "arcade",  short: "LYNX" },
  colecovision:     { theme: "wood",    short: "CV" },
  fbneo:            { theme: "arcade",  short: "ARC" },
};

const ORDER = Object.keys(SYSTEM_META);

export function systemRank(system) {
  const i = ORDER.indexOf(system);
  return i === -1 ? ORDER.length : i;
}

export function metaFor(system) {
  return SYSTEM_META[system] || { theme: "arcade", short: system.toUpperCase() };
}
