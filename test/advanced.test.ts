import { describe, expect, it } from 'vitest';
import { ADVANCED_DECK, opsMoves, wildcardHolder } from '../src/engine/advanced';
import { applyMove, cloneState, createGame, crowningResult, findLegalMove, invasionResult, isNoEffect, legalMoves, total , hasPlayable } from '../src/engine/game';
import { makeRng } from '../src/engine/rng';
import type { Card, Counts, GameState, Move } from '../src/engine/types';
import { formatEndExplanation, formatLogEvent } from '../src/i18n/format';
import { MAPS } from '../src/maps';
import { longIsland } from '../src/maps/longIsland';

const three = { players: [{ name: 'You', bot: null }, { name: 'B1', bot: null }, { name: 'B2', bot: null }], advanced: true };
const two = { players: [{ name: 'You', bot: null }, { name: 'B1', bot: null }], advanced: true };

const count = (s: GameState) =>
  total(s.supply) + s.regions.reduce((a, r) => a + total(r.followers), 0) + s.players.reduce((a, p) => a + total(p.court), 0);
const idx = (id: string) => longIsland.regions.findIndex((r) => r.id === id);

/** A blank board: every region empty and open, all followers in supply. */
function blank(hand: Card[]): GameState {
  const s = createGame(longIsland, { ...two, seed: 1, startPlayer: 0 });
  for (const r of s.regions) r.followers = [0, 0, 0];
  for (const p of s.players) p.court = [0, 0, 0];
  s.supply = [16, 16, 16];
  s.players[0].hand = hand;
  return s;
}
const put = (s: GameState, id: string, f: Counts) => {
  const r = idx(id);
  for (let k = 0; k < 3; k++) (s.supply[k] -= f[k]), (s.regions[r].followers[k] += f[k]);
};

describe('advanced setup', () => {
  it('deals 3 distinct Advanced cards per player and drops Rally cards', () => {
    const s = createGame(longIsland, { ...three, seed: 7 });
    expect(s.advanced).toBe(true);
    const dealt = s.players.flatMap((p) => p.hand.filter((c) => !['gather', 'bargain', 'shift', 'scheme'].includes(c.kind)));
    expect(dealt).toHaveLength(9);
    expect(new Set(dealt.map((c) => c.kind)).size).toBe(9);
    for (const p of s.players) {
      expect(p.hand).toHaveLength(8);
      expect(p.hand.some((c) => c.kind === 'rally')).toBe(false);
    }
    expect(ADVANCED_DECK).toHaveLength(12);
  });

  it('base games are unchanged', () => {
    const s = createGame(longIsland, { players: three.players, seed: 7 });
    expect(s.advanced).toBeUndefined();
    expect(s.players[0].hand.filter((c) => c.kind === 'rally')).toHaveLength(3);
  });
});

describe('advanced random play', () => {
  it('keeps followers conserved and every legal move applies, on every map', () => {
    for (let seed = 1; seed <= 120; seed++) {
      const map = MAPS[seed % MAPS.length];
      let s = createGame(map, { ...(seed % 2 ? three : two), seed });
      const n = count(s);
      const rng = makeRng(seed * 31);
      for (let step = 0; step < 400 && !s.end; step++) {
        const moves = legalMoves(s);
        expect(moves.length).toBeGreaterThan(0);
        // Favor card plays so the Advanced cards get exercised.
        const plays = moves.filter((m) => m.kind !== 'pass');
        const pool = plays.length && rng() < 0.7 ? plays : moves;
        const m = pool[Math.floor(rng() * pool.length)];
        expect(findLegalMove(s, JSON.parse(JSON.stringify(m)))).not.toBeNull();
        s = applyMove(s, m);
        expect(count(s)).toBe(n);
        for (const r of s.regions) expect(r.followers.every((x) => x >= 0)).toBe(true);
        expect(s.supply.every((x) => x >= 0)).toBe(true);
        const ev = s.events![s.events!.length - 1];
        expect(formatLogEvent(s, ev)).not.toBe('');
      }
      expect(s.end).not.toBeNull();
      expect(formatEndExplanation(s)).toHaveLength(s.end!.explanation.length);
    }
  });
});

describe('advanced cards', () => {
  it('Wildcard is never playable and does not block the hand from emptying', () => {
    const s = blank([{ kind: 'wildcard' }, { kind: 'gather' }]);
    expect(legalMoves(s).filter((m) => m.kind !== 'pass').every((m) => m.kind === 'gather')).toBe(true);
    const after = applyMove(s, legalMoves(s).find((m) => m.kind === 'gather')!);
    expect(hasPlayable(after.players[0])).toBe(false);
  });

  it('Raid adds 2 then removes 1 in the same region', () => {
    const s = blank([{ kind: 'raid', faction: 0 }]);
    const moves = opsMoves(s, 0, s.players[0].hand[0]);
    // 8 regions, and after adding 2 Red the only follower to remove is Red.
    expect(moves).toHaveLength(8);
    const after = applyMove(s, moves[0]);
    expect(total(after.regions[moves[0].ops[0].r].followers)).toBe(1);
  });

  it('Exodus must move 2 when any region can give 2', () => {
    const s = blank([{ kind: 'exodus' }]);
    put(s, 'gold-coast', [1, 1, 0]);
    put(s, 'rockaway', [0, 0, 1]);
    const moves = opsMoves(s, 0, s.players[0].hand[0]);
    expect(moves.every((m) => m.ops.length === 2 && m.ops.every((o) => o.t === 'mv' && o.r === idx('gold-coast')))).toBe(true);
  });

  it('Recruit removes the faction first when it can', () => {
    const s = blank([{ kind: 'recruit', faction: 0 }]);
    // Red's home is open, so regions bordering it qualify.
    const home = idx(longIsland.factions[0].home);
    const next = s.adj[home][0];
    s.regions[next].followers = [1, 0, 0];
    s.supply[0]--;
    const moves = opsMoves(s, 0, s.players[0].hand[0]);
    expect(moves.every((m) => m.ops[0].t === 'del' && m.ops[0].r === next && m.ops[0].f === 0)).toBe(true);
    expect(moves.every((m) => m.ops.length === 3)).toBe(true);
  });

  it('Exchange prefers a full 2-for-2 swap', () => {
    const s = blank([{ kind: 'exchange', faction: 0 }]);
    const a = idx('gold-coast');
    const b = s.adj[a][0];
    s.regions[a].followers = [2, 0, 0];
    s.regions[b].followers = [0, 1, 1];
    const moves = opsMoves(s, 0, s.players[0].hand[0]);
    expect(moves).toHaveLength(1);
    const after = applyMove(s, moves[0]);
    expect(after.regions[a].followers).toEqual([0, 1, 1]);
    expect(after.regions[b].followers).toEqual([2, 0, 0]);
  });

  it('Underdog adds 2 of the faction with the most in supply', () => {
    const s = blank([{ kind: 'underdog' }]);
    s.supply = [3, 9, 5];
    const moves = opsMoves(s, 0, s.players[0].hand[0]);
    expect(moves.every((m) => m.ops.every((o) => o.t === 'add' && o.f === 1))).toBe(true);
  });

  it('Mimic copies the top of another discard pile and has no effect without one', () => {
    let s = blank([{ kind: 'mimic' }, { kind: 'gather' }]);
    s.players[1].hand = [{ kind: 'gather' }, { kind: 'gather' }];
    expect(legalMoves(s).filter((m) => m.kind === 'mimic').every(isNoEffect)).toBe(true);
    s.players[1].played = [{ kind: 'gather' }];
    const mm = legalMoves(s).filter((m): m is Extract<Move, { kind: 'mimic' }> => m.kind === 'mimic');
    expect(mm.length).toBeGreaterThan(1);
    expect(mm.every((m) => m.from === 1 && m.move?.kind === 'gather')).toBe(true);
    s = applyMove(s, mm[0]);
    expect(total(s.supply)).toBe(45);
    expect(s.events!.some((e) => e.kind === 'mimic')).toBe(true);
    expect(s.players[0].played!.map((c) => c.kind)).toEqual(['mimic']);
  });

  it('Wildcard counts toward the strongest faction and wins a full tie at crowning, but does not count in an invasion', () => {
    const s = blank([{ kind: 'wildcard' }]);
    s.players[1].hand = [];
    s.showdowns = [{ region: 0, winner: 0 }];
    s.players[0].court = [2, 1, 0];
    s.players[1].court = [3, 1, 0];
    expect(wildcardHolder(s)).toBe(0);
    const end = crowningResult(cloneState(s));
    expect(end.winners).toEqual([0]);
    expect(end.explanation.join(' ')).toMatch(/Wildcard/);

    // In an invasion, Wildcard does not add a follower to complete a set or appear in the explanation.
    const inv = blank([{ kind: 'wildcard' }]);
    inv.players[0].court = [2, 2, 1];
    inv.players[1].court = [2, 2, 2];
    const invEnd = invasionResult(cloneState(inv));
    inv.end = invEnd;
    expect(invEnd.winners).toEqual([1]);
    expect(invEnd.explanation.join(' ')).not.toMatch(/Wildcard/);
    expect(formatEndExplanation(inv).join(' ')).not.toMatch(/Wildcard/);
  });

  it('Sweep requires removing two followers when any eligible region can do so', () => {
    const s = blank([{ kind: 'sweep', faction: 2 }]);
    // Yellow's home is open; find two regions bordering it.
    const home = idx(longIsland.factions[2].home);
    const [rPartial, rFull] = s.adj[home];
    // rPartial has only 1 Yellow; rFull has 1 Yellow + 1 Red.
    s.regions[rPartial].followers = [0, 0, 1];
    s.regions[rFull].followers = [1, 0, 1];
    s.supply[0] -= 1;
    s.supply[2] -= 2;
    const moves = opsMoves(s, 0, s.players[0].hand[0]);
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((m) => m.ops[0].r === rFull && m.ops.filter((o) => o.t === 'del').length === 2)).toBe(true);

    // When only rPartial remains with Yellow, falling back to 1 removal is allowed.
    s.regions[rFull].followers = [0, 0, 0];
    const fallback = opsMoves(s, 0, s.players[0].hand[0]);
    expect(fallback.length).toBeGreaterThan(0);
    expect(fallback.every((m) => m.ops[0].r === rPartial && m.ops.filter((o) => o.t === 'del').length === 1)).toBe(true);
  });
});
