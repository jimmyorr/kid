// Where pieces and names go on the phone board, and how big the board is.

import type { MapDef } from '../engine/types';
import { PORTRAIT } from './media';
import { stagedGatherDelta } from './selection';
import type { UI } from './state';

type PieceBox = { x0: number; x1: number; y0: number; y1: number };
const boxesHit = (a: PieceBox, b: PieceBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Where each region's pieces go on the turned board. Pieces huddle (two side by side, three in a triangle). A
 * cluster switches to another shape (an upside-down triangle, a column or a row) only where that keeps pieces off
 * a neighbor's and inside their own region better, and clusters that still touch are nudged apart a little.
 */
export function layoutPieces(ui: UI, P: (x: number, y: number) => [number, number], R: number) {
  const s = ui.state!;
  const h = 1.05 * R;
  const huddle = (n: number): [number, number][] =>
    n <= 1 ? [[0, 0]] : n === 2 ? [[-h, 0], [h, 0]] : [[-h, -0.9 * R], [h, -0.9 * R], [0, 0.9 * R]];
  const column = (n: number): [number, number][] => Array.from({ length: n }, (_, k) => [0, (k - (n - 1) / 2) * 2.1 * R]);
  const boxOf = (c: [number, number], offs: [number, number][]): PieceBox => ({
    x0: c[0] + Math.min(...offs.map((o) => o[0])) - R,
    x1: c[0] + Math.max(...offs.map((o) => o[0])) + R,
    y0: c[1] + Math.min(...offs.map((o) => o[1])) - R,
    y1: c[1] + Math.max(...offs.map((o) => o[1])) + R,
  });
  const L = s.map.regions.map((r, i) => {
    const n = s.regions[i].marker === null ? [0, 1, 2].filter((f) => s.regions[i].followers[f] + stagedGatherDelta(ui, i, f) > 0).length : 0;
    const anchor = P(r.label.x, r.label.y);
    const offs = huddle(n);
    return { n, anchor, home: [...anchor] as [number, number], c: [...anchor] as [number, number], offs, box: boxOf(anchor, offs) };
  });
  // Nudges clusters that still touch apart a little, starting from their home spots.
  const push = () => {
    for (const q of L) {
      q.c = [...q.home];
      q.box = boxOf(q.c, q.offs);
    }
    for (let pass = 0; pass < 12; pass++) {
      let moved = false;
      L.forEach((a, i) =>
        L.forEach((b, j) => {
          if (j <= i || !boxesHit(a.box, b.box)) return;
          const ox = Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0);
          const oy = Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0);
          const ax = ox < oy ? 0 : 1; // push apart along the axis that overlaps less
          const d = (Math.min(ox, oy) + 1) / 2;
          const sign = a.c[ax] < b.c[ax] || (a.c[ax] === b.c[ax] && i < j) ? -1 : 1;
          for (const [q, sg] of [[a, sign], [b, -sign]] as const) {
            const next = q.c[ax] + sg * d;
            // Control markers stay put, and pieces don't stray far from their region.
            if (q.n === 0 || Math.abs(next - q.home[ax]) > 2.2 * R) continue;
            q.c[ax] = next;
            q.box = boxOf(q.c, q.offs);
            moved = true;
          }
        }),
      );
      if (!moved) break;
    }
  };
  const inRegion = regionTester(s.map, P);
  // Points around a piece's rim: a piece reads as its region's only when all of it sits inside that region.
  const rim = [0, 1, 2, 3, 4, 5, 6, 7].map((k): [number, number] => [0.85 * R * Math.cos((k * Math.PI) / 4), 0.85 * R * Math.sin((k * Math.PI) / 4)]);
  // How good a layout is: pieces of different regions touching is worst, then pieces over a region border, then
  // how far clusters moved from their region's spot, then shapes other than the huddle.
  const shapeCost = new Map<number, number>();
  // Each region's name goes right above or below its pieces, so a layout that leaves no room for it there costs more.
  const LF = rotSizes().LF;
  const homes = new Set(s.map.factions.map((f) => f.home));
  const nameW = s.map.regions.map((r) => (r.name.length + (homes.has(r.id) ? 1.5 : 0)) * LF * 0.56 + LF * 0.65);
  // Pieces over a region's border, remembered per cluster spot and shape since the search revisits them often.
  const borderMemo = new Map<string, number>();
  const shapeIds = new Map<[number, number][], number>();
  const borderCost = (i: number, c: [number, number], offs: [number, number][]) => {
    if (!shapeIds.has(offs)) shapeIds.set(offs, shapeIds.size);
    const key = `${i}|${Math.round(c[0] * 2)}|${Math.round(c[1] * 2)}|${shapeIds.get(offs)}`;
    let v = borderMemo.get(key);
    if (v === undefined) {
      v = 0;
      for (const [ox, oy] of offs) {
        const [x, y] = [c[0] + ox, c[1] + oy];
        if (!inRegion(i, x, y)) v += 3;
        for (const [dx, dy] of rim) if (!inRegion(i, x + dx, y + dy)) v += 1;
      }
      borderMemo.set(key, v);
    }
    return v;
  };
  // The board's top edge, as rotatedBox draws it: a name can't go above it.
  const topEdge =
    Math.min(...inRegionTops(s.map, P), ...L.map((q) => q.anchor[1] - 1.9 * R)) - LF * 1.8;
  const cost = () => {
    let c = 0;
    const pts = L.map((q) => q.offs.map((o): [number, number] => [q.c[0] + o[0], q.c[1] + o[1]]));
    const blocked = (i: number, x0: number, x1: number, y0: number, y1: number) =>
      y0 < topEdge ||
      pts.some((ps, j) => j !== i && ps.some(([x, y]) => Math.hypot(Math.max(0, x0 - x, x - x1), Math.max(0, y0 - y, y - y1)) < R + 1));
    L.forEach((q, i) => {
      const cx = (q.box.x0 + q.box.x1) / 2;
      const [x0, x1] = [cx - nameW[i] / 2, cx + nameW[i] / 2];
      if (blocked(i, x0, x1, q.box.y0 - LF * 1.5, q.box.y0) && blocked(i, x0, x1, q.box.y1, q.box.y1 + LF * 1.6)) c += 5;
      c += Math.hypot(q.c[0] - q.anchor[0], q.c[1] - q.anchor[1]) / R;
      c += shapeCost.get(i) ?? 0;
      c += borderCost(i, q.c, q.offs);
      for (let j = i + 1; j < L.length; j++)
        for (const [x, y] of pts[i]) for (const [u, v] of pts[j]) c += 40 * Math.max(0, 2.15 * R - Math.hypot(x - u, y - v)) / R;
    });
    return c;
  };
  // Each cluster tries a few shapes and small moves off its region's spot; keep whichever makes the whole board read
  // best. The huddle is preferred, and a straight column only wins where it really avoids a clash.
  const shapes = (n: number): [[number, number][], number][] =>
    n <= 1
      ? [[huddle(n), 0]]
      : n === 2
        ? [[huddle(2), 0], [column(2), 0.6]]
        : [[huddle(3), 0], [[[0, -0.9 * R], [-h, 0.9 * R], [h, 0.9 * R]], 0.15], [column(3), 0.9], [[[-2 * h, 0], [0, 0], [2 * h, 0]], 0.9]];
  const shapeList = [0, 1, 2, 3].map(shapes);
  const shifts: [number, number][] = [[0, 0]];
  for (const d of [0.6, 1.2, 1.8]) shifts.push([d, 0], [-d, 0], [0, d], [0, -d], [d * 0.7, d * 0.7], [-d * 0.7, d * 0.7], [d * 0.7, -d * 0.7], [-d * 0.7, -d * 0.7]);
  push();
  let best = cost();
  for (let round = 0; round < 3; round++) {
    let improved = false;
    L.forEach((q, i) => {
      if (q.n < 1) return;
      // Skip candidates whose own cost (move, shape, border) already exceeds what they could win back from
      // clashes with neighbors and room for the name; this keeps the search quick.
      push();
      const own = (c: [number, number], offs: [number, number][], extra: number) =>
        Math.hypot(c[0] - q.anchor[0], c[1] - q.anchor[1]) / R + extra + borderCost(i, c, offs);
      let clash = 5;
      for (const [j, r] of L.entries())
        if (j !== i)
          for (const [ox, oy] of q.offs)
            for (const [px, py] of r.offs) clash += 40 * Math.max(0, 2.15 * R - Math.hypot(q.c[0] + ox - r.c[0] - px, q.c[1] + oy - r.c[1] - py)) / R;
      const limit = own(q.c, q.offs, shapeCost.get(i) ?? 0) + clash;
      for (const [offs, extra] of shapeList[q.n])
        for (const [dx, dy] of shifts) {
          const home: [number, number] = [q.anchor[0] + dx * R, q.anchor[1] + dy * R];
          if (own(home, offs, extra) > limit) continue;
          const prev = { offs: q.offs, extra: shapeCost.get(i) ?? 0, home: q.home };
          q.offs = offs;
          q.home = home;
          shapeCost.set(i, extra);
          push();
          const c = cost();
          if (c < best - 1e-6) {
            best = c;
            improved = true;
          } else {
            q.offs = prev.offs;
            q.home = prev.home;
            shapeCost.set(i, prev.extra);
          }
        }
    });
    if (!improved) break;
  }
  push();
  return L;
}

/** Each region's topmost point on the turned board. */
function inRegionTops(m: MapDef, P: (x: number, y: number) => [number, number]): number[] {
  return m.regions.map((r) =>
    Math.min(...r.shape.flatMap((poly) => poly.trim().split(/\s+/).map((pt) => P(...(pt.split(',').map(Number) as [number, number]))[1]))),
  );
}

/** Point-in-region test on the turned board, remembering answers since layouts ask about the same points often. */
function regionTester(m: MapDef, P: (x: number, y: number) => [number, number]) {
  const polys = m.regions.map((r) => r.shape.map((poly) => poly.trim().split(/\s+/).map((pt) => P(...(pt.split(',').map(Number) as [number, number])))));
  const bounds = polys.map((ps) => {
    const all = ps.flat();
    return { x0: Math.min(...all.map((p) => p[0])), x1: Math.max(...all.map((p) => p[0])), y0: Math.min(...all.map((p) => p[1])), y1: Math.max(...all.map((p) => p[1])) };
  });
  const memo = new Map<number, boolean>();
  const inside = (i: number, x: number, y: number) => {
    const bb = bounds[i];
    if (x < bb.x0 || x > bb.x1 || y < bb.y0 || y > bb.y1) return false;
    const key = (i * 65536 + Math.round(x * 2) + 32768) * 65536 + Math.round(y * 2) + 32768;
    let v = memo.get(key);
    if (v === undefined) {
      v = polys[i].some((pts) => {
        let c = false;
        for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
          const [xa, ya] = pts[a], [xb, yb] = pts[b];
          if (ya > y !== yb > y && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) c = !c;
        }
        return c;
      });
      memo.set(key, v);
    }
    return v;
  };
  // Some maps' shapes overlap a little where they meet, so a point inside two regions counts as neither's.
  return (i: number, x: number, y: number) => inside(i, x, y) && !polys.some((_, j) => j !== i && inside(j, x, y));
}

/**
 * The turned board is drawn to fit the screen, so its scale depends on the phone. Pieces, markers and names are
 * sized from the scale of the last layout (screen pixels per board unit) so they keep a readable, tappable size.
 * Compact upright maps (nearly square, width-bound on phones) gently scale pieces down so neighbors don't crowd.
 */
let rotScale = 0.45;

let rotCompact = 1;
export const rotSizes = () => {
  const R = (11 * rotCompact) / rotScale;
  const LF = (10.5 * (0.28 + 0.72 * rotCompact)) / rotScale;
  return { R, GAP: R * 2.15, K: R / 15, LF };
};

/**
 * The turned board's viewBox: the regions' bounds after turning, widened to fit a full column of three pieces on
 * any region, plus side margins and headroom at top and bottom for edge regions' names.
 */
export function rotatedBox(m: MapDef, P: (x: number, y: number) => [number, number], R: number): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = ([x, y]: [number, number]) => {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  };
  for (const r of m.regions) {
    for (const poly of r.shape)
      for (const pt of poly.trim().split(/\s+/)) {
        const [a, b] = pt.split(',').map(Number);
        add(P(a, b));
      }
    const [x, y] = P(r.label.x, r.label.y);
    add([x - 2.1 * R, y - 1.9 * R]);
    add([x + 2.1 * R, y + 1.9 * R]);
  }
  const M = 18;
  const PAD_TOP = rotSizes().LF * 1.8;
  const PAD_BOT = Math.max(PAD_TOP, 36 / rotScale);
  return [Math.round(x0 - M), Math.round(y0 - PAD_TOP), Math.round(x1 - x0 + 2 * M), Math.round(y1 - y0 + PAD_TOP + PAD_BOT)];
}

const portraitAspectCache = new Map<string, number>();

/** Portrait landmass width/height ratio after portraitTurn; maps at 0.50 or wider use the full-width stacked portrait layout (isStackedPortrait). */
function portraitAspect(m: MapDef): number {
  const cached = portraitAspectCache.get(m.id);
  if (cached !== undefined) return cached;
  const [vx, vy, vw, vh] = m.viewBox.split(/[\s,]+/).map(Number);
  const turn = m.portraitTurn ?? 'none';
  const P = (x: number, y: number): [number, number] =>
    turn === 'none' ? [x, y] : turn === 'ccw' ? [y - vy, vx + vw - x] : [vy + vh - y, x - vx];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of m.regions) {
    for (const poly of r.shape) {
      for (const pt of poly.trim().split(/\s+/)) {
        const [a, b] = pt.split(',').map(Number);
        const [x, y] = P(a, b);
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const ratio = (x1 - x0) / Math.max(1, y1 - y0);
  portraitAspectCache.set(m.id, ratio);
  return ratio;
}

export const isStackedPortrait = (m: MapDef) => PORTRAIT.matches && portraitAspect(m) >= 0.5;

/**
 * Phones held upright: square/medium maps (p-stack) take full width above the players strip;
 * tall ribbon maps sit beside a compact right column sized to fit readable order names.
 */
export function fitBoard(root: HTMLElement): boolean {
  const game = root.querySelector<HTMLElement>('.game');
  const board = root.querySelector<HTMLElement>('.board');
  const svg = root.querySelector<SVGSVGElement>('svg.map.rot');
  if (!game || !board || !svg) {
    game?.style.removeProperty('--bw');
    lastBoardWidth = 0;
    return false;
  }
  const [, , w, h] = (svg.dataset.box ?? '').split(' ').map(Number);
  const schem = svg.classList.contains('schem');
  const stacked = game.classList.contains('p-stack');
  if (stacked) {
    game.style.removeProperty('--bw');
    lastBoardWidth = 0;
  } else {
    const boardH = board.clientHeight - (parseFloat(getComputedStyle(board).paddingTop) || 0);
    if (game.clientWidth > 0 && boardH > 0) {
      const minSide = game.clientWidth >= 385 ? 142 : 134;
      const maxBw = Math.max(118, Math.min(game.clientWidth * (schem ? 0.58 : 0.63), game.clientWidth - minSide - 24));
      const bw = Math.round(Math.min(boardH * (w / h), maxBw));
      game.style.setProperty('--bw', `${bw}px`);
      lastBoardWidth = bw;
    }
  }
  if (schem) return false;
  const scale = Math.min(svg.clientWidth / w, svg.clientHeight / h);
  if (!scale) return false;
  const compact = Math.min(1, Math.max(0.62, (h * scale) / (stacked ? 320 : 390)));
  if (Math.abs(scale - rotScale) / rotScale < 0.04 && Math.abs(compact - rotCompact) < 0.04) return false;
  rotScale = scale;
  rotCompact = compact;
  return true;
}

export let lastBoardWidth = 0;

/** Computes the SVG anchor points aligned with the docked HTML `.board-supply` pill at the bottom of `.board`. */
export function portraitSupplyPoints(ui: UI, box: [number, number, number, number]): [number, number][] {
  const stacked = !!ui.state && isStackedPortrait(ui.state.map);
  let sx = box[0] + box[2] * (stacked ? 0.78 : 0.5);
  let sy = box[1] + box[3] - 10;
  const boardEl = ui.root.querySelector<HTMLElement>('.board');
  if (boardEl && boardEl.clientWidth > 0 && boardEl.clientHeight > 0) {
    const scale = Math.min(boardEl.clientWidth / box[2], boardEl.clientHeight / box[3]);
    if (scale > 0) {
      sy = box[1] + box[3] / 2 + (boardEl.clientHeight / 2 - 16) / scale;
      if (stacked) sx = box[0] + box[2] / 2 + (boardEl.clientWidth / 2 - 58) / scale;
    }
  }
  return [0, 1, 2].map((f): [number, number] => [sx + (f - 1) * 24, sy]);
}

/**
 * Places each region's name on the turned board. A name should read as belonging to its own pieces: it goes where it
 * is closer to them than to any other region's pieces, inside its own region where it can, and never over another
 * name or (if avoidable) another region's pieces. The most boxed-in regions pick their spot first.
 */
export function placeRotatedLabels(m: MapDef, pieces: ReturnType<typeof layoutPieces>, box: number[], P: (x: number, y: number) => [number, number]) {
  type Box = PieceBox;
  const hit = boxesHit;
  const pieceBox = pieces.map((p) => p.box);
  const baseLF = rotSizes().LF;
  const homes = new Set(m.factions.map((f) => f.home));
  const botLimit = box[1] + box[3] - 32 / rotScale;
  const inside = (b: Box) => b.x0 >= box[0] && b.x1 <= box[0] + box[2] && b.y0 >= box[1] && b.y1 <= botLimit;
  const inRegion = regionTester(m, P);
  // Distances are measured to the round pieces themselves, so a name can tuck in beside a cluster's corner.
  const R = rotSizes().R;
  const chips = pieces.map((q) => q.offs.map((o): [number, number] => [q.c[0] + o[0], q.c[1] + o[1]]));
  const chipGap = (b: Box, j: number) =>
    Math.min(...chips[j].map(([x, y]) => Math.hypot(Math.max(0, b.x0 - x, x - b.x1), Math.max(0, b.y0 - y, y - b.y1)) - R));

  const trySize = (size: number, allowPieceOverlap: boolean) => {
    type Cand = { x: number; y: number; b: Box; cost: number; clear?: boolean };
    const candidates = (i: number, placed: Box[]): Cand[] => {
      const r = m.regions[i];
      const pb = pieceBox[i];
      const cx = (pb.x0 + pb.x1) / 2;
      const chars = r.name.length + (homes.has(r.id) ? 1.5 : 0);
      const w = chars * size * 0.56 + size * 0.65;
      const label = (x: number, y: number): Box => ({ x0: x - w / 2, x1: x + w / 2, y0: y - size * 1.05, y1: y + size * 0.35 });
      const clampX = (x: number) => Math.min(Math.max(x, box[0] + w / 2 + 4), box[0] + box[2] - w / 2 - 4);
      const spots: [number, number, number][] = []; // x, y, preference cost
      const xs = [0, -0.12, 0.12, -0.25, 0.25, -0.37, 0.37, -0.5, 0.5].map((k) => clampX(cx + k * w));
      const rows = [[pb.y0 - size * 0.42, 0], [pb.y0 - size * 0.75, 0.1], [pb.y0 - size * 1.1, 0.2], [pb.y1 + size * 1.15, 0.3], [pb.y1 + size * 1.5, 0.4], [pb.y1 + size * 1.85, 0.5]] as const;
      for (const [y, pref] of rows) for (const x of xs) spots.push([x, y, pref + Math.abs(x - cx) / w]);
      const midY = (pb.y0 + pb.y1) / 2 + size * 0.35;
      for (const y of [midY, pb.y0 + size * 0.75, pb.y1 - size * 0.05]) spots.push([pb.x1 + 3 + w / 2, y, 0.6], [pb.x0 - 3 - w / 2, y, 0.6]);
      const out: Cand[] = [];
      for (const [x, y, pref] of spots) {
        const b = label(x, y);
        if (!inside(b) || placed.some((p) => hit(p, b))) continue;
        if (!allowPieceOverlap && chips.some((_, j) => chipGap(b, j) < (j === i ? 0 : 1))) continue;
        const dOwn = chipGap(b, i);
        const dOther = Math.min(...chips.map((_, j) => (j === i ? Infinity : chipGap(b, j))));
        // How much of the name lies over a neighboring region (water matters less), sampled at its middle and
        // toward each end.
        const my = (b.y0 + b.y1) / 2;
        const owner = (px: number) => m.regions.findIndex((_, j) => inRegion(j, px, my));
        const owners = [0.5, 0.2, 0.8, 0.05, 0.95].map((f) => owner(b.x0 + f * (b.x1 - b.x0)));
        const outside = owners.reduce((n, o) => n + (o === i ? 0 : o < 0 ? 0.3 : 1), 0) / 5;
        // Closer to a neighbor's pieces than its own reads as the neighbor's name, so that costs most of all.
        const cost = dOwn + 4 * Math.max(0, dOwn - dOther + size * 0.6) + (dOther < dOwn + size * 0.2 ? size * 6 : 0) + outside * size * 3 + pref * size;
        // Clear: right beside its own pieces, nearer them than any neighbor's, and not centered over a neighbor.
        out.push({ x, y, b, cost, clear: dOwn <= size * 0.6 && dOther >= dOwn + size * 0.2 && (owners[0] === i || owners[0] < 0) });
      }
      return out;
    };
    const placed: Box[] = [];
    let unclear = 0;
    const out: { x: number; y: number; size: number }[] & { unclear?: number } = new Array(m.regions.length);
    const todo = new Set(m.regions.map((_, i) => i));
    while (todo.size) {
      let pick = -1, picks: Cand[] = [];
      for (const i of todo) {
        const c = candidates(i, placed);
        // Fewest clear spots first (spots nearer its own pieces than any neighbor's), so a crowded region isn't
        // left with only a spot beside someone else's pieces.
        const clear = (cs: Cand[]) => cs.filter((x) => x.clear).length * 100 + cs.length;
        if (pick < 0 || clear(c) < clear(picks)) [pick, picks] = [i, c];
      }
      todo.delete(pick);
      if (!picks.some((c) => c.clear)) unclear++;
      let best = picks.sort((a, b) => a.cost - b.cost)[0];
      if (!best) {
        if (!allowPieceOverlap) return null;
        const pb = pieceBox[pick];
        const x = Math.min(Math.max((pb.x0 + pb.x1) / 2, box[0] + 4), box[0] + box[2] - 4);
        const y = Math.min(Math.max(pb.y0 - size * 0.42, box[1] + size * 1.1), botLimit - size * 0.4);
        best = { x, y, b: { x0: x, x1: x, y0: y, y1: y }, cost: 0 };
      }
      placed.push(best.b);
      out[pick] = { x: best.x, y: best.y, size };
    }
    out.unclear = unclear;
    return out;
  };

  // A smaller name that clearly belongs to its region beats a full-size one beside a neighbor's pieces: use the
  // largest size that leaves the fewest names without a clear spot.
  let pick: ReturnType<typeof trySize> = null;
  for (const size of [baseLF, baseLF * 0.9, baseLF * 0.82, baseLF * 0.75]) {
    const res = trySize(size, false);
    if (res && (!pick || res.unclear! < pick.unclear!)) pick = res;
    if (pick?.unclear === 0) break;
  }
  if (pick) return pick;
  return trySize(baseLF * 0.78, true)!;
}
