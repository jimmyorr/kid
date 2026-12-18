import type { MapDef } from '../engine/types';

// The schematic board: every map shares one layout of eight regions and thirteen borders, so each region
// becomes an equal tile on a fixed grid, with its borders drawn as straight links (like a subway map).
//
// Regions are matched to grid places by their index in the map's region list. Every map lists its regions
// in the same order, so index i means the same place on each (test/schematic.test.ts checks this).
//
// The grid, by [column, row], with the far tip (Red's home) at the left:
//
//            2,0.5 ─ 3,0
//           ╱     ╲  │  ╲
//   0,1 ─ 1,1     3,1 ─ 4,1
//           ╲     ╱  │  ╱
//            2,1.5 ─ 3,2
const GRID: [number, number][] = [
  [0, 1], // far tip
  [1, 1],
  [2, 0.5],
  [2, 1.5],
  [3, 0],
  [3, 1],
  [3, 2],
  [4, 1],
];

/** The borders every map has, by region index. */
export const SCHEMATIC_BORDERS: [number, number][] = [
  [0, 1], [1, 2], [1, 3], [2, 3], [2, 4], [2, 5], [3, 5], [3, 6], [4, 5], [4, 7], [5, 6], [5, 7], [6, 7],
];

export interface Tile { x: number; y: number; w: number; h: number }

export interface Schematic {
  box: [number, number, number, number];
  tiles: Tile[];
  /** Landscape only: the invader's tile, in a corner the regions leave empty. */
  offshore: Tile | null;
  /** Landscape only: the follower Supply tray, in the opposite empty corner from offshore. */
  supply: Tile | null;
  portrait: boolean;
}

/** Sizes in board units. Upright phones get narrower, squarer tiles three across. */
const SIZES = {
  wide: { w: 132, h: 100, gx: 46, gy: 34, m: 14 },
  tall: { w: 66, h: 90, gx: 8, gy: 12, m: 5 },
  /** Upright phones whose board spans the full width: five across, like the wide layout, but compact. */
  across: { w: 72, h: 62, gx: 8, gy: 10, m: 5 },
};

/**
 * Lays out `map` as a schematic. `real` gives each region's anchor as drawn on the geographic board (turned when
 * upright), so the schematic can be mirrored to keep each region on the same side as on the real map. `across`
 * keeps the grid running across on an upright phone, for a board that is wider than it is tall.
 */
export function layoutSchematic(map: MapDef, portrait: boolean, real: (i: number) => [number, number], across = false): Schematic {
  const down = portrait && !across;
  const S = !portrait ? SIZES.wide : down ? SIZES.tall : SIZES.across;
  // Grid places in screen order: columns run across, or down when upright (unless `across` keeps them across).
  const place = (i: number): [number, number] => (down ? [GRID[i][1], GRID[i][0]] : GRID[i]);
  const [cols, rows] = down ? [3, 5] : [5, 3];
  // Pick the mirroring that puts tiles closest to where their regions really are.
  const norm = (pts: [number, number][]) => {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return pts.map(([x, y]) => [(x - x0) / (x1 - x0 || 1), (y - y0) / (y1 - y0 || 1)]);
  };
  const want = norm(map.regions.map((_, i) => real(i)));
  let best = { fx: false, fy: false, cost: Infinity };
  for (const fx of [false, true])
    for (const fy of [false, true]) {
      const got = norm(map.regions.map((_, i) => {
        const [c, r] = place(i);
        return [fx ? cols - 1 - c : c, fy ? rows - 1 - r : r];
      }));
      const cost = got.reduce((a, p, i) => a + (p[0] - want[i][0]) ** 2 + (p[1] - want[i][1]) ** 2, 0);
      if (cost < best.cost) best = { fx, fy, cost };
    }
  const at = (c: number, r: number): Tile => ({ x: S.m + c * (S.w + S.gx), y: S.m + r * (S.h + S.gy), w: S.w, h: S.h });
  const tiles = map.regions.map((_, i) => {
    const [c, r] = place(i);
    return at(best.fx ? cols - 1 - c : c, best.fy ? rows - 1 - r : r);
  });
  let offshore: Tile | null = null;
  let supply: Tile | null = null;
  if (!portrait) {
    // The top or bottom corner beside the far tip and its neighbor (columns 0 and 1), whichever is nearer the
    // invader on the real map; Supply takes the opposite empty corner.
    const tip = tiles[0];
    const left = Math.min(tip.x, tiles[1].x);
    const top = real(0)[1] > (map.offshore.label.y ?? 0);
    const tOff = at(0, top ? 0 : rows - 1);
    const tSup = at(0, top ? rows - 1 : 0);
    offshore = { x: left, y: tOff.y, w: 2 * S.w + S.gx, h: S.h };
    supply = { x: left, y: tSup.y, w: 2 * S.w + S.gx, h: S.h };
  }
  const botPad = portrait ? 38 : 0;
  const box: [number, number, number, number] = [
    0,
    0,
    2 * S.m + cols * S.w + (cols - 1) * S.gx,
    2 * S.m + rows * S.h + (rows - 1) * S.gy + botPad,
  ];
  return { box, tiles, offshore, supply, portrait };
}

/** Splits a name over two lines when it's longer than `max` characters, preferring spaces or halving CJK/no-space names. */
export function wrapName(name: string, max: number): string[] {
  if (name.length <= max) return [name];
  if (!name.includes(' ')) {
    const mid = Math.ceil(name.length / 2);
    return [name.slice(0, mid), name.slice(mid)];
  }
  let best: string[] = [name];
  let worst = Infinity;
  const words = name.split(' ');
  for (let k = 1; k < words.length; k++) {
    const a = words.slice(0, k).join(' '), b = words.slice(k).join(' ');
    const w = Math.max(a.length, b.length);
    if (w < worst) [worst, best] = [w, [a, b]];
  }
  return best;
}
