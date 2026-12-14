import { describe, expect, it } from 'vitest';
import { MAPS } from '../src/maps';
import { pickBoardExtras, pickCompassCorner, renderCoastBathymetry, renderCompassRose } from '../src/ui/cartography';

describe('cartography', () => {
  for (const map of MAPS) {
    it(`builds bathymetry and places supply + compass cleanly for ${map.name}`, () => {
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
    });
  }
});
