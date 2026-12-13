import { describe, expect, it } from 'vitest';
import { MAPS } from '../src/maps';
import { pickCompassCorner, renderCoastBathymetry, renderCompassRose } from '../src/ui/cartography';

describe('cartography', () => {
  for (const map of MAPS) {
    it(`builds bathymetry and checks compass placement cleanly for ${map.name}`, () => {
      const box = map.viewBox.split(/[\s,]+/).map(Number) as [number, number, number, number];
      const bathy = renderCoastBathymetry(map);
      expect(bathy).toContain('class="bathymetry"');
      const corner = pickCompassCorner(map, box);
      if (corner) {
        expect(corner.x).toBeGreaterThan(box[0]);
        expect(corner.x).toBeLessThan(box[0] + box[2]);
        expect(corner.y).toBeGreaterThan(box[1]);
        expect(corner.y).toBeLessThan(box[1] + box[3]);
        expect(renderCompassRose(corner.x, corner.y, corner.r)).toContain('class="compass"');
      }
    });
  }
});
