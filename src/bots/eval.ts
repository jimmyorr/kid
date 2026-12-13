import { UNREST_LIMIT } from '../engine/game';
import type { GameState } from '../engine/types';

export interface Projection {
  /** Regions each faction would hold if every remaining showdown were held right now. */
  regions: number[];
  unrest: number;
  invasion: boolean;
}

/** Plays out the remaining showdowns with followers as they stand now. */
export function project(s: GameState): Projection {
  const regions = [0, 0, 0];
  for (const sd of s.showdowns) if (sd.winner !== null) regions[sd.winner]++;
  let unrest = s.unrest;
  for (const slot of s.order) {
    if (slot.resolved) continue;
    const f = s.regions[slot.region].followers;
    const max = Math.max(f[0], f[1], f[2]);
    const leaders = (f[0] === max ? 1 : 0) + (f[1] === max ? 1 : 0) + (f[2] === max ? 1 : 0);
    if (max > 0 && leaders === 1) regions[f.indexOf(max)]++;
    else if (++unrest >= UNREST_LIMIT) return { regions, unrest, invasion: true };
  }
  return { regions, unrest, invasion: false };
}

function softmax(xs: number[], temp: number): number[] {
  const m = Math.max(...xs);
  const e = xs.map((x) => Math.exp((x - m) / temp));
  const z = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / z);
}

/**
 * Estimated chance of winning for every player, from a static look at the board.
 * Used for greedy bots and to cut search short.
 */
export function utilities(s: GameState): number[] {
  if (s.end) return s.players.map((_, i) => (s.end!.winners.includes(i) ? 1 / s.end!.winners.length : 0));
  const proj = project(s);
  // How strong each faction is likely to end up (soft, so early game stays uncertain).
  const done = s.showdowns.length / s.order.length;
  const strength = softmax(proj.regions, 1.2 - 0.9 * done);
  const crown = s.players.map((p) => strength[0] * p.court[0] + strength[1] * p.court[1] + strength[2] * p.court[2]);
  const sets = s.players.map((p) => Math.min(p.court[0], p.court[1], p.court[2]) + 0.15 * (p.court[0] + p.court[1] + p.court[2]));
  const w = proj.invasion ? 0.75 + 0.25 * done : Math.min(0.6, 0.18 * proj.unrest);
  const score = s.players.map((_, i) => (1 - w) * crown[i] + w * sets[i]);
  return softmax(score, 0.9);
}

/** Single-number value for one player: their win chance minus the best rival's. */
export function valueFor(s: GameState, player: number): number {
  const u = utilities(s);
  let best = 0;
  u.forEach((x, i) => i !== player && x > best && (best = x));
  return u[player] - best;
}
