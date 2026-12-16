import type { MapDef } from '../engine/types';

export interface Point {
  x: number;
  y: number;
}

/** Parses an SVG polygon `points` string into numeric coordinate pairs. */
export function parsePoints(poly: string): [number, number][] {
  const out: [number, number][] = [];
  for (const tok of poly.trim().split(/\s+/)) {
    const [a, b] = tok.split(',').map(Number);
    if (Number.isFinite(a) && Number.isFinite(b)) out.push([a, b]);
  }
  return out;
}

function pointInPoly(p: Point, pts: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export interface SupplySlot {
  /** Center of the Supply tray in SVG viewBox coordinates. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Exact SVG center coordinates of the 3 faction chips (Red, Blue, Yellow). */
  chipPts: [number, number][];
}

export interface BoardExtras {
  supply: SupplySlot;
  compass: { x: number; y: number; r: number } | null;
}

function collectMapObstacles(m: MapDef): {
  obstacles: Point[];
  landPolys: [number, number][][];
  ctxObstacles: Point[];
  ctxPolys: [number, number][][];
} {
  const obstacles: Point[] = [
    { x: m.offshore.label.x, y: m.offshore.label.y },
    { x: m.offshore.label.x, y: m.offshore.label.y + 22 },
  ];
  const landPolys: [number, number][][] = [];
  for (const reg of m.regions) {
    obstacles.push(reg.label);
    if (reg.nameAt) obstacles.push({ x: reg.nameAt.x, y: reg.nameAt.y });
    for (const poly of reg.shape) {
      const pts = parsePoints(poly);
      landPolys.push(pts);
      for (let i = 0; i < pts.length; i += 2) obstacles.push({ x: pts[i][0], y: pts[i][1] });
    }
  }
  for (const poly of m.offshore.shape) {
    const pts = parsePoints(poly);
    landPolys.push(pts);
    for (let i = 0; i < pts.length; i += 2) obstacles.push({ x: pts[i][0], y: pts[i][1] });
  }
  const ctxObstacles: Point[] = [];
  const ctxPolys: [number, number][][] = [];
  for (const poly of m.contextLand ?? []) {
    const pts = parsePoints(poly);
    ctxPolys.push(pts);
    for (let i = 0; i < pts.length; i += 2) ctxObstacles.push({ x: pts[i][0], y: pts[i][1] });
  }
  return { obstacles, landPolys, ctxObstacles, ctxPolys };
}

function minClearance(p: Point, obstacles: Point[], landPolys: [number, number][][]): number {
  if (landPolys.some((pts) => pointInPoly(p, pts))) return -1;
  let minD = Infinity;
  for (const o of obstacles) {
    const d = Math.hypot(p.x - o.x, p.y - o.y);
    if (d < minD) minD = d;
  }
  return minD;
}

/**
 * Places the on-map Supply tray in the clearest open-water corner of `box`, and places
 * the cartographic compass rose in the best remaining open-water spot (either another
 * clear corner or beside Supply along the ocean edge) without overlapping land or Supply.
 */
export function pickBoardExtras(m: MapDef, box: [number, number, number, number]): BoardExtras {
  const [vx, vy, vw, vh] = box;
  const { obstacles, landPolys, ctxObstacles, ctxPolys } = collectMapObstacles(m);
  const allObstacles = ctxObstacles.length ? [...obstacles, ...ctxObstacles] : obstacles;
  const allPolys = ctxPolys.length ? [...landPolys, ...ctxPolys] : landPolys;

  // Supply tray geometry (108 x 54): italic header + 3 tactile faction chips.
  const sw = 108;
  const sh = 54;
  const sxPad = sw / 2 + 14;
  const syPad = sh / 2 + 14;
  const supplyCorners: Point[] = [
    { x: vx + vw - sxPad, y: vy + vh - syPad }, // bottom-right
    { x: vx + vw - sxPad, y: vy + syPad }, // top-right
    { x: vx + sxPad, y: vy + syPad }, // top-left
    { x: vx + sxPad, y: vy + vh - syPad }, // bottom-left
  ];

  let bestSup = supplyCorners[0];
  let bestSupDist = -Infinity;
  for (const c of supplyCorners) {
    // Check center and left/right edges of the tray so the full box stays in open water.
    const d = Math.min(
      minClearance(c, obstacles, landPolys),
      minClearance({ x: c.x - sw * 0.42, y: c.y }, obstacles, landPolys),
      minClearance({ x: c.x + sw * 0.42, y: c.y }, obstacles, landPolys),
    );
    if (d > bestSupDist) {
      bestSupDist = d;
      bestSup = c;
    }
  }

  const sx = Math.round(bestSup.x);
  const sy = Math.round(bestSup.y);
  const chipY = sy + 9;
  const supply: SupplySlot = {
    x: sx,
    y: sy,
    w: sw,
    h: sh,
    chipPts: [
      [sx - 30, chipY],
      [sx, chipY],
      [sx + 30, chipY],
    ],
  };

  // Compass rose: prefer an open-water corner clear of context land, or tuck alongside Supply in open ocean.
  const r = Math.max(16, Math.min(26, Math.min(vw, vh) * 0.064));
  const cPad = r + 16;
  const compassCandidates: Point[] = [
    { x: vx + vw - cPad, y: vy + vh - cPad },
    { x: vx + cPad, y: vy + vh - cPad },
    { x: vx + vw - cPad, y: vy + cPad },
    { x: vx + cPad, y: vy + cPad },
    // Adjacent open-water fallback along the same horizontal edge as Supply (e.g. Long Island Atlantic / Cowneck Sound).
    { x: sx > vx + vw / 2 ? sx - sw / 2 - r - 20 : sx + sw / 2 + r + 20, y: sy },
  ];

  let bestComp: Point | null = null;
  let bestCompScore = 0;
  for (const c of compassCandidates) {
    // Keep clear of the Supply tray bounding box.
    const hitsSupply = Math.abs(c.x - sx) < sw / 2 + r + 12 && Math.abs(c.y - sy) < sh / 2 + r + 10;
    if (hitsSupply) continue;
    if (c.x - r < vx + 6 || c.x + r > vx + vw - 6 || c.y - r < vy + 6 || c.y + r > vy + vh - 6) continue;
    const baseD = minClearance(c, obstacles, landPolys);
    if (baseD < r * 1.35) continue;
    const fullD = minClearance(c, allObstacles, allPolys);
    // Strongly prefer true open water clear of context shorelines, while still allowing context-land fallback (e.g. Manhattan).
    const score = fullD >= r * 1.15 ? 1000 + fullD : baseD;
    if (score > bestCompScore) {
      bestCompScore = score;
      bestComp = c;
    }
  }
  const compass = bestComp ? { x: Math.round(bestComp.x), y: Math.round(bestComp.y), r: Math.round(r) } : null;
  return { supply, compass };
}

/**
 * Picks the corner of `box` (`[vx, vy, vw, vh]`) in open water furthest from all land
 * (both playable regions and offshore landmass), for placing a small cartographic compass rose.
 * Returns null if every corner is crowded.
 */
export function pickCompassCorner(m: MapDef, box: [number, number, number, number]): { x: number; y: number; r: number } | null {
  return pickBoardExtras(m, box).compass;
}

/**
 * Shared SVG `<defs>` for cartographic rendering: ocean vignette, nautical wave & graticule
 * patterns, offshore hachures, subtle board-stock paper texture, and tactile token sheen.
 */
export function mapDefs(idPrefix: string): string {
  return `<defs>
    <radialGradient id="${idPrefix}-ocean" cx="50%" cy="46%" r="68%">
      <stop offset="0%" stop-color="var(--water-hi)" />
      <stop offset="72%" stop-color="var(--water-mid)" />
      <stop offset="100%" stop-color="var(--water-lo)" />
    </radialGradient>
    <pattern id="${idPrefix}-graticule" width="64" height="64" patternUnits="userSpaceOnUse">
      <path d="M64 0 H0 V64" fill="none" stroke="var(--grid-ink)" stroke-width="0.6" />
    </pattern>
    <pattern id="${idPrefix}-waves" width="44" height="22" patternUnits="userSpaceOnUse">
      <path d="M2 11 q5-3 10 0 t10 0 M24 20 q5-3 10 0 t10 0" fill="none" stroke="var(--wave-ink)" stroke-width="0.7" stroke-linecap="round" />
    </pattern>
    <pattern id="${idPrefix}-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
      <line x1="0" y1="0" x2="0" y2="7" stroke="var(--offshore-hatch)" stroke-width="1.1" />
    </pattern>
    <pattern id="${idPrefix}-paper" width="12" height="12" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="3" r="0.55" fill="var(--paper-grain)" />
      <circle cx="8" cy="9" r="0.5" fill="var(--paper-grain)" />
      <path d="M0 6 H12 M6 0 V12" stroke="var(--paper-weave)" stroke-width="0.4" />
    </pattern>
    <linearGradient id="${idPrefix}-land-light" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16" />
      <stop offset="55%" stop-color="#ffffff" stop-opacity="0" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.12" />
    </linearGradient>
    <radialGradient id="${idPrefix}-chip-sheen" cx="34%" cy="28%" r="70%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.34" />
      <stop offset="55%" stop-color="#ffffff" stop-opacity="0" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.24" />
    </radialGradient>
    <filter id="${idPrefix}-shadow" x="-25%" y="-25%" width="150%" height="150%">
      <feDropShadow dx="0" dy="1.4" stdDeviation="1.2" flood-color="#000000" flood-opacity="0.32" />
    </filter>
  </defs>`;
}

/**
 * Renders layered coastal bathymetry + coastline shadow behind all playable land polygons.
 * Because playable regions are drawn on top, shared inland borders are covered and only
 * true outer coastlines display the ocean contours and crisp shoreline ink.
 */
export function renderCoastBathymetry(m: MapDef): string {
  const landPolys = m.regions.flatMap((r) => r.shape).map((p) => `<polygon points="${p}"/>`).join('');
  const offPolys = m.offshore.shape.map((p) => `<polygon points="${p}"/>`).join('');
  const ctxPolys = (m.contextLand ?? []).map((p) => `<polygon points="${p}"/>`).join('');
  return (
    `<g class="bathymetry" aria-hidden="true">` +
    `<g class="bathy-outer">${landPolys}${offPolys}${ctxPolys}</g>` +
    `<g class="bathy-inner">${landPolys}${offPolys}${ctxPolys}</g>` +
    `<g class="coast-shadow">${landPolys}</g>` +
    `<g class="coast-ink">${landPolys}</g>` +
    `</g>`
  );
}

/** Renders a delicate 8-point cartographic compass rose at (x, y) with radius r. */
export function renderCompassRose(x: number, y: number, r: number, northDeg = 0): string {
  const s = r * 0.24;
  const d = r * 0.56;
  const ds = r * 0.16;
  const nY = -r - 6;
  const nRot = northDeg ? ` transform="rotate(${-northDeg} 0 ${nY.toFixed(1)})"` : '';
  return (
    `<g class="compass" transform="translate(${x} ${y}) rotate(${northDeg})" aria-hidden="true">` +
    `<circle r="${(r * 0.72).toFixed(1)}" class="compass-ring"/>` +
    `<circle r="${(r * 0.62).toFixed(1)}" class="compass-ring thin"/>` +
    // Diagonal points (NE, SE, SW, NW)
    `<polygon points="0,${-s} ${d},${-d} ${s},0 ${d},${d} 0,${s} ${-d},${d} ${-s},0 ${-d},${-d}" class="compass-minor"/>` +
    // Cardinal points (dark/light split facets)
    `<polygon points="0,${-r} ${s},0 0,0" class="compass-dark"/>` +
    `<polygon points="0,${-r} ${-s},0 0,0" class="compass-light"/>` +
    `<polygon points="${r},0 0,${s} 0,0" class="compass-dark"/>` +
    `<polygon points="${r},0 0,${-s} 0,0" class="compass-light"/>` +
    `<polygon points="0,${r} ${-s},0 0,0" class="compass-dark"/>` +
    `<polygon points="0,${r} ${s},0 0,0" class="compass-light"/>` +
    `<polygon points="${-r},0 0,${-s} 0,0" class="compass-dark"/>` +
    `<polygon points="${-r},0 0,${s} 0,0" class="compass-light"/>` +
    `<circle r="${(ds * 0.9).toFixed(1)}" class="compass-hub"/>` +
    `<text x="0" y="${nY.toFixed(1)}" class="compass-n" text-anchor="middle" dominant-baseline="central"${nRot}>N</text>` +
    `</g>`
  );
}

/** Renders a subtle double-line cartographic frame (neatline) inside the map viewBox. */
export function renderNeatline(box: [number, number, number, number]): string {
  const [vx, vy, vw, vh] = box;
  const m1 = 4;
  const m2 = 7;
  return (
    `<g class="neatline" aria-hidden="true">` +
    `<rect x="${vx + m1}" y="${vy + m1}" width="${vw - 2 * m1}" height="${vh - 2 * m1}" rx="6"/>` +
    `<rect x="${vx + m2}" y="${vy + m2}" width="${vw - 2 * m2}" height="${vh - 2 * m2}" rx="4" class="inner"/>` +
    `</g>`
  );
}
