import { describe, expect, it } from 'vitest';
import { applyMove, createGame } from '../src/engine/game';
import { longIsland } from '../src/maps/longIsland';
import { cueForTransition } from '../src/ui/sound';

describe('cueForTransition', () => {
  it('picks pass, card, piece, and showdown/unrest cues accurately', () => {
    const s0 = createGame(longIsland, {
      players: [
        { name: 'You', bot: null },
        { name: 'Bot', bot: 'easy' },
      ],
      seed: 42,
      startPlayer: 0,
    });
    const afterPass = applyMove(s0, { kind: 'pass' });
    expect(cueForTransition(s0, afterPass, { kind: 'pass' }, 0)).toBe('pass');

    // Second pass triggers the first showdown (control or unrest).
    const afterShowdown = applyMove(afterPass, { kind: 'pass' });
    const cue = cueForTransition(afterPass, afterShowdown, { kind: 'pass' }, 0);
    expect(['control', 'unrest']).toContain(cue);

    // Playing a gather card gives 'card'; following summon gives 'piece'.
    const gatherIdx = s0.players[0].hand.findIndex((c) => c.kind === 'gather');
    const afterCard = applyMove(s0, { kind: 'gather', card: gatherIdx, regions: [0, 0, 0] });
    expect(cueForTransition(s0, afterCard, { kind: 'gather', card: gatherIdx, regions: [0, 0, 0] }, 0)).toBe('card');
    const afterSummon = applyMove(afterCard, { kind: 'summon', pick: { region: 0, faction: 0 } });
    expect(cueForTransition(afterCard, afterSummon, { kind: 'summon', pick: { region: 0, faction: 0 } }, 0)).toBe('piece');
  });
});
