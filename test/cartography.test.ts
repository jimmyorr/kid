import { describe, expect, it } from 'vitest';
import { MAPS } from '../src/maps';
import { parsePoints, pickBoardExtras, pickCompassCorner, renderCoastBathymetry, renderCompassRose } from '../src/ui/cartography';

function ptInPoly(x: number, y: number, pts: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

describe('cartography', () => {
  for (const map of MAPS) {
    it(`builds bathymetry and places supply + compass cleanly for ${map.name}`, () => {
      expect(map.shortName).toBeTruthy();
      const box = map.viewBox.split(/[\s,]+/).map(Number) as [number, number, number, number];
      const bathy = renderCoastBathymetry(map);
      expect(bathy).toContain('class="bathymetry"');

      const { supply, compass } = pickBoardExtras(map, box);
      expect(supply.x - supply.w / 2).toBeGreaterThanOrEqual(box[0]);
      expect(supply.x + supply.w / 2).toBeLessThanOrEqual(box[0] + box[2]);
      expect(supply.y - supply.h / 2).toBeGreaterThanOrEqual(box[1]);
      expect(supply.y + supply.h / 2).toBeLessThanOrEqual(box[1] + box[3]);
      expect(supply.chipPts).toHaveLength(3);

      expect(pickCompassCorner(map, box)).toEqual(compass);
      if (compass) {
        expect(compass.x).toBeGreaterThan(box[0]);
        expect(compass.x).toBeLessThan(box[0] + box[2]);
        expect(compass.y).toBeGreaterThan(box[1]);
        expect(compass.y).toBeLessThan(box[1] + box[3]);
        // Compass must not overlap the Supply tray.
        const overlapX = Math.abs(compass.x - supply.x) < supply.w / 2 + compass.r;
        const overlapY = Math.abs(compass.y - supply.y) < supply.h / 2 + compass.r;
        expect(overlapX && overlapY).toBe(false);
        expect(renderCompassRose(compass.x, compass.y, compass.r, map.northDeg ?? 0)).toContain('class="compass"');
      }

      // Every cartographic water label must sit inside the viewBox and in open water.
      const landPolys = [...map.regions.flatMap((r) => r.shape), ...map.offshore.shape, ...(map.contextLand ?? [])].map(parsePoints);
      for (const wl of map.waterLabels ?? []) {
        expect(wl.x).toBeGreaterThan(box[0]);
        expect(wl.x).toBeLessThan(box[0] + box[2]);
        expect(wl.y).toBeGreaterThan(box[1]);
        expect(wl.y).toBeLessThan(box[1] + box[3]);
        expect(landPolys.some((pts) => ptInPoly(wl.x, wl.y, pts)), `${map.name} waterLabel "${wl.name}"`).toBe(false);
      }

      // Offshore label and its 3 unrest circles (centered at y+22, r=10, x±30) must stay inside the viewBox.
      expect(map.offshore.label.x - 40, `${map.name} offshore left`).toBeGreaterThanOrEqual(box[0]);
      expect(map.offshore.label.x + 40, `${map.name} offshore right`).toBeLessThanOrEqual(box[0] + box[2]);
      expect(map.offshore.label.y - 14, `${map.name} offshore top`).toBeGreaterThanOrEqual(box[1]);
      expect(map.offshore.label.y + 32, `${map.name} offshore bottom`).toBeLessThanOrEqual(box[1] + box[3]);

      // Offshore and context landmasses must bleed past letterboxing without exposed straight crop borders into water.
      const bleed = 350;
      const inBleed = (x: number, y: number) =>
        x > box[0] - bleed && x < box[0] + box[2] + bleed && y > box[1] - bleed && y < box[1] + box[3] + bleed;
      for (const poly of [...map.offshore.shape, ...(map.contextLand ?? [])]) {
        const pts = parsePoints(poly);
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        for (let i = 0; i < pts.length; i++) {
          const [ax, ay] = pts[i];
          const [bx, by] = pts[(i + 1) % pts.length];
          const len = Math.hypot(ax - bx, ay - by);
          const onBBox =
            (ax === bx && (ax === minX || ax === maxX)) ||
            (ay === by && (ay === minY || ay === maxY));
          if (len > 40 && onBBox && (inBleed(ax, ay) || inBleed(bx, by))) {
            // Check both sides of the midpoint: a land-to-land border (e.g. NY-PA at 42°N) has land on both sides.
            const mx = (ax + bx) / 2;
            const my = (ay + by) / 2;
            const nx = ax === bx ? 4 : 0;
            const ny = ay === by ? 4 : 0;
            const sideA = landPolys.some((lp) => ptInPoly(mx + nx, my + ny, lp));
            const sideB = landPolys.some((lp) => ptInPoly(mx - nx, my - ny, lp));
            expect(
              sideA && sideB,
              `${map.name} background land has straight crop edge into water: ${ax},${ay}->${bx},${by}`,
            ).toBe(true);
          }
        }
      }
    });
  }
});
