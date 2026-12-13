import { describe, expect, it } from 'vitest';
import { MAPS } from '../src/maps';
import { SCHEMATIC_BORDERS, layoutSchematic } from '../src/ui/schematic';

const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

describe('schematic board', () => {
  for (const m of MAPS) {
    it(`${m.name} lists its regions in the shared order`, () => {
      const idx = (id: string) => m.regions.findIndex((r) => r.id === id);
      const mine = m.borders.map(([a, b]) => key(idx(a), idx(b))).sort();
      expect(mine).toEqual(SCHEMATIC_BORDERS.map(([a, b]) => key(a, b)).sort());
      expect(idx(m.factions[0].home)).toBe(0);
    });
    it(`${m.name} tiles don't overlap`, () => {
      for (const portrait of [false, true]) {
        const { tiles, offshore } = layoutSchematic(m, portrait, (i) => [m.regions[i].label.x, m.regions[i].label.y]);
        const all = offshore ? [...tiles, offshore] : tiles;
        all.forEach((a, i) =>
          all.forEach((b, j) => {
            if (j > i) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
          }),
        );
      }
    });
  }
});
