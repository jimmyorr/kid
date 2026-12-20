import { describe, expect, it } from 'vitest';
import {
  applyMove,
  createGame,
  crowningResult,
  findLegalMove,
  invasionResult,
  isLegal,
  legalMoves,
  sameMove,
  passesToDecide,
  projectedControl,
  rallyTargets,
  total,
  validateMap,
} from '../src/engine/game';
import type { GameState, MapDef, Move } from '../src/engine/types';
import { MAPS } from '../src/maps';
import { longIsland } from '../src/maps/longIsland';
import { makeRng } from '../src/engine/rng';
import { formatEndExplanation } from '../src/i18n/format';

const two = { players: [{ name: 'You', bot: null }, { name: 'Bot', bot: 'easy' as const }] };
const three = { players: [{ name: 'You', bot: null }, { name: 'B1', bot: 'easy' as const }, { name: 'B2', bot: 'easy' as const }] };

function followerCount(s: GameState): number {
  return total(s.supply) + s.regions.reduce((a, r) => a + total(r.followers), 0) + s.players.reduce((a, p) => a + total(p.court), 0);
}

function idx(id: string) {
  return longIsland.regions.findIndex((r) => r.id === id);
}

describe('maps', () => {
  it('every map is valid', () => {
    for (const m of MAPS) expect(validateMap(m)).toEqual([]);
  });

  // Every map lists its regions in the same board order as Long Island, so the
  // borders and homes must match Long Island's position for position.
  it('every map keeps the Long Island border layout and homes', () => {
    const shape = (m: MapDef) => {
      const at = (id: string) => m.regions.findIndex((r) => r.id === id);
      return {
        borders: m.borders.map(([a, b]) => [at(a), at(b)].sort().join('-')).sort(),
        homes: m.factions.map((f) => at(f.home)),
      };
    };
    for (const m of MAPS) expect(shape(m)).toEqual(shape(longIsland));
  });
});

describe('setup', () => {
  it('fills each region to four, homes start with two of their own', () => {
    for (let seed = 1; seed < 30; seed++) {
      const s = createGame(longIsland, { ...three, seed });
      for (const r of s.regions) expect(total(r.followers)).toBe(4);
      longIsland.factions.forEach((f, fi) => expect(s.regions[idx(f.home)].followers[fi]).toBeGreaterThanOrEqual(2));
      for (const p of s.players) expect(total(p.court)).toBe(2), expect(p.hand).toHaveLength(8);
      expect(followerCount(s)).toBe(54);
      expect(s.order.map((o) => o.region).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    }
  });
  it('removes two of each faction with two players', () => {
    expect(followerCount(createGame(longIsland, { ...two, seed: 3 }))).toBe(48);
  });
});

describe('rules', () => {
  it('rally targets border the home region while it is open', () => {
    const s = createGame(longIsland, { ...two, seed: 1 });
    expect(rallyTargets(s, 0).map((r) => longIsland.regions[r].id)).toEqual(['rockaway']);
    s.regions[idx('gravesend')].marker = 1; // home taken by someone else
    expect(rallyTargets(s, 0)).toEqual([]);
    s.regions[idx('westhampton')].marker = 0;
    expect(rallyTargets(s, 0).map((r) => longIsland.regions[r].id).sort()).toEqual(['east-end', 'pine-barrens', 'south-shore']);
  });

  it('all players passing resolves the next showdown and returns followers', () => {
    let s = createGame(longIsland, { ...two, seed: 5, startPlayer: 0 });
    const first = s.order[0].region;
    const before = [...s.regions[first].followers];
    s = applyMove(s, { kind: 'pass' });
    expect(s.order[0].resolved).toBe(false);
    s = applyMove(s, { kind: 'pass' });
    expect(s.order[0].resolved).toBe(true);
    expect(total(s.regions[first].followers)).toBe(0);
    const max = Math.max(...before);
    const leaders = before.filter((x) => x === max).length;
    expect(s.regions[first].marker).toBe(leaders === 1 ? before.indexOf(max) : 'unrest');
    expect(s.current).toBe(0);
  });

  it('three unrest markers end the game by invasion', () => {
    let s = createGame(longIsland, { ...two, seed: 9, startPlayer: 0 });
    for (const o of s.order) s.regions[o.region].followers = [1, 1, 0];
    for (let i = 0; i < 6; i++) s = applyMove(s, { kind: 'pass' });
    expect(s.unrest).toBe(3);
    expect(s.end?.kind).toBe('invasion');
  });

  it('cannot immediately undo another player’s swap', () => {
    let s = createGame(longIsland, { ...two, seed: 2, startPlayer: 0 });
    const a = idx('gravesend'), b = idx('east-end');
    s.regions[a].followers = [3, 1, 0];
    s.regions[b].followers = [0, 1, 3];
    const shift = (card: number): Move => ({ kind: 'shift', card, a: { region: a, faction: 0 }, b: { region: b, faction: 2 } });
    s = applyMove(s, shift(s.players[0].hand.findIndex((c) => c.kind === 'shift')));
    s = applyMove(s, { kind: 'summon', pick: { region: idx('rockaway'), faction: s.regions[idx('rockaway')].followers.findIndex((x) => x > 0) } });
    const card = s.players[1].hand.findIndex((c) => c.kind === 'shift');
    const undo: Move = { kind: 'shift', card, a: { region: a, faction: 2 }, b: { region: b, faction: 0 } };
    expect(isLegal(s, undo)).toBe(false);
  });

  it('crowning: strongest faction by regions, ties to the latest winner', () => {
    const s = createGame(longIsland, { ...two, seed: 4 });
    s.showdowns = [
      { region: 0, winner: 1 },
      { region: 1, winner: 2 },
      { region: 2, winner: null },
      { region: 3, winner: 1 },
      { region: 4, winner: 2 },
    ];
    s.players[0].court = [5, 3, 1];
    s.players[1].court = [0, 2, 4];
    const end = crowningResult(s);
    s.end = end;
    expect(end.ranking).toEqual([2, 1, 0]);
    expect(end.winners).toEqual([1]);
    expect(end.explanation[0]).toContain('tied at 2 regions');
    expect(end.explanation[0]).toContain(`#5 ${longIsland.regions[4].name}`);
    const formatted = formatEndExplanation(s);
    expect(formatted.length).toBe(end.explanation.length);
    expect(formatted[0]).toBe(
      `Crowning! Yellow and Blue tied at 2 regions; Yellow is strongest for winning a region more recently (#5 ${longIsland.regions[4].name}).`,
    );
  });

  it('crowning: explains 2-way and 3-way strongest ties and 2nd-strongest ties cleanly', () => {
    // 2-way tie at 3 regions (Red 3, Blue 3, Yellow 1 later, Unrest 1): Blue wins via #6, not confused by Yellow #7.
    const s = createGame(longIsland, { ...two, seed: 4 });
    s.showdowns = [
      { region: 0, winner: 0 },
      { region: 1, winner: 0 },
      { region: 2, winner: 0 },
      { region: 3, winner: 1 },
      { region: 4, winner: 1 },
      { region: 5, winner: 1 },
      { region: 6, winner: 2 },
      { region: 7, winner: null },
    ];
    s.players[0].court = [3, 3, 1];
    s.players[1].court = [2, 2, 1];
    s.end = crowningResult(s);
    expect(s.end.ranking).toEqual([1, 0, 2]);
    let formatted = formatEndExplanation(s);
    expect(formatted.length).toBe(s.end.explanation.length);
    expect(formatted[0]).toBe(
      `Crowning! Blue and Red tied at 3 regions; Blue is strongest for winning a region more recently (#6 ${longIsland.regions[5].name}).`,
    );

    // 3-way tie at 2 regions (2-2-2)
    s.showdowns = [
      { region: 0, winner: 0 },
      { region: 1, winner: 1 },
      { region: 2, winner: 2 },
      { region: 3, winner: 0 },
      { region: 4, winner: 1 },
      { region: 5, winner: 2 },
    ];
    s.end = crowningResult(s);
    formatted = formatEndExplanation(s);
    expect(formatted.length).toBe(s.end.explanation.length);
    expect(formatted[0]).toBe(
      `Crowning! Yellow, Blue and Red tied at 2 regions; Yellow is strongest for winning a region more recently (#6 ${longIsland.regions[5].name}).`,
    );

    // Un-tied strongest (4-2-2), players tie on Red, Yellow beats Blue for 2nd via #8
    s.showdowns = [
      { region: 0, winner: 0 },
      { region: 1, winner: 0 },
      { region: 2, winner: 0 },
      { region: 3, winner: 0 },
      { region: 4, winner: 1 },
      { region: 5, winner: 1 },
      { region: 6, winner: 2 },
      { region: 7, winner: 2 },
    ];
    s.players[0].court = [3, 4, 1];
    s.players[1].court = [3, 0, 2];
    s.end = crowningResult(s);
    formatted = formatEndExplanation(s);
    expect(formatted.length).toBe(s.end.explanation.length);
    expect(formatted[0]).toBe('Crowning! Every region is decided. Red is the strongest faction.');
    expect(formatted.at(-1)).toBe(
      `You and Bot tied on Red; Bot has the most Yellow (2nd strongest over Blue via #8 ${longIsland.regions[7].name}).`,
    );
  });

  it('crowning tie-breaks: second faction, then stopped playing cards first, then a shared win', () => {
    const s = createGame(longIsland, { ...three, seed: 4 });
    s.showdowns = [
      { region: 0, winner: 0 },
      { region: 1, winner: 0 },
      { region: 2, winner: 1 },
    ];
    s.players[0].court = [3, 1, 0];
    s.players[1].court = [3, 2, 0];
    s.players[2].court = [1, 5, 5];
    let end = crowningResult(s);
    expect(end.winners).toEqual([1]);
    expect(end.explanation.at(-1)).toMatch(/has the most Blue/);

    // Even if neither player emptied their hand, whoever stopped playing cards first wins.
    s.players[1].court = [3, 1, 0];
    s.players[0].emptiedSeq = 40;
    s.players[1].emptiedSeq = Infinity;
    s.players[0].lastPlayedSeq = 40;
    s.players[1].lastPlayedSeq = 30;
    end = crowningResult(s);
    expect(end.winners).toEqual([1]);
    expect(end.explanation.at(-1)).toMatch(/stopped playing cards first/);

    s.players[0].lastPlayedSeq = -1;
    s.players[1].lastPlayedSeq = -1;
    end = crowningResult(s);
    expect(end.winners).toEqual([0, 1]);
    expect(end.explanation.at(-1)).toMatch(/shared win/);
  });

  it('invasion tie-breaks: most recent card, then a shared win', () => {
    const s = createGame(longIsland, { ...two, seed: 4 });
    s.players[0].court = [2, 2, 3];
    s.players[1].court = [2, 4, 2];
    s.players[0].lastPlayedSeq = 10;
    s.players[1].lastPlayedSeq = 12;
    let end = invasionResult(s);
    expect(end.winners).toEqual([1]);
    expect(end.explanation.at(-1)).toMatch(/Tied on 2 sets; .* played a card most recently/);

    s.players[0].lastPlayedSeq = 12;
    end = invasionResult(s);
    expect(end.winners).toEqual([0, 1]);
  });
});

describe('random full games', () => {
  it('always end, conserve followers, and only make legal moves', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rng = makeRng(seed);
      let s = createGame(longIsland, { ...(seed % 2 ? three : two), seed });
      const count = followerCount(s);
      let steps = 0;
      while (!s.end) {
        const ms = legalMoves(s);
        expect(ms.length).toBeGreaterThan(0);
        s = applyMove(s, ms[Math.floor(rng() * ms.length)]);
        expect(followerCount(s)).toBe(count);
        expect(s.regions.every((r) => r.followers.every((x) => x >= 0))).toBe(true);
        expect(++steps).toBeLessThan(500);
      }
      for (const p of s.players) expect(p.actionsTaken).toBeLessThanOrEqual(8);
    }
  });
});

describe('log grammar', () => {
  it('uses the second person for a player named You', () => {
    let s = createGame(longIsland, { ...two, seed: 3 });
    if (s.current !== 0) s = applyMove(s, { kind: 'pass' });
    const m = legalMoves(s).find((x) => x.kind === 'bargain' && x.slots)!;
    s = applyMove(s, m);
    expect(s.log[s.log.length - 1]).toMatch(/^You play Swap order: .* is sealed\.$/);
    s = applyMove(s, legalMoves(s).find((x) => x.kind === 'summon' && x.pick)!);
    expect(s.log[s.log.length - 1]).toMatch(/^You bring a .* to your court\.$/);
    while (s.current !== 0) s = applyMove(s, { kind: 'pass' });
    s = applyMove(s, { kind: 'pass' });
    expect(s.log).toContain('You pass.');
  });

  it('keeps the third person for other names', () => {
    let s = createGame(longIsland, { players: [{ name: 'Jimmy', bot: null }, { name: 'Bot', bot: 'easy' }], seed: 3 });
    s = applyMove(s, { kind: 'pass' });
    expect(s.log[s.log.length - 1]).toMatch(/ passes\.$/);
  });
});

describe('forecast', () => {
  it('projectedControl matches how the showdown actually resolves', () => {
    const rng = makeRng(11);
    for (let g = 0; g < 20; g++) {
      let s = createGame(longIsland, { ...three, seed: 100 + g });
      while (!s.end) {
        const slot = s.order.findIndex((o) => !o.resolved);
        const r = s.order[slot].region;
        const expected = projectedControl(s, r);
        const willDecide = s.phase === 'act' && passesToDecide(s) === 1;
        const moves = legalMoves(s);
        const m = willDecide ? ({ kind: 'pass' } as Move) : moves[Math.floor(rng() * moves.length)];
        s = applyMove(s, m);
        if (willDecide) expect(s.regions[r].marker).toBe(expected);
      }
    }
  });

  it('passesToDecide counts down with passes and resets on a card play', () => {
    let s = createGame(longIsland, { ...three, seed: 5 });
    expect(passesToDecide(s)).toBe(3);
    s = applyMove(s, { kind: 'pass' });
    expect(passesToDecide(s)).toBe(2);
    const card = legalMoves(s).find((m) => m.kind !== 'pass')!;
    s = applyMove(s, card);
    expect(passesToDecide(s)).toBe(3);
  });
});

describe('swap 1-for-2 (scheme)', () => {
  it('allows swapping 1 follower for 2 of the same faction (a real +1/-1 shift)', () => {
    let s = createGame(longIsland, { ...two, seed: 6, startPlayer: 0 });
    const ra = idx('rockaway');
    const rb = s.adj[ra][0];
    s.regions[ra].followers = [1, 0, 0];
    s.regions[rb].followers = [2, 0, 0];
    const card = s.players[0].hand.findIndex((c) => c.kind === 'scheme');
    const m: Move = { kind: 'scheme', card, a: { region: ra, faction: 0 }, region: rb, b: [0, 0] };
    expect(legalMoves(s).some((x) => sameMove(x, m))).toBe(true);
    expect(isLegal(s, m)).toBe(true);
    s = applyMove(s, m);
    expect(s.regions[ra].followers[0]).toBe(2);
    expect(s.regions[rb].followers[0]).toBe(1);
  });

  it('still skips the 1-for-1 same-faction no-op', () => {
    const s = createGame(longIsland, { ...two, seed: 6, startPlayer: 0 });
    for (const r of s.regions) r.followers = [0, 0, 0];
    const ra = idx('rockaway');
    const rb = s.adj[ra][0];
    s.regions[ra].followers = [1, 0, 0];
    s.regions[rb].followers = [1, 0, 0];
    const card = s.players[0].hand.findIndex((c) => c.kind === 'scheme');
    expect(isLegal(s, { kind: 'scheme', card, a: { region: ra, faction: 0 }, region: rb, b: [0] })).toBe(false);
  });

  it('requires a full 1-for-2 swap whenever any bordering pair allows it, falling back to 1-for-1 only otherwise', () => {
    const s = createGame(longIsland, { ...two, seed: 6, startPlayer: 0 });
    for (const r of s.regions) r.followers = [0, 0, 0];
    const a1 = idx('gravesend');
    const b1 = idx('rockaway'); // borders gravesend
    const a2 = idx('gold-coast');
    const b2 = idx('pine-barrens'); // borders gold-coast
    // Pair 1 can only do 1-for-1; pair 2 can do full 1-for-2.
    s.regions[a1].followers = [1, 0, 0];
    s.regions[b1].followers = [0, 1, 0];
    s.regions[a2].followers = [1, 0, 0];
    s.regions[b2].followers = [0, 0, 2];
    const card = s.players[0].hand.findIndex((c) => c.kind === 'scheme');
    const schemes = legalMoves(s).filter((m) => m.kind === 'scheme');
    expect(schemes.length).toBeGreaterThan(0);
    expect(schemes.every((m) => m.kind === 'scheme' && m.b.length === 2)).toBe(true);
    expect(isLegal(s, { kind: 'scheme', card, a: { region: a1, faction: 0 }, region: b1, b: [1] })).toBe(false);

    // Remove the 2-follower region so only 1-for-1 pairs remain: now 1-for-1 becomes legal.
    s.regions[b2].followers = [0, 0, 0];
    expect(isLegal(s, { kind: 'scheme', card, a: { region: a1, faction: 0 }, region: b1, b: [1] })).toBe(true);
  });
});

describe('move validation hardening', () => {
  const fresh = () => createGame(longIsland, { ...two, seed: 7, startPlayer: 0 });

  it('never throws on malformed input and rejects it', () => {
    const s = fresh();
    const bad: unknown[] = [
      null,
      undefined,
      'pass',
      42,
      [],
      { kind: 5 },
      { kind: 'nonsense', card: 0 },
      { kind: 'rally' },
      { kind: 'rally', card: '0', region: null },
      { kind: 'rally', card: 0.5, region: null },
      { kind: 'rally', card: -1, region: null },
      { kind: 'rally', card: 99, region: null },
      { kind: 'rally', card: 0, region: '3' },
      { kind: 'gather', card: 3, regions: 'abc' },
      { kind: 'gather', card: 3, regions: [{}, null, null] },
      { kind: 'bargain', card: 5, slots: { 0: 1, 1: 2 }, seal: 1 },
      { kind: 'bargain', card: 5, slots: [1], seal: 1 },
      { kind: 'shift', card: 6, a: 'x', b: null },
      { kind: 'shift', card: 6, a: { region: 0 }, b: { region: 1, faction: 0 } },
      { kind: 'scheme', card: 7, a: null, region: null, b: null },
      { kind: 'scheme', card: 7, a: { region: 0, faction: 0 }, region: 1, b: 'ab' },
      { kind: 'summon', pick: 'x' },
    ];
    for (const m of bad) {
      expect(() => isLegal(s, m as Move)).not.toThrow();
      expect(isLegal(s, m as Move)).toBe(false);
      expect(findLegalMove(s, m)).toBeNull();
      expect(() => applyMove(s, m as Move)).toThrow(/Illegal move/);
    }
  });

  it('matches moves regardless of JSON property order and returns the canonical move', () => {
    const s = fresh();
    for (const m of legalMoves(s)) {
      const reordered = Object.fromEntries(Object.entries(m).reverse()) as Move;
      expect(isLegal(s, reordered)).toBe(true);
      const withJunk = { ...reordered, junk: { deep: true } } as unknown as Move;
      const found = findLegalMove(s, withJunk);
      expect(found).not.toBeNull();
      expect('junk' in found!).toBe(false);
    }
    const rally = legalMoves(s).find((m) => m.kind === 'rally' && m.region !== null) as Extract<Move, { kind: 'rally' }>;
    expect(isLegal(s, { region: rally.region, card: rally.card, kind: 'rally' } as Move)).toBe(true);
  });

  it('has no legal moves once the game is over', () => {
    const s = fresh();
    s.phase = 'over';
    expect(legalMoves(s)).toEqual([]);
    expect(isLegal(s, { kind: 'pass' })).toBe(false);
  });
});

describe('crowning with no real 2nd-strongest faction', () => {
  // Only Red won regions: Blue and Yellow are tied at 0, so "2nd strongest" would be decided by array order.
  const setup = () => {
    const s = createGame(longIsland, { ...three, seed: 4 });
    s.showdowns = [
      { region: 0, winner: 0 },
      { region: 1, winner: 0 },
      { region: 2, winner: null },
      { region: 3, winner: 0 },
    ];
    s.players[0].court = [3, 5, 0]; // more Blue, which must NOT count
    s.players[1].court = [3, 0, 4];
    s.players[2].court = [1, 2, 2];
    return s;
  };

  it('skips the 2nd-faction tie-break and goes to stopped-playing-first', () => {
    const s = setup();
    s.players[0].lastPlayedSeq = 40;
    s.players[1].lastPlayedSeq = 30;
    const end = crowningResult(s);
    s.end = end;
    expect(end.winners).toEqual([1]);
    expect(end.explanation[0]).toBe('Crowning! Every region is decided. Red is the strongest faction.');
    expect(end.explanation[1]).toBe('You: 3 Red.');
    expect(end.explanation.at(-1)).toBe('Tied on Red; B1 stopped playing cards first.');
    const formatted = formatEndExplanation(s);
    expect(formatted.length).toBe(end.explanation.length);
    expect(formatted[0]).toBe('Crowning! Every region is decided. Red is the strongest faction.');
    expect(formatted[1]).toBe('You: 3 Red.');
    expect(formatted.at(-1)).toBe('Tied on Red; B1 stopped playing cards first.');
  });

  it('falls through to a shared win when no tied player played a card', () => {
    const s = setup();
    const end = crowningResult(s);
    s.end = end;
    expect(end.winners).toEqual([0, 1]);
    expect(end.explanation.at(-1)).toBe('Tied on Red with no tie-break left: a shared win.');
    expect(formatEndExplanation(s).at(-1)).toBe('Tied on Red with no tie-break left: a shared win.');
  });

  it('still uses the 2nd faction when it holds regions', () => {
    const s = setup();
    s.showdowns.push({ region: 4, winner: 2 });
    const end = crowningResult(s);
    expect(end.winners).toEqual([1]);
    expect(end.explanation.at(-1)).toMatch(/B1 has the most Yellow/);
  });
});
