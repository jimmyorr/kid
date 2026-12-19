import { UNREST_LIMIT } from '../engine/game';
import type { GameState } from '../engine/types';

export interface Projection {
  /** Weighted regions each faction is projected to hold (decided + discounted/margin-adjusted open regions). */
  regions: number[];
  /** Index of each faction's latest decided or projected showdown win, or -1. */
  lastWin: number[];
  unrest: number;
  invasion: boolean;
}

/**
 * Plays out the remaining showdowns with followers as they stand now.
 * Undecided future regions are discounted slightly by distance and 1-piece fragility,
 * and win recency is tracked to reflect the crowning strongest-faction tiebreaker.
 */
export function project(s: GameState): Projection {
  const regions = [0, 0, 0];
  const lastWin = [-1, -1, -1];
  let idx = 0;
  for (const sd of s.showdowns) {
    if (sd.winner !== null) {
      regions[sd.winner]++;
      lastWin[sd.winner] = idx;
    }
    idx++;
  }
  let unrest = s.unrest;
  const totalSlots = s.order.length;
  let openAhead = 0;
  for (const slot of s.order) {
    if (slot.resolved) continue;
    const f = s.regions[slot.region].followers;
    const max = Math.max(f[0], f[1], f[2]);
    let leaders = 0;
    let leadF = 0;
    let second = 0;
    for (let k = 0; k < 3; k++) {
      if (f[k] === max) {
        leaders++;
        leadF = k;
      } else if (f[k] > second) {
        second = f[k];
      }
    }
    const distMult = 1 - 0.3 * (openAhead / totalSlots);
    openAhead++;
    if (max > 0 && leaders === 1) {
      // A 1-follower lead in an open region is fragile to a single summon or swap.
      const stability = max - second === 1 ? 0.868 : 1;
      regions[leadF] += stability * distMult;
      lastWin[leadF] = idx;
    } else if (++unrest >= UNREST_LIMIT) {
      return { regions, lastWin, unrest, invasion: true };
    }
    idx++;
  }
  return { regions, lastWin, unrest, invasion: false };
}

function softmax(xs: number[], temp: number): number[] {
  const m = Math.max(...xs);
  const e = xs.map((x) => Math.exp((x - m) / temp));
  const z = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / z);
}

/**
 * Estimated value of a player's remaining hand in court-follower units.
 * High early (prevents Turn-1 card-dumping arms races), concave so the last few cards
 * are extra precious, and decays sharply near the end (or imminent invasion) so bots
 * spend their saved cards decisively instead of dying with cards in hand.
 */
function handWorth(s: GameState, playerIdx: number, progress: number): number {
  const hand = s.players[playerIdx].hand.filter((c) => c.kind !== 'wildcard');
  const h = hand.length;
  if (h === 0) return -0.35 * (1 - progress);
  const remainingSlots = s.order.length - s.showdowns.length;
  const effH = Math.min(h, remainingSlots + 2.5);
  const decay = 1 - 0.82 * Math.pow(progress, 1.5);
  let base = 1.45 * Math.pow(effH, 0.9) * decay;
  let quality = 0;
  for (const c of hand) {
    if (c.kind === 'scheme') quality += 0.14;
    else if (c.kind === 'bargain') quality += 0.1 * (1 - 0.5 * progress);
    else if (c.kind === 'gather') quality += s.supply[0] + s.supply[1] + s.supply[2] >= 3 ? 0.08 : -0.05;
    else if (c.kind === 'shift') quality += 0.04;
    else if (c.kind === 'mimic') quality += 0.06;
    else if (c.kind === 'exchange' || c.kind === 'bribe' || c.kind === 'exodus') quality += 0.1;
    else if (c.kind !== 'rally') quality += 0.06;
    else if (c.kind === 'rally') {
      const sup = s.supply[c.faction!];
      quality += sup >= 2 ? 0.04 : sup === 1 ? 0 : -0.08;
    }
  }
  return base + quality * (1 - 0.6 * progress);
}

/**
 * Estimated chance of winning for every player, combining board projection,
 * courts, unrest/invasion risk, and remaining hand value for all players.
 * Used by greedy bots, PUCT search, and the post-game win-probability graph.
 */
export function utilities(s: GameState): number[] {
  if (s.end) return s.players.map((_, i) => (s.end!.winners.includes(i) ? 1 / s.end!.winners.length : 0));
  const proj = project(s);
  const totalSlots = s.order.length;
  const done = s.showdowns.length / totalSlots;
  const progress = Math.max(done, (s.unrest / UNREST_LIMIT) * 0.9);

  // Small recency bonus breaks projected ties in favor of the latest winning faction.
  const effRegions = [
    proj.regions[0] + (proj.lastWin[0] >= 0 ? 0.15 * ((proj.lastWin[0] + 1) / totalSlots) : 0),
    proj.regions[1] + (proj.lastWin[1] >= 0 ? 0.15 * ((proj.lastWin[1] + 1) / totalSlots) : 0),
    proj.regions[2] + (proj.lastWin[2] >= 0 ? 0.15 * ((proj.lastWin[2] + 1) / totalSlots) : 0),
  ];
  const strength = softmax(effRegions, Math.max(0.22, 1.2 - 0.95 * done));
  const ranked = [0, 1, 2].sort((a, b) => effRegions[b] - effRegions[a]);
  const w = proj.invasion ? 0.72 + 0.28 * done : Math.min(0.62, 0.2 * proj.unrest);

  const score = s.players.map((p, i) => {
    // The Wildcard counts as one follower of whichever faction helps most at the end.
    const wild = p.hand.some((c) => c.kind === 'wildcard');
    const crown =
      strength[0] * p.court[0] +
      strength[1] * p.court[1] +
      strength[2] * p.court[2] +
      0.08 * p.court[ranked[1]] +
      (wild ? Math.max(strength[0], strength[1], strength[2]) : 0);
    let c0 = p.court[0],
      c1 = p.court[1],
      c2 = p.court[2];
    if (wild) {
      if (c0 <= c1 && c0 <= c2) c0++;
      else if (c1 <= c2) c1++;
      else c2++;
    }
    const minC = Math.min(c0, c1, c2);
    const maxC = Math.max(c0, c1, c2);
    const midC = c0 + c1 + c2 - minC - maxC;
    const sets = minC + 0.25 * (midC > minC ? 1 : 0) + 0.12 * (c0 + c1 + c2);
    const boardScore = (1 - w) * crown + w * sets;
    return boardScore + handWorth(s, i, progress) * (1 - 0.35 * w);
  });
  return softmax(score, 0.85);
}

/** Single-number value for one player: their win chance minus the best rival's. */
export function valueFor(s: GameState, player: number): number {
  const u = utilities(s);
  let best = 0;
  for (let i = 0; i < u.length; i++) if (i !== player && u[i] > best) best = u[i];
  return u[player] - best;
}
