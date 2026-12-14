import { cardLabel } from '../engine/game';
import type { CardKind, GameState, Move } from '../engine/types';

export interface MoveArc {
  from: number;
  to: number;
  faction: number;
  count: number;
  /** Slight curve scale multiplier when two arcs travel in the same direction (e.g. Swap 1-for-2 with two colors). */
  curveScale: number;
  /** When true, the token launches from the on-map Supply chip for `faction` instead of `centers[from]`. */
  fromSupply?: boolean;
}

export interface RegionDelta {
  region: number;
  faction: number;
  delta: number;
  /** True when the follower left the board into a player's court. */
  toCourt?: boolean;
}

export interface MoveFx {
  id: number;
  at: number;
  actor: number;
  actorName: string;
  moveKind: Move['kind'];
  cardKind?: CardKind;
  /** Faction index associated with a summon or rally move (for badge color). */
  badgeFaction?: number;
  headline: string;
  detail: string;
  arcs: MoveArc[];
  deltas: RegionDelta[];
  swappedSlots?: [number, number];
  sealedSlot?: number;
  showdownRegions: number[];
  /** True when the move was made by the local human player (animates the board without a callout banner). */
  own?: boolean;
}

let nextFxId = 1;

/**
 * Extracts rich visual animation data (flying swap/supply arcs, +/- region deltas,
 * card badge, and concise headline) from a committed state transition.
 */
export function buildMoveFx(before: GameState, after: GameState, move: Move, at = Date.now()): MoveFx {
  const actor = before.current;
  const actorName = before.players[actor]?.name ?? 'Player';
  const map = before.map;
  const regionName = (r: number) => map.regions[r]?.name ?? '';
  const factionName = (f: number) => map.factions[f]?.name ?? '';

  const arcs: MoveArc[] = [];
  const deltas: RegionDelta[] = [];
  const showdownRegions: number[] = [];

  for (let r = 0; r < before.regions.length; r++) {
    if (before.regions[r].marker !== after.regions[r].marker) {
      showdownRegions.push(r);
    }
  }

  let cardKind: CardKind | undefined;
  let badgeFaction: number | undefined;
  let headline = '';
  let detail = '';
  let swappedSlots: [number, number] | undefined;
  let sealedSlot: number | undefined;

  if (move.kind === 'pass') {
    headline = 'Passed';
    if (showdownRegions.length) {
      const r = showdownRegions[0];
      const marker = after.regions[r].marker;
      detail = marker === 'unrest' ? `${regionName(r)}: Unrest` : marker !== null ? `${regionName(r)}: ${factionName(marker)}` : '';
    }
  } else if (move.kind === 'summon') {
    if (move.pick) {
      const { region, faction } = move.pick;
      badgeFaction = faction;
      headline = `Summon ${factionName(faction)}`;
      detail = `from ${regionName(region)}`;
      deltas.push({ region, faction, delta: -1, toCourt: true });
    } else {
      headline = 'No summon';
    }
  } else {
    const card = before.players[actor]?.hand[move.card];
    cardKind = card?.kind;
    headline = card ? cardLabel(before, card) : move.kind;

    if (move.kind === 'rally' && move.region !== null && card && card.kind === 'rally' && card.faction !== undefined) {
      const f = card.faction;
      badgeFaction = f;
      const added = after.regions[move.region].followers[f] - before.regions[move.region].followers[f];
      detail = regionName(move.region);
      if (added > 0) {
        arcs.push({ from: -1, fromSupply: true, to: move.region, faction: f, count: added, curveScale: 0.85 });
        deltas.push({ region: move.region, faction: f, delta: added });
      }
    } else if (move.kind === 'gather') {
      const placedNames: string[] = [];
      const regionHits = new Map<number, number>();
      for (let f = 0; f < 3; f++) {
        const r = move.regions[f];
        if (r === null || r === undefined) continue;
        const added = after.regions[r].followers[f] - before.regions[r].followers[f];
        if (added > 0) {
          const hit = regionHits.get(r) ?? 0;
          regionHits.set(r, hit + 1);
          const curveScale = hit === 0 ? 0.75 : hit === 1 ? -0.75 : 1.35;
          arcs.push({ from: -1, fromSupply: true, to: r, faction: f, count: added, curveScale });
          deltas.push({ region: r, faction: f, delta: added });
          if (!placedNames.includes(regionName(r))) placedNames.push(regionName(r));
        }
      }
      detail = placedNames.length <= 2 ? placedNames.join(', ') : `${placedNames.length} regions`;
    } else if (move.kind === 'bargain') {
      if (move.slots) {
        swappedSlots = move.slots;
        const rA = before.order[move.slots[0]]?.region;
        const rB = before.order[move.slots[1]]?.region;
        detail = rA !== undefined && rB !== undefined ? `#${move.slots[0] + 1} ↔ #${move.slots[1] + 1}` : '';
      }
      if (move.seal !== null) {
        sealedSlot = move.seal;
        detail = detail ? `${detail} · seal #${move.seal + 1}` : `seal #${move.seal + 1}`;
      }
    } else if (move.kind === 'shift' && move.a && move.b) {
      const { a, b } = move;
      detail = `${regionName(a.region)} ↔ ${regionName(b.region)}`;
      arcs.push({ from: a.region, to: b.region, faction: a.faction, count: 1, curveScale: 1 });
      arcs.push({ from: b.region, to: a.region, faction: b.faction, count: 1, curveScale: 1 });
      collectRegionDeltas(before, after, [a.region, b.region], deltas);
    } else if (move.kind === 'scheme' && move.a && move.region !== null && move.b.length > 0) {
      const { a, region, b } = move;
      detail = `${regionName(a.region)} ↔ ${regionName(region)}`;
      arcs.push({ from: a.region, to: region, faction: a.faction, count: 1, curveScale: 1 });
      // Group the 2 outgoing followers from `region` by faction so 2 of the same color fly as one "2" chip,
      // while 2 different colors fly along gently separated parallel curves.
      const byFaction = new Map<number, number>();
      for (const f of b) byFaction.set(f, (byFaction.get(f) ?? 0) + 1);
      const entries = [...byFaction.entries()];
      entries.forEach(([f, count], idx) => {
        const curveScale = entries.length > 1 ? (idx === 0 ? 0.72 : 1.38) : 1;
        arcs.push({ from: region, to: a.region, faction: f, count, curveScale });
      });
      collectRegionDeltas(before, after, [a.region, region], deltas);
    }
  }

  return {
    id: nextFxId++,
    at,
    actor,
    actorName,
    moveKind: move.kind,
    cardKind,
    badgeFaction,
    headline,
    detail,
    arcs,
    deltas,
    swappedSlots,
    sealedSlot,
    showdownRegions,
  };
}

function collectRegionDeltas(before: GameState, after: GameState, regions: number[], out: RegionDelta[]) {
  const seen = new Set<number>();
  for (const r of regions) {
    if (seen.has(r)) continue;
    seen.add(r);
    for (let f = 0; f < 3; f++) {
      const d = after.regions[r].followers[f] - before.regions[r].followers[f];
      if (d !== 0) out.push({ region: r, faction: f, delta: d });
    }
  }
}

/** Returns the quadratic Bézier control point bowing perpendicularly to the left of travel. */
function arcControlPoint(x1: number, y1: number, x2: number, y2: number, curveScale = 1): [number, number] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const bow = Math.min(54, Math.max(18, len * 0.24)) * curveScale;
  return [(x1 + x2) / 2 - (dy / len) * bow, (y1 + y2) / 2 + (dx / len) * bow];
}

/** Builds a smooth quadratic Bézier SVG path between two points, bowing perpendicularly to the left of travel. */
export function arcPath(x1: number, y1: number, x2: number, y2: number, curveScale = 1): string {
  const [cx, cy] = arcControlPoint(x1, y1, x2, y2, curveScale);
  return `M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

/** Evaluates a quadratic Bézier curve at parameter t in [0, 1]. */
function quadAt(p0: number, pc: number, p1: number, t: number): number {
  const u = 1 - t;
  return u * u * p0 + 2 * u * t * pc + t * t * p1;
}

/** Renders flying curved swap/supply arcs + floating +/- delta pills directly inside the map SVG coordinate space. */
export function renderMoveFxSvg(
  fx: MoveFx,
  state: GameState,
  centers: [number, number][],
  R: number,
  K: number,
  ageMs: number,
  supplyPts?: [number, number][],
): string {
  const m = state.map;
  const parts: string[] = [];
  const flightMs = 720;
  const settled = ageMs >= flightMs;
  const delayCss = `--fd:-${Math.max(0, Math.round(ageMs))}ms;`;
  const fd = ` style="${delayCss}"`;

  // Unique arrowhead markers per faction color.
  if (fx.arcs.length > 0) {
    const defs = m.factions
      .map(
        (f, i) =>
          `<marker id="fx-arr-${fx.id}-${i}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M1,1.5 L8.5,5 L1,8.5 z" fill="${f.color}" stroke="#1a1a1a" stroke-width="0.9" stroke-linejoin="round"/></marker>`,
      )
      .join('');
    parts.push(`<defs>${defs}</defs>`);
  }

  for (const arc of fx.arcs) {
    const p1 = arc.fromSupply ? supplyPts?.[arc.faction] : centers[arc.from];
    const p2 = centers[arc.to];
    if (!p1 || !p2) continue;
    const f = m.factions[arc.faction];
    const [cx, cy] = arcControlPoint(p1[0], p1[1], p2[0], p2[1], arc.curveScale);
    const d = `M${p1[0].toFixed(1)},${p1[1].toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    parts.push(
      `<g class="fx-arc-g"${fd}>` +
        `<path d="${d}" class="fx-arc-halo"/>` +
        `<path d="${d}" class="fx-arc" stroke="${f.color}" marker-end="url(#fx-arr-${fx.id}-${arc.faction})"/>` +
        `</g>`,
    );
    if (!settled) {
      const rChip = Math.max(8, R * 0.88);
      const vars = [0, 0.25, 0.5, 0.75, 1]
        .map((t, k) => `--x${k}:${quadAt(p1[0], cx, p2[0], t).toFixed(1)}px;--y${k}:${quadAt(p1[1], cy, p2[1], t).toFixed(1)}px;`)
        .join('');
      parts.push(
        `<g class="fx-flyer" style="${delayCss}${vars}">` +
          `<circle cx="0" cy="0" r="${rChip.toFixed(1)}" fill="${f.color}" stroke="#1a1a1a" stroke-width="1.8"/>` +
          `<text x="0" y="${(3.8 * K).toFixed(1)}" fill="${f.ink}" font-size="${(12.5 * K).toFixed(1)}">${arc.count}</text>` +
          `</g>`,
      );
    }
  }

  // Group deltas by region so multiple factions changing in the same region sit cleanly side-by-side.
  const byRegion = new Map<number, RegionDelta[]>();
  for (const d of fx.deltas) {
    const list = byRegion.get(d.region) ?? [];
    list.push(d);
    byRegion.set(d.region, list);
  }
  for (const [r, list] of byRegion) {
    const pt = centers[r];
    if (!pt) continue;
    const pillW = 30 * K;
    const pillH = 18 * K;
    const gap = 33 * K;
    list.forEach((item, idx) => {
      const f = m.factions[item.faction];
      const ox = (idx - (list.length - 1) / 2) * gap;
      const x = pt[0] + ox;
      const y = pt[1] - (R + 12 * K);
      const sign = item.delta > 0 ? `+${item.delta}` : item.toCourt ? `-${Math.abs(item.delta)}↑` : `${item.delta}`;
      const cls = item.delta > 0 ? 'fx-delta fx-add' : 'fx-delta fx-sub';
      parts.push(
        `<g class="${cls}"${fd}>` +
          `<rect x="${(x - pillW / 2).toFixed(1)}" y="${(y - pillH / 2).toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="${(pillH / 2).toFixed(1)}" fill="${f.color}" stroke="#1a1a1a" stroke-width="1.4"/>` +
          `<text x="${x.toFixed(1)}" y="${(y + 3.8 * K).toFixed(1)}" fill="${f.ink}" font-size="${(11 * K).toFixed(1)}">${sign}</text>` +
          `</g>`,
      );
    });
  }

  return parts.length ? `<g class="fx-layer" aria-hidden="true">${parts.join('')}</g>` : '';
}
