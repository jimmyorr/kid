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


// CIEDE2000 color difference, for checking that no two region colors are easy to mix up.
function lab(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const f = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  const X = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const Y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const Z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}

function deltaE2000(c1: string, c2: string): number {
  const [L1, a1, b1] = lab(c1), [L2, a2, b2] = lab(c2);
  const rad = Math.PI / 180;
  const Cb = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  const h1 = ((Math.atan2(b1, a1p) / rad) + 360) % 360, h2 = ((Math.atan2(b2, a2p) / rad) + 360) % 360;
  let dh = h2 - h1;
  if (C1p * C2p === 0) dh = 0;
  else if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dL = L2 - L1, dC = C2p - C1p, dH = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * rad);
  const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
  let hb = h1 + h2;
  if (C1p * C2p !== 0) hb = Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
  const T = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad) + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.2 * Math.cos((4 * hb - 63) * rad);
  const SL = 1 + (0.015 * (Lb - 50) ** 2) / Math.sqrt(20 + (Lb - 50) ** 2), SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * T;
  const dt = 30 * Math.exp(-(((hb - 275) / 25) ** 2));
  const RT = -Math.sin(2 * dt * rad) * 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

const CHIP_OUTLINE = '#1d1d1d';

describe('palettes', () => {
  for (const p of PALETTES)
    it(`${p.label}: no two region colors are easy to mix up`, () => {
      const all = [p.homes.red, p.homes.blue, p.homes.yellow, ...p.others];
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++) expect(deltaE2000(all[i], all[j]), `${all[i]} vs ${all[j]}`).toBeGreaterThanOrEqual(17.5);
    });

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
