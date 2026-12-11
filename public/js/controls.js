// Default EmulatorJS 4.2.3 input map, shown as a reference table.
// Mirrors EmulatorJS defaultControllers and its per-system button labels.
// Remaps made in the emulator's own Controls menu are not reflected here.

// EmulatorJS input id -> [keyboard, controller]
const INPUTS = {
  0: ["X", "Right face"],
  1: ["S", "Top face"],
  2: ["V", "Select / Back"],
  3: ["Enter", "Start"],
  8: ["Z", "Bottom face"],
  9: ["A", "Left face"],
  10: ["Q", "LB / L1"],
  11: ["E", "RB / R1"],
  12: ["Tab", "LT / L2"],
  13: ["R", "RT / R2"],
};
const DPAD = ["D-pad", "Arrow keys", "D-pad"];
const LSTICK = ["T F G H", "Left stick"];
const RSTICK = ["I J K L", "Right stick"];

// Per EmulatorJS control scheme: [label, input id] in display order.
const SCHEMES = {
  gb:     [["A", 8], ["B", 0], ["Select", 2], ["Start", 3]],
  nes:    [["A", 8], ["B", 0], ["Select", 2], ["Start", 3]],
  gba:    [["A", 8], ["B", 0], ["L", 10], ["R", 11], ["Select", 2], ["Start", 3]],
  snes:   [["A", 8], ["B", 0], ["X", 9], ["Y", 1], ["L", 10], ["R", 11], ["Select", 2], ["Start", 3]],
  nds:    [["A", 8], ["B", 0], ["X", 9], ["Y", 1], ["L", 10], ["R", 11], ["Select", 2], ["Start", 3]],
  n64:    [["A", 0], ["B", 1], ["Z", 12], ["L", 10], ["R", 11], ["Start", 3], ["Analog stick", LSTICK], ["C buttons", RSTICK]],
  segaMD: [["A", 1], ["B", 0], ["C", 8], ["X", 10], ["Y", 9], ["Z", 11], ["Start", 3], ["Mode", 2]],
  segaMS: [["Button 1 / Start", 0], ["Button 2", 8]],
  segaGG: [["Button 1", 0], ["Button 2", 8], ["Start", 3]],
  psx:    [["Cross", 0], ["Circle", 8], ["Square", 1], ["Triangle", 9], ["L1", 10], ["R1", 11], ["L2", 12], ["R2", 13],
           ["Select", 2], ["Start", 3], ["Left stick", LSTICK]],
  pce:    [["I", 8], ["II", 0], ["Select", 2], ["Run", 3]],
  ngp:    [["A", 0], ["B", 8], ["Option", 3]],
  lynx:   [["A", 8], ["B", 0], ["Option 1", 10], ["Option 2", 11], ["Start", 3]],
  atari2600: [["Fire", 0], ["Select", 2], ["Reset", 3]],
  atari7800: [["Button 1", 0], ["Button 2", 8], ["Select", 2], ["Pause", 3], ["Reset", 9]],
  arcade: [["Button 1", 8], ["Button 2", 0], ["Button 3", 9], ["Button 4", 1], ["Insert coin", 2], ["Start", 3]],
};
SCHEMES.segaCD = SCHEMES.sega32x = SCHEMES.segaMD;

/** Returns rows of [button, keyboard, controller] for an EmulatorJS core name. */
export function controlsFor(core) {
  const scheme = SCHEMES[core] || SCHEMES.snes;
  return [
    ...scheme.map(([label, input]) => Array.isArray(input) ? [label, ...input] : [label, ...INPUTS[input]]),
    DPAD,
  ];
}

/** Fills a <table> with the controls for a core. */
export function renderControls(table, core) {
  const head = document.createElement("tr");
  for (const h of ["Button", "Keyboard", "Controller"]) {
    const th = document.createElement("th");
    th.textContent = h;
    head.append(th);
  }
  table.replaceChildren(head, ...controlsFor(core).map((cells) => {
    const tr = document.createElement("tr");
    for (const c of cells) {
      const td = document.createElement("td");
      td.textContent = c;
      tr.append(td);
    }
    return tr;
  }));
}
