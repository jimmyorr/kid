// The Advanced variant: 12 extra cards. Each player sets aside their 3 Rally cards and is
// dealt 3 of these at random; the rest stay out of the game, unseen.
//
// Most of them ("ops cards") resolve as a short list of follower ops (add from supply, remove
// to supply, move between regions), so the engine, log, animation and UI handle them
// generically. Mimic copies another player's top discard. Wildcard is never played: it counts
// as one follower of the holder's best faction when the game is scored.

import { isOpen, rallyTargets, total } from './game';
import type { Card, Counts, GameState, Op, OpsCardKind, OpsMove } from './types';

const RED = 0;
const BLUE = 1;
const YELLOW = 2;

export const ADVANCED_DECK: readonly Card[] = [
  { kind: 'mimic' },
  { kind: 'exodus' },
  { kind: 'wildcard' },
  { kind: 'underdog' },
  { kind: 'raid', faction: RED },
  { kind: 'recruit', faction: RED },
  { kind: 'backlash', faction: RED },
  { kind: 'exchange', faction: RED },
  { kind: 'purge', faction: BLUE },
  { kind: 'turncoat', faction: BLUE },
  { kind: 'sweep', faction: YELLOW },
  { kind: 'bribe', faction: YELLOW },
];

export const ADVANCED_HAND_SIZE = 3;

const OPS_KINDS = new Set<string>(['exodus', 'underdog', 'raid', 'recruit', 'backlash', 'exchange', 'purge', 'turncoat', 'sweep', 'bribe']);
const ADVANCED_KINDS = new Set<string>([...OPS_KINDS, 'mimic', 'wildcard']);

export const isOpsKind = (k: string): k is OpsCardKind => OPS_KINDS.has(k);
export const isAdvancedKind = (k: string) => ADVANCED_KINDS.has(k);
/** Wildcard can never be played as a turn. */
export const isPlayable = (c: Card) => c.kind !== 'wildcard';
/** Swap cards pick both sides by tapping followers (no destination region step). */
export const isSwapKind = (k: string) => k === 'exchange' || k === 'turncoat' || k === 'bribe';

const range = (n: number) => [...Array(n).keys()];
const openRegions = (s: GameState) => range(s.regions.length).filter((r) => isOpen(s, r));

/** Unordered multisets of `size` factions drawn from `allowed`, within the counts in `avail`. */
function combos(avail: readonly number[], allowed: number[], size: number): number[][] {
  const out: number[][] = [];
  const rec = (start: number, acc: number[]) => {
    if (acc.length === size) return void out.push(acc.slice());
    for (let i = start; i < allowed.length; i++) {
      const f = allowed[i];
      if (acc.filter((x) => x === f).length < avail[f]) {
        acc.push(f);
        rec(i, acc);
        acc.pop();
      }
    }
  };
  rec(0, []);
  return out;
}

/** Ways to add up to `n` followers of `allowed` factions from `supply`: as many as possible. */
function addCombos(supply: readonly number[], allowed: number[], n: number): number[][] {
  for (let k = n; k > 0; k--) {
    const c = combos(supply, allowed, k);
    if (c.length) return c;
  }
  return [[]];
}

/** Ways to take `n` followers of `allowed` factions out of a region (exactly n). */
const takeCombos = (followers: Counts, allowed: number[], n: number) => combos(followers, allowed, n);

const others = (f: number) => [0, 1, 2].filter((x) => x !== f);
const adds = (r: number, fs: number[]): Op[] => fs.map((f) => ({ t: 'add', r, f }));
const moves = (r: number, to: number, fs: number[]): Op[] => fs.map((f) => ({ t: 'mv', r, to, f }));

/** All moves for an ops card (with `card` as its hand index). One no-effect move if nothing is possible. */
export function opsMoves(s: GameState, card: number, c: Card): OpsMove[] {
  const kind = c.kind as OpsCardKind;
  const F = c.faction ?? 0;
  const lists = opsLists(s, kind, F);
  const seen = new Set<string>();
  const out: OpsMove[] = [];
  for (const ops of lists) {
    if (!ops.length) continue;
    const key = ops.map((o) => `${o.t}${o.r}.${o.f}${o.t === 'mv' ? `>${o.to}` : ''}`).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, card, ops });
  }
  if (!out.length) out.push({ kind, card, ops: [] });
  return out;
}

function opsLists(s: GameState, kind: OpsCardKind, F: number): Op[][] {
  const open = openRegions(s);
  const fol = (r: number) => s.regions[r].followers;
  const out: Op[][] = [];
  switch (kind) {
    // Move 2 followers from one region into one bordering region (1 if no region can give 2).
    case 'exodus': {
      const canTwo = open.some((r) => total(fol(r)) >= 2 && s.adj[r].some((n) => isOpen(s, n)));
      const n = canTwo ? 2 : 1;
      for (const r of open)
        for (const to of s.adj[r]) {
          if (!isOpen(s, to)) continue;
          for (const fs of takeCombos(fol(r), [0, 1, 2], n)) out.push(moves(r, to, fs));
        }
      break;
    }
    // Add 2 of the faction with the most followers left in supply (any tied faction).
    case 'underdog': {
      const top = Math.max(...s.supply);
      if (top <= 0) break;
      for (const f of [0, 1, 2]) {
        if (s.supply[f] !== top) continue;
        const n = Math.min(2, top);
        for (const r of open) out.push(adds(r, Array(n).fill(f)));
      }
      break;
    }
    // Add 2 of the card's faction to any region, then remove 1 follower there.
    case 'raid': {
      const n = Math.min(2, s.supply[F]);
      for (const r of open) {
        const after = [...fol(r)] as Counts;
        after[F] += n;
        const placed = adds(r, Array(n).fill(F));
        const removable = [0, 1, 2].filter((f) => after[f] > 0);
        if (!removable.length) out.push(placed);
        for (const f of removable) out.push([...placed, { t: 'del', r, f }]);
      }
      break;
    }
    // Next to the faction's land: remove 1 of it, then add any 2 there.
    case 'recruit':
    case 'purge': {
      const eligible = rallyTargets(s, F);
      const withF = eligible.filter((r) => fol(r)[F] > 0);
      if (withF.length) {
        const supply = [...s.supply];
        supply[F]++;
        for (const r of withF) for (const fs of addCombos(supply, [0, 1, 2], 2)) out.push([{ t: 'del', r, f: F }, ...adds(r, fs)]);
      } else {
        for (const r of eligible) for (const fs of addCombos(s.supply, [0, 1, 2], 2)) out.push(adds(r, fs));
      }
      break;
    }
    // Next to the faction's land: add 2 followers of the other factions.
    case 'backlash': {
      for (const r of rallyTargets(s, F)) for (const fs of addCombos(s.supply, others(F), 2)) out.push(adds(r, fs));
      break;
    }
    // Swap 2 of the faction in a region with 2 others in a bordering region (fall back to 1-for-2, 2-for-1, then 1-for-1).
    case 'exchange': {
      const levels: [number, number][][] = [[[2, 2]], [[1, 2], [2, 1]], [[1, 1]]];
      for (const level of levels) {
        for (const a of open)
          for (const b of s.adj[a]) {
            if (!isOpen(s, b)) continue;
            for (const [na, nb] of level) {
              if (fol(a)[F] < na) continue;
              for (const bs of takeCombos(fol(b), others(F), nb)) out.push([...moves(a, b, Array(na).fill(F)), ...moves(b, a, bs)]);
            }
          }
        if (out.length) break;
      }
      break;
    }
    // Swap 1 of the faction with 1 of another faction in any other region.
    case 'turncoat': {
      for (const a of open) {
        if (!fol(a)[F]) continue;
        for (const b of open) {
          if (b === a) continue;
          for (const g of others(F)) if (fol(b)[g]) out.push([...moves(a, b, [F]), ...moves(b, a, [g])]);
        }
      }
      break;
    }
    // Swap 1 of the faction with 2 of the other factions in any other region (1-for-1 if no region has 2).
    case 'bribe': {
      for (const nb of [2, 1]) {
        for (const a of open) {
          if (!fol(a)[F]) continue;
          for (const b of open) {
            if (b === a) continue;
            for (const bs of takeCombos(fol(b), others(F), nb)) out.push([...moves(a, b, [F]), ...moves(b, a, bs)]);
          }
        }
        if (out.length) break;
      }
      break;
    }
    // Next to the faction's land: remove 1 of it, remove 1 more follower, then add any 1.
    case 'sweep': {
      const eligible = rallyTargets(s, F);
      const withF = eligible.filter((r) => fol(r)[F] > 0);
      const withAny = eligible.filter((r) => total(fol(r)) > 0);
      const finish = (r: number, removed: Op[]) => {
        const after = [...fol(r)];
        const supply = [...s.supply];
        for (const o of removed) after[o.f]--, supply[o.f]++;
        const second = [0, 1, 2].filter((f) => after[f] > 0);
        const rest: Op[][] = removed.length === 1 && second.length ? second.map((f) => [{ t: 'del', r, f }]) : [[]];
        for (const extra of rest) {
          const sup = [...supply];
          for (const o of extra) sup[o.f]++;
          const addable = [0, 1, 2].filter((f) => sup[f] > 0);
          if (!addable.length) out.push([...removed, ...extra]);
          for (const f of addable) out.push([...removed, ...extra, { t: 'add', r, f }]);
        }
      };
      if (withF.length) for (const r of withF) finish(r, [{ t: 'del', r, f: F }]);
      else if (withAny.length)
        for (const r of withAny)
          for (const f of [0, 1, 2]) {
            if (!fol(r)[f]) continue;
            const supply = [...s.supply];
            supply[f]++;
            const addable = [0, 1, 2].filter((g) => supply[g] > 0);
            for (const g of addable) out.push([{ t: 'del', r, f }, { t: 'add', r, f: g }]);
          }
      else for (const r of eligible) for (const f of [0, 1, 2]) if (s.supply[f] > 0) out.push([{ t: 'add', r, f }]);
      break;
    }
  }
  return out;
}

/** Applies ops in order (the generator guarantees each is valid). */
export function applyOps(s: GameState, ops: Op[]) {
  for (const o of ops) {
    if (o.t === 'add') s.supply[o.f]--, s.regions[o.r].followers[o.f]++;
    else if (o.t === 'del') s.regions[o.r].followers[o.f]--, s.supply[o.f]++;
    else s.regions[o.r].followers[o.f]--, s.regions[o.to].followers[o.f]++;
  }
}

/** Who holds the Wildcard, or -1. */
export function wildcardHolder(s: GameState): number {
  return s.players.findIndex((p) => p.hand.some((c) => c.kind === 'wildcard'));
}

/**
 * A player's court for scoring, with the Wildcard (if they hold it) counted as one follower of
 * the faction that helps them most: the strongest faction at a crowning, or the faction they
 * have fewest of at an invasion.
 */
export function scoringCourt(s: GameState, player: number, kind: 'invasion' | 'crowning', top: number): Counts {
  const court = [...s.players[player].court] as Counts;
  if (wildcardHolder(s) !== player) return court;
  if (kind === 'crowning') court[top]++;
  else court[court.indexOf(Math.min(...court))]++;
  return court;
}

/** The faction the Wildcard is revealed as (see `scoringCourt`). */
export function wildcardFaction(s: GameState, kind: 'invasion' | 'crowning', top: number): number {
  const h = wildcardHolder(s);
  if (h < 0) return -1;
  if (kind === 'crowning') return top;
  const court = s.players[h].court;
  return court.indexOf(Math.min(...court));
}
