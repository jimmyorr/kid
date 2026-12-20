// Scripted 2-player interactive tutorial (~90 seconds, 6 guided actions + wrap-up).
// Uses the canonical 8-region index layout shared by all maps (verified in test/engine.test.ts),
// so the walkthrough runs identically on whichever map the player has selected.

import { buildAdjacency, startingHand, UNREST_LIMIT, validateMap } from '../engine/game';
import type { Counts, GameState, MapDef, Move, Pick } from '../engine/types';
import { t } from '../i18n';
import { displayName, localizeCard, localizeFaction, localizeOffshore } from '../i18n/format';

export type TutorialStep = 'rally' | 'summon1' | 'pass1' | 'shift' | 'summon2' | 'pass2' | 'done';

export interface TutorialResume {
  state: GameState;
  history: GameState[];
  timeline: GameState[];
  dailyDate: string | null;
  logSeen: number;
}

export interface TutorialState {
  step: TutorialStep;
  /** Stashed local game when the tutorial is launched mid-game via Help. */
  resume?: TutorialResume;
}

export interface TutorialFocus {
  slot?: number;
  cardKind?: 'rally' | 'shift';
  pass?: boolean;
  court?: boolean;
  track?: boolean;
}

export const TUTORIAL_TOTAL_STEPS = 6;

const STEP_NUM: Record<TutorialStep, number> = {
  rally: 1,
  summon1: 2,
  pass1: 3,
  shift: 4,
  summon2: 5,
  pass2: 6,
  done: 6,
};

export function tutorialStepNumber(step: TutorialStep): number {
  return STEP_NUM[step];
}

// Canonical regions used by the script:
// 0 = Red home (borders 1), 1 = Slot #1, 2 = Slot #2, 3 = Donor region with Red + Blue.
export const TUT_R1 = 1;
export const TUT_R2 = 2;
export const TUT_DONOR = 3;
export const TUT_SUMMON_1: Pick = { region: TUT_DONOR, faction: 0 };
export const TUT_SHIFT_A: Pick = { region: TUT_R2, faction: 2 };
export const TUT_SHIFT_B: Pick = { region: TUT_DONOR, faction: 0 };
export const TUT_SUMMON_2: Pick = { region: TUT_DONOR, faction: 1 };

const ORDER_INDICES = [1, 2, 3, 5, 7, 0, 4, 6];

const INITIAL_FOLLOWERS: Counts[] = [
  [2, 1, 1], // 0: Red home (2+ Red)
  [1, 2, 1], // 1: Slot #1 — Blue leads 2–1–1
  [1, 2, 1], // 2: Slot #2 — Blue leads 2–1–1
  [2, 1, 1], // 3: Donor — Red to summon, Red to swap, Blue to complete a set
  [1, 2, 1], // 4: Blue home (2+ Blue)
  [1, 1, 2], // 5
  [1, 1, 2], // 6: Yellow home (2+ Yellow)
  [1, 1, 2], // 7
];

/**
 * Builds a valid, follower-conserving 2-player starting state (16 per faction = 48 total)
 * on any canonical 8-region map so "Keep playing" hands off directly into a real game.
 */
export function createTutorialState(map: MapDef): GameState {
  const errors = validateMap(map);
  if (errors.length) throw new Error(`Bad map ${map.id}: ${errors.join('; ')}`);
  const regions = INITIAL_FOLLOWERS.map((f) => ({ followers: [...f] as Counts, marker: null }));
  // Board: [10, 11, 11]; Courts: You [1, 0, 1] + Bot [1, 1, 0] = [2, 1, 1]; Supply: [4, 4, 4] (totals 16 each).
  return {
    map,
    adj: buildAdjacency(map),
    regions,
    supply: [4, 4, 4],
    order: ORDER_INDICES.map((region) => ({ region, resolved: false, sealed: false })),
    unrest: 0,
    players: [
      {
        name: 'You',
        bot: null,
        hand: startingHand(),
        court: [1, 0, 1],
        actionsTaken: 0,
        lastPlayedSeq: -1,
        emptiedSeq: Infinity,
        played: [],
      },
      {
        name: 'Bot 1',
        bot: 'easy',
        hand: startingHand(),
        court: [1, 1, 0],
        actionsTaken: 0,
        lastPlayedSeq: -1,
        emptiedSeq: Infinity,
        played: [],
      },
    ],
    current: 0,
    phase: 'act',
    consecutivePasses: 0,
    seq: 0,
    lastSwap: null,
    showdowns: [],
    end: null,
    log: ['First turn: You.'],
    events: [{ kind: 'start', player: 0 }],
  };
}

/** Scripted bot reply during the tutorial, or null when the tutorial is paused on the wrap-up step. */
export function tutorialBotMove(tut: TutorialState, s: GameState): Move | null {
  if (tut.step === 'done' || s.current !== 1 || s.end) return null;
  return { kind: 'pass' };
}

/** Advances the tutorial state machine after a committed move. */
export function tutorialAdvance(tut: TutorialState, before: GameState, move: Move): TutorialStep {
  if (before.current !== 0) return tut.step;
  switch (tut.step) {
    case 'rally':
      return move.kind === 'rally' ? 'summon1' : tut.step;
    case 'summon1':
      return move.kind === 'summon' ? 'pass1' : tut.step;
    case 'pass1':
      return move.kind === 'pass' ? 'shift' : tut.step;
    case 'shift':
      return move.kind === 'shift' ? 'summon2' : tut.step;
    case 'summon2':
      return move.kind === 'summon' ? 'pass2' : tut.step;
    case 'pass2':
      return move.kind === 'pass' ? 'done' : tut.step;
    case 'done':
      return 'done';
  }
}

export function tutorialAllowsCard(tut: TutorialState, s: GameState, cardIndex: number): boolean {
  if (s.current !== 0 || s.phase !== 'act') return false;
  const c = s.players[0]?.hand[cardIndex];
  if (!c) return false;
  if (tut.step === 'rally') return c.kind === 'rally' && c.faction === 0;
  if (tut.step === 'shift') return c.kind === 'shift';
  return false;
}

export function tutorialAllowsPass(tut: TutorialState, s: GameState): boolean {
  return s.current === 0 && s.phase === 'act' && (tut.step === 'pass1' || tut.step === 'pass2');
}

const samePick = (a: Pick, b: Pick) => a.region === b.region && a.faction === b.faction;
const chipKey = (p: Pick) => `${p.region}:${p.faction}`;

/** Restricts clickable regions/chips/slots to the guided move for the active tutorial step. */
export function tutorialFilterTargets(
  tut: TutorialState,
  s: GameState,
  sel: { kind: string; a?: Pick | null } | null,
): { regions: Set<number>; chips: Set<string>; slots: Set<number> } {
  const regions = new Set<number>();
  const chips = new Set<string>();
  const slots = new Set<number>();
  if (s.current !== 0 || tut.step === 'done') return { regions, chips, slots };
  switch (tut.step) {
    case 'rally':
      if (sel?.kind === 'rally') regions.add(TUT_R1);
      break;
    case 'summon1':
      if (s.phase === 'summon') chips.add(chipKey(TUT_SUMMON_1));
      break;
    case 'shift':
      if (sel?.kind === 'shift') {
        if (!sel.a) {
          chips.add(chipKey(TUT_SHIFT_A));
          chips.add(chipKey(TUT_SHIFT_B));
        } else if (samePick(sel.a, TUT_SHIFT_A)) {
          chips.add(chipKey(TUT_SHIFT_B));
        } else if (samePick(sel.a, TUT_SHIFT_B)) {
          chips.add(chipKey(TUT_SHIFT_A));
        }
      }
      break;
    case 'summon2':
      if (s.phase === 'summon') chips.add(chipKey(TUT_SUMMON_2));
      break;
  }
  return { regions, chips, slots };
}

/** Which UI regions should show a subtle spotlight ring on the current step. */
export function tutorialFocus(tut: TutorialState, s: GameState, hasSel: boolean): TutorialFocus {
  if (tut.step === 'done') return { track: true, court: true };
  if (s.current !== 0) return {};
  switch (tut.step) {
    case 'rally':
      return hasSel ? { slot: 0 } : { slot: 0, cardKind: 'rally' };
    case 'summon1':
      return { court: true };
    case 'pass1':
      return { slot: 0, pass: true };
    case 'shift':
      return hasSel ? { slot: 1 } : { slot: 1, cardKind: 'shift' };
    case 'summon2':
      return { court: true };
    case 'pass2':
      return { slot: 1, pass: true };
  }
}

/** Localized guidance text shown in the prompt bar for the current tutorial step. */
export function tutorialPrompt(tut: TutorialState, s: GameState, sel: { kind: string; a?: Pick | null } | null): string {
  const r1 = s.map.regions[TUT_R1].name;
  const r2 = s.map.regions[TUT_R2].name;
  const rDonor = s.map.regions[TUT_DONOR].name;
  const fRed = localizeFaction(s, 0);
  const fBlue = localizeFaction(s, 1);
  const fYellow = localizeFaction(s, 2);
  const bot = displayName(s.players[1].name);

  if (tut.step === 'done') {
    return t(
      'A tie adds unrest instead of control. At {limit} unrest, {offshore} invades and most complete sets wins. Otherwise, after all 8 regions, the strongest faction’s court followers win.',
      { limit: UNREST_LIMIT, offshore: localizeOffshore(s.map) },
    );
  }
  if (s.current !== 0) return t('{player} is thinking…', { player: bot });

  switch (tut.step) {
    case 'rally':
      return sel?.kind === 'rally'
        ? t('Place 2 {faction} followers into {region} so {faction} leads 3–2.', { faction: fRed, region: r1 })
        : t('Regions are decided in the order above. #1 ({region}) is next, where {f2} leads 2–1. Play {card} to put {f1} ahead.', {
            region: r1,
            f1: fRed,
            f2: fBlue,
            card: localizeCard(s, { kind: 'rally', faction: 0 }),
          });
    case 'summon1':
      return t('After playing a card, take 1 follower from the board into your court. Take {faction} from {region} (leaving {r1} alone so {faction} keeps its lead).', {
        faction: fRed,
        region: rDonor,
        r1,
      });
    case 'pass1':
      return t('{bot} passed. When every player passes in a row, the next region is decided. Pass now to decide {region} — {faction} leads 3–2.', {
        bot,
        region: r1,
        faction: fRed,
      });
    case 'shift':
      if (sel?.kind !== 'shift') {
        return t('Next up is #2 ({region}), where {f2} leads 2–1. Play {card} to force a tie instead of letting {f2} take it.', {
          region: r2,
          f2: fBlue,
          card: localizeCard(s, { kind: 'shift' }),
        });
      }
      return sel.a
        ? t('Now tap the other highlighted follower to complete the swap.')
        : t('Tap {f1} in {r1} and {f2} in {r2} to swap them, tying {r1} at 2–2.', {
            f1: fYellow,
            r1: r2,
            f2: fRed,
            r2: rDonor,
          });
    case 'summon2':
      return t('Take {faction} from {region} into your court. Holding one of each faction gives you a complete set — handy if unrest triggers an invasion.', {
        faction: fBlue,
        region: rDonor,
      });
    case 'pass2':
      return t('{bot} passed. Pass now to decide {region} — with {f1} and {f2} tied 2–2, neither faction wins.', {
        bot,
        region: r2,
        f1: fRed,
        f2: fBlue,
      });
  }
}
