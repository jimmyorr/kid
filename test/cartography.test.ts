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
      const landPolys = [...map.regions.flatMap((r) => r.shape), ...map.offshore.shape].map(parsePoints);
      for (const wl of map.waterLabels ?? []) {
        expect(wl.x).toBeGreaterThan(box[0]);
        expect(wl.x).toBeLessThan(box[0] + box[2]);
        expect(wl.y).toBeGreaterThan(box[1]);
        expect(wl.y).toBeLessThan(box[1] + box[3]);
        expect(landPolys.some((pts) => ptInPoly(wl.x, wl.y, pts)), `${map.name} waterLabel "${wl.name}"`).toBe(false);
      }
    });
  }
});
