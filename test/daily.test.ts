import { describe, expect, it } from 'vitest';
import { applyMove, createGame } from '../src/engine/game';
import { dailyShareText, dailySpec } from '../src/ui/daily';

describe('daily challenge', () => {
  it('produces identical deterministic specs for the same date key', () => {
    const a = dailySpec('2026-12-13');
    const b = dailySpec('2026-12-13');
    expect(a).toEqual(b);
    expect(a.bots.every((l) => l === 'hard')).toBe(true);
    expect(a.startPlayer).toBeGreaterThanOrEqual(0);
    expect(a.startPlayer).toBeLessThanOrEqual(a.bots.length);
  });

  it('produces a spoiler-free emoji summary when finished', () => {
    const spec = dailySpec('2026-12-13');
    let s = createGame(spec.map, {
      players: [{ name: 'You', bot: null }, ...spec.bots.map((b, i) => ({ name: `Bot ${i + 1}`, bot: b }))],
      seed: spec.seed,
      startPlayer: spec.startPlayer,
    });
    // Pass until game ends so we get a completed state.
    let guard = 0;
    while (!s.end && guard++ < 100) s = applyMove(s, { kind: 'pass' });
    expect(s.end).not.toBeNull();
    const text = dailyShareText(spec, s, 0);
    expect(text).toContain(`Daily ${spec.dateKey}`);
    expect(text).toContain(spec.map.name);
  });
});
