import { describe, expect, it } from 'vitest';
import { applyMove, createGame } from '../src/engine/game';
import { longIsland } from '../src/maps/longIsland';
import { buildReplaySeries, renderWinGraph } from '../src/ui/replay';

describe('replay timeline and win graph', () => {
  it('computes win probability curves, detects showdowns, and renders an SVG sparkline', () => {
    const timeline = [
      createGame(longIsland, {
        players: [
          { name: 'You', bot: null },
          { name: 'Bot', bot: 'easy' },
        ],
        seed: 7,
        startPlayer: 0,
      }),
    ];
    while (!timeline[timeline.length - 1].end && timeline.length < 40) {
      timeline.push(applyMove(timeline[timeline.length - 1], { kind: 'pass' }));
    }
    const series = buildReplaySeries(timeline);
    expect(series.probs.length).toBe(timeline.length);
    expect(series.showdownSteps.length).toBeGreaterThan(0);
    const svg = renderWinGraph(timeline, timeline.length - 1, (s) => s);
    expect(svg).toContain('class="wg-svg"');
    expect(svg).toContain('type="range"');
  });
});
