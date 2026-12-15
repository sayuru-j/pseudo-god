/**
 * Scene palette for the three.js renderer. Folio-2025 exact hexes where noted;
 * every coloured surface / light / fog / prop tint in `src/render3d/` must use
 * these named constants.
 */

/** Hex string form (`#rrggbb`) for TSL `color()` / CSS. */
export const Palette = {
  // Water (folio Terrain.js stops)
  seaShore: '#ffa94e',
  seaShallow: '#5bc2b9',
  seaDeep: '#13375f',
  foam: '#ffffff',

  // Grass (folio)
  grassMain: '#7f9e59',
  grassVariation: '#a9b879',
  grassDry: '#a9b879',
  grassShadow: '#aab99c',

  // Ground (folio bare land)
  ground: '#ffa94e',
  groundWarm: '#ffcf8b',

  // Sand / beach
  sand: '#ebd1a3',
  sandWet: '#baa084',
  sandShadow: '#c3af96',
  seaFoam: '#ddede2',

  // Rock (folio slab / stone)
  rock: '#978b7b',
  rockShaded: '#62594f',
  rockShadow: '#b4ada2',
  rockDark: '#7c7691',

  // Soil / wood
  soil: '#988165',
  wood: '#a49876',
  trunk: '#574e37',
  trunkDark: '#4a413c',
  bark: '#b36d45',

  // Fire / heat
  fire: '#e56202',
  fireHot: '#ec3f1c',
  embers: '#c30e3a',

  // Flowers
  flowerPink: '#ed719f',
  flowerPurple: '#c366ef',
  flowerPale: '#fde6e1',
  flowerYellow: '#e4a90c',

  // Cherry leaves (folio World colours)
  cherryLeaf: '#ff6d6d',
  cherryShade: '#ff9990',

  // Birch / oak foliage (folio)
  oakLeafA: '#b4b536',
  oakLeafB: '#d8cf3b',
  birchLeafA: '#ff4f2b',
  birchLeafB: '#ff903f',

  // Man
  manShirt: '#ec3f1c',
  manSkin: '#eec3af',
  manHair: '#1e0603',
  manGhost: '#afa9a3',

  // Lighting / atmosphere (folio day defaults)
  sun: '#ffd2c2',
  shadow: '#6d3fff',
  fog: '#adbcc7',
  fogB: '#8298b0',
  bounce: '#82487f',

  // Day cycle (folio DayCycles.js exact)
  duskLight: '#ff8181',
  duskShadow: '#4e009c',
  duskFogA: '#a398a2',
  duskFogB: '#677690',
  nightLight: '#3240ff',
  nightShadow: '#2f00db',
  nightFogA: '#364759',
  nightFogB: '#192337',
  dawnLight: '#ffa882',
  dawnShadow: '#db004f',
  dawnFogA: '#b9a7a5',
  dawnFogB: '#8498ad',

  // UI accents
  uiAccent: '#e56202',

  // Burnt trees
  burntTrunk: '#4a413c',
  burntChar: '#1e0603',
} as const;

export type PaletteKey = keyof typeof Palette;

/** Numeric `0xrrggbb` for THREE lights / materials that want a number. */
export const PaletteHex: { [K in PaletteKey]: number } = Object.fromEntries(
  (Object.keys(Palette) as PaletteKey[]).map((key) => [
    key,
    Number.parseInt(Palette[key].slice(1), 16),
  ]),
) as { [K in PaletteKey]: number };
