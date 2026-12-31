// Whose turn it is, and what this browser may do about it.

import { hasPlayable } from '../engine/game';
import type { GameState } from '../engine/types';
import { ROTATE_NOTICE } from './media';
import type { UI } from './state';

export const isPassAndPlay = (s: GameState) => s.players.filter((p) => p.bot === null).length > 1;

/** Seat index controlled/viewed by this browser, or null when spectating an online room. */
export function viewerSeat(ui: UI): number | null {
  if (ui.mp) return ui.mp.room?.mySeat ?? null;
  const s = ui.state;
  if (!s) return 0;
  if (s.players[s.current].bot === null) return s.current;
  const firstHuman = s.players.findIndex((p) => p.bot === null);
  return firstHuman >= 0 ? firstHuman : 0;
}

/**
 * Who would lose if this device forfeited now, or null when it can't. People sharing a device can only forfeit on
 * their own turn.
 */
export function forfeitSeat(ui: UI): number | null {
  const s = ui.state;
  if (!s || s.end || ui.mp || ui.tutorial) return null;
  if (isPassAndPlay(s) && s.players[s.current].bot !== null) return null;
  return viewerSeat(ui);
}

/** Whether the local user can act right now on the active board. */
export function canAct(ui: UI): boolean {
  const s = ui.state;
  if (!s || s.end) return false;
  const seat = viewerSeat(ui);
  if (seat === null || s.current !== seat) return false;
  if (ui.mp) {
    if (ui.mp.status !== 'connected') return false;
    if (ui.mp.pendingSeq !== null && ui.mp.pendingSeq === ui.mp.room?.seq) return false;
  }
  return true;
}

export const AUTO_PASS_MS = 3000;

/** When it's your turn and you have no cards left, passing is the only move: the key names that moment, else ''. */
export function autoPassKey(ui: UI): string {
  const s = ui.state;
  if (!s || ui.tutorial || s.phase !== 'act' || ui.sel || !canAct(ui)) return '';
  if (ui.replayAt !== null || ui.catchupAt !== null || ui.showMenu || ui.showSettings || ui.showRules || ui.confirm) return '';
  if (ui.logOpen || ROTATE_NOTICE.matches || document.hidden) return '';
  if (hasPlayable(s.players[s.current])) return '';
  const key = `${s.current}:${s.log.length}`;
  if (ui.autoPassPausedKey === key) return '';
  return key;
}

/** Seconds left on the auto-pass countdown, as shown on the Pass button. */
export function autoPassLeft(ui: UI): number {
  const left = ui.autoPass && ui.autoPass.key === autoPassKey(ui) ? ui.autoPass.deadline - performance.now() : AUTO_PASS_MS;
  return Math.max(1, Math.ceil(left / 1000));
}
