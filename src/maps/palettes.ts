import type { MapDef } from '../engine/types';

// Region fill palettes, borrowed from jimmyorr/counters.
// Each faction's home region always takes the palette's color in that faction's
// family (red, blue, yellow). The other five colors go to a map's other regions
// in the order the map lists them in `otherRegions`.
// Some of the others were nudged (2026-12-18) so that no two of a palette's eight
// colors are closer than about 18 CIEDE2000; test/palettes.test.ts checks it.

export interface Palette {
  id: string;
  label: string;
  homes: { red: string; blue: string; yellow: string };
  /** Five colors for the non-home regions, in the map's `otherRegions` order. */
  others: [string, string, string, string, string];
}

export const PALETTES: Palette[] = [
  {
    id: 'pastel',
    label: 'Pastel',
    homes: { red: '#fdb2c8', blue: '#93ddfa', yellow: '#e9cf87' }, // pink, sky, butter
    others: ['#a8dd86', '#d297f3', '#f7b290', '#d2d8f9', '#86e6d3'], // leaf green, lilac, apricot, periwinkle, mint
  },
  {
    // counters' Bold, mixed halfway toward white so pieces and labels read on it.
    // Its amber comes out tan at that strength, so the yellow home is a golden
    // yellow in the same spirit instead.
    id: 'bold',
    label: 'Bold',
    homes: { red: '#e39a88', blue: '#85aaee', yellow: '#e9c46a' }, // red-orange, royal blue, gold
    others: ['#adc089', '#c27af7', '#f789ba', '#8ac0c3', '#d2bfec'], // grass green, purple, pink, teal, lavender
  },
  {
    id: 'vintage',
    label: 'Vintage',
    homes: { red: '#d48871', blue: '#7da2c9', yellow: '#d8b260' }, // terracotta, denim, mustard
    others: ['#9bb48e', '#966caa', '#e07fa2', '#c3addf', '#5ebcbd'], // sage, plum, dusty rose, mauve, dusty teal
  },
  {
    id: 'accessible',
    label: 'Accessible',
    homes: { red: '#f6a696', blue: '#85e1f8', yellow: '#d4db4c' }, // salmon, sky, citron
    others: ['#bcfbbb', '#9b72ef', '#c37d31', '#94b4f4', '#349984'], // mint, violet, caramel, periwinkle, teal
  },
];

export const DEFAULT_PALETTE = 'vintage';

export const paletteById = (id: string | undefined): Palette =>
  PALETTES.find((p) => p.id === id) ?? PALETTES.find((p) => p.id === DEFAULT_PALETTE)!;

/** Fill color for every region of `map`, by region index. */
export function regionColors(map: MapDef, palette: Palette): string[] {
  const homeColors = [palette.homes.red, palette.homes.blue, palette.homes.yellow];
  return map.regions.map((r) => {
    const f = map.factions.findIndex((x) => x.home === r.id);
    if (f >= 0) return homeColors[f];
    return palette.others[map.otherRegions.indexOf(r.id)];
  });
}
