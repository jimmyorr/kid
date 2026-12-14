import { describe, expect, it } from 'vitest';
import { applyMove, createGame, isLegal } from '../src/engine/game';
import { EASY, greedyMove, mctsMove, NORMAL } from '../src/bots/bots';
import { utilities } from '../src/bots/eval';
import { longIsland } from '../src/maps/longIsland';

function makeRng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

describe('bot AI and evaluator', () => {
  it('returns valid win probabilities summing to 1 and values holding cards early', () => {
    const s = createGame(longIsland, {
      players: [
        { name: 'A', bot: 'normal' },
        { name: 'B', bot: 'normal' },
        { name: 'C', bot: 'normal' },
      ],
      seed: 42,
    });
    const u0 = utilities(s);
    expect(u0.length).toBe(3);
    expect(u0.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);

    // Clone and give everyone identical courts, but strip 3 cards from player 0.
    const trimmed = structuredClone(s);
    for (const p of trimmed.players) p.court = [1, 1, 0];
    trimmed.players[0].hand = trimmed.players[0].hand.slice(3);
    const u1 = utilities(trimmed);
    expect(u1[1]).toBeGreaterThan(u1[0]);
    expect(u1[2]).toBeGreaterThan(u1[0]);
  });

  it('plays legal moves to completion for easy, normal, and hard bots', () => {
    const rng = makeRng(123);
    let s = createGame(longIsland, {
      players: [
        { name: 'Easy', bot: 'easy' },
        { name: 'Normal', bot: 'normal' },
        { name: 'Hard', bot: 'hard' },
      ],
      seed: 77,
    });
    let steps = 0;
    while (!s.end && steps < 200) {
      const bot = s.players[s.current].bot;
      const move =
        bot === 'easy'
          ? greedyMove(s, EASY.noise, EASY.hold, rng)
          : bot === 'normal'
            ? greedyMove(s, NORMAL.noise, 0, rng)
            : mctsMove(s, 15, rng);
      expect(isLegal(s, move)).toBe(true);
      s = applyMove(s, move, { quiet: true });
      steps++;
    }
    expect(s.end).not.toBeNull();
    const u = utilities(s);
    expect(u.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
  });

  it('conserves action cards in the early game instead of dumping on Showdown 1', () => {
    const rng = makeRng(999);
    const handsAfterS1: number[] = [];
    for (let g = 0; g < 6; g++) {
      let s = createGame(longIsland, {
        players: [
          { name: 'A', bot: 'normal' },
          { name: 'B', bot: 'normal' },
          { name: 'C', bot: 'normal' },
        ],
        seed: 200 + g,
      });
      while (!s.end && s.showdowns.length === 0) {
        const m = greedyMove(s, NORMAL.noise, 0, rng);
        s = applyMove(s, m, { trusted: true, quiet: true });
      }
      for (const p of s.players) handsAfterS1.push(p.hand.length);
    }
    const avg = handsAfterS1.reduce((a, b) => a + b, 0) / handsAfterS1.length;
    expect(avg).toBeGreaterThanOrEqual(5);
  });
});
