import { describe, expect, it } from 'vitest';
import { applyMove, isLegal, legalMoves, total } from '../src/engine/game';
import { makeRng } from '../src/engine/rng';
import type { GameState, Move } from '../src/engine/types';
import { MAPS } from '../src/maps';
import {
  createTutorialState,
  TUT_R1,
  TUT_R2,
  TUT_SHIFT_A,
  TUT_SHIFT_B,
  TUT_SUMMON_1,
  TUT_SUMMON_2,
  tutorialAdvance,
  tutorialAllowsCard,
  tutorialAllowsPass,
  tutorialBotMove,
  tutorialFilterTargets,
  tutorialFocus,
  tutorialPrompt,
  type TutorialState,
} from '../src/ui/tutorial';

function followerCount(s: GameState): number {
  return total(s.supply) + s.regions.reduce((a, r) => a + total(r.followers), 0) + s.players.reduce((a, p) => a + total(p.court), 0);
}

describe('interactive tutorial', () => {
  it('builds a valid, follower-conserving 2-player board on every map', () => {
    for (const map of MAPS) {
      const s = createTutorialState(map);
      expect(followerCount(s)).toBe(48);
      for (const r of s.regions) expect(total(r.followers)).toBe(4);
      map.factions.forEach((f, fi) => {
        const home = map.regions.findIndex((r) => r.id === f.home);
        expect(s.regions[home].followers[fi]).toBeGreaterThanOrEqual(2);
      });
      for (const p of s.players) {
        expect(total(p.court)).toBe(2);
        expect(p.hand).toHaveLength(8);
      }
      // Every faction has 16 total across board + supply + courts.
      for (let f = 0; f < 3; f++) {
        const sum =
          s.supply[f] +
          s.regions.reduce((a, r) => a + r.followers[f], 0) +
          s.players.reduce((a, p) => a + p.court[f], 0);
        expect(sum).toBe(16);
      }
    }
  });

  it('plays cleanly through all 6 guided steps on every map and hands off to a playable game', () => {
    for (const map of MAPS) {
      let s = createTutorialState(map);
      const tut: TutorialState = { step: 'rally' };

      const step = (move: Move) => {
        expect(isLegal(s, move)).toBe(true);
        const before = s;
        s = applyMove(before, move);
        tut.step = tutorialAdvance(tut, before, move);
        expect(followerCount(s)).toBe(48);
      };

      // Step 1: Rally Red into Slot #1 (TUT_R1).
      const rallyIdx = s.players[0].hand.findIndex((c) => c.kind === 'rally' && c.faction === 0);
      expect(tutorialAllowsCard(tut, s, rallyIdx)).toBe(true);
      expect(tutorialAllowsPass(tut, s)).toBe(false);
      expect(tutorialFocus(tut, s, false)).toEqual({ slot: 0, cardKind: 'rally' });
      expect(tutorialPrompt(tut, s, null)).not.toBe('');
      expect(tutorialFilterTargets(tut, s, { kind: 'rally' }).regions.has(TUT_R1)).toBe(true);
      expect(tutorialPrompt(tut, s, { kind: 'rally' })).not.toBe('');
      step({ kind: 'rally', card: rallyIdx, region: TUT_R1 });
      expect(tut.step).toBe('summon1');
      expect(s.regions[TUT_R1].followers).toEqual([3, 2, 1]);

      // Step 2: Summon Red from donor region.
      expect(tutorialFilterTargets(tut, s, null).chips.has(`${TUT_SUMMON_1.region}:${TUT_SUMMON_1.faction}`)).toBe(true);
      expect(tutorialPrompt(tut, s, null)).not.toBe('');
      step({ kind: 'summon', pick: TUT_SUMMON_1 });
      expect(tut.step).toBe('pass1');
      expect(s.players[0].court).toEqual([2, 0, 1]);

      // Bot passes.
      const bot1 = tutorialBotMove(tut, s);
      expect(bot1).toEqual({ kind: 'pass' });
      step(bot1!);
      expect(tut.step).toBe('pass1');

      // Step 3: Player passes -> Showdown #1 gives Red control of TUT_R1.
      expect(tutorialAllowsPass(tut, s)).toBe(true);
      expect(tutorialAllowsCard(tut, s, 0)).toBe(false);
      expect(tutorialFocus(tut, s, false)).toEqual({ slot: 0, pass: true });
      expect(tutorialPrompt(tut, s, null)).not.toBe('');
      step({ kind: 'pass' });
      expect(tut.step).toBe('shift');
      expect(s.regions[TUT_R1].marker).toBe(0);
      expect(s.unrest).toBe(0);

      // Bot passes.
      const bot2 = tutorialBotMove(tut, s);
      expect(bot2).toEqual({ kind: 'pass' });
      step(bot2!);

      // Step 4: Swap 1-for-1 (either pick order allowed) to tie TUT_R2 at 2-2.
      const shiftIdx = s.players[0].hand.findIndex((c) => c.kind === 'shift');
      expect(tutorialAllowsCard(tut, s, shiftIdx)).toBe(true);
      expect(tutorialAllowsPass(tut, s)).toBe(false);
      expect(tutorialPrompt(tut, s, null)).not.toBe('');
      const shiftTargets0 = tutorialFilterTargets(tut, s, { kind: 'shift', a: null });
      expect(shiftTargets0.chips.has(`${TUT_SHIFT_A.region}:${TUT_SHIFT_A.faction}`)).toBe(true);
      expect(shiftTargets0.chips.has(`${TUT_SHIFT_B.region}:${TUT_SHIFT_B.faction}`)).toBe(true);
      expect(tutorialFilterTargets(tut, s, { kind: 'shift', a: TUT_SHIFT_A }).chips).toEqual(
        new Set([`${TUT_SHIFT_B.region}:${TUT_SHIFT_B.faction}`]),
      );
      expect(tutorialFilterTargets(tut, s, { kind: 'shift', a: TUT_SHIFT_B }).chips).toEqual(
        new Set([`${TUT_SHIFT_A.region}:${TUT_SHIFT_A.faction}`]),
      );
      expect(tutorialPrompt(tut, s, { kind: 'shift', a: null })).not.toBe('');
      expect(tutorialPrompt(tut, s, { kind: 'shift', a: TUT_SHIFT_A })).not.toBe('');
      step({ kind: 'shift', card: shiftIdx, a: TUT_SHIFT_A, b: TUT_SHIFT_B });
      expect(tut.step).toBe('summon2');
      expect(s.regions[TUT_R2].followers).toEqual([2, 2, 0]);

      // Step 5: Summon Blue to complete a 3-faction set.
      expect(tutorialFilterTargets(tut, s, null).chips.has(`${TUT_SUMMON_2.region}:${TUT_SUMMON_2.faction}`)).toBe(true);
      expect(tutorialPrompt(tut, s, null)).not.toBe('');
      step({ kind: 'summon', pick: TUT_SUMMON_2 });
      expect(tut.step).toBe('pass2');
      expect(s.players[0].court).toEqual([2, 1, 1]);
      expect(Math.min(...s.players[0].court)).toBe(1);

      // Bot passes.
      const bot3 = tutorialBotMove(tut, s);
      expect(bot3).toEqual({ kind: 'pass' });
      step(bot3!);

      // Step 6: Player passes -> Showdown #2 ties and adds Unrest (1/3), reaching wrap-up.
      expect(tutorialAllowsPass(tut, s)).toBe(true);
      expect(tutorialPrompt(tut, s, null)).not.toBe('');
      step({ kind: 'pass' });
      expect(tut.step).toBe('done');
      expect(s.regions[TUT_R2].marker).toBe('unrest');
      expect(s.unrest).toBe(1);
      expect(tutorialBotMove(tut, s)).toBeNull();
      expect(tutorialFocus(tut, s, false)).toEqual({ track: true, court: true });
      expect(tutorialPrompt(tut, s, null)).not.toBe('');

      // "Keep playing": the board is a normal live game that plays cleanly to completion.
      const rng = makeRng(42);
      let guards = 0;
      while (!s.end) {
        const ms = legalMoves(s);
        expect(ms.length).toBeGreaterThan(0);
        s = applyMove(s, ms[Math.floor(rng() * ms.length)]);
        expect(followerCount(s)).toBe(48);
        expect(++guards).toBeLessThan(300);
      }
    }
  });
});
