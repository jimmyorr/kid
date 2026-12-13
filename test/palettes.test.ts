import { describe, expect, it } from 'vitest';
import { MAPS } from '../src/maps';
import { PALETTES, regionColors } from '../src/maps/palettes';

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function hue(hex: string): number {
  const [r, g, b] = rgb(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// Hue ranges (degrees) that read as each faction's color family.
const FAMILY: Record<string, (h: number) => boolean> = {
  red: (h) => h >= 330 || h <= 25,
  blue: (h) => h >= 180 && h <= 250,
  yellow: (h) => h >= 35 && h <= 70,
};

const CHIP_OUTLINE = '#1d1d1d';

describe('palettes', () => {
  for (const map of MAPS)
    for (const p of PALETTES)
      describe(`${map.name} / ${p.label}`, () => {
        const fills = regionColors(map, p);

        it('colors every region', () => {
          expect(fills.every((c) => /^#[0-9a-f]{6}$/.test(c))).toBe(true);
          expect(new Set(fills).size).toBe(fills.length);
        });

        it("gives each faction's home a fill in that faction's color family", () => {
          for (const f of map.factions) {
            const fill = fills[map.regions.findIndex((r) => r.id === f.home)];
            expect(FAMILY[f.id](hue(fill)), `${f.name} home ${fill}`).toBe(true);
          }
        });

        it("keeps each faction's pieces readable on its home", () => {
          for (const f of map.factions) {
            const fill = fills[map.regions.findIndex((r) => r.id === f.home)];
            // Yellow on a yellow home can't contrast by lightness, so it leans on the dark outline.
            if (f.id === 'yellow') expect(contrast(CHIP_OUTLINE, fill)).toBeGreaterThanOrEqual(7);
            else expect(contrast(f.color, fill), `${f.name} on ${fill}`).toBeGreaterThanOrEqual(2);
          }
        });
      });
});
