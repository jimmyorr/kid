// Saved preferences and the saved local game.

import type { GameState } from '../engine/types';
import { MAPS } from '../maps';
import { sanitizeSetup, type Setup } from './setupUrl';
import type { UI } from './state';

const SAVE_KEY = 'kid.save.v1';
const SETUP_KEY = 'kid.setup.v1';

/** Saves preferences only. The saved game is separate, so changing a setting anywhere can never touch it. */
export function saveSetup(ui: UI) {
  try {
    localStorage.setItem(SETUP_KEY, JSON.stringify(ui.setup));
  } catch {
    /* storage unavailable */
  }
}

/**
 * Saves the local game, or clears it when there is none. Online rooms and the tutorial never replace it.
 * `left` marks a game the player left from the menu: it waits on the setup screen instead of opening by itself.
 */
export function saveGame(ui: UI, left = false) {
  if (ui.mp || ui.tutorial) return;
  try {
    if (ui.state) localStorage.setItem(SAVE_KEY, JSON.stringify({ ...ui.state, map: ui.state.map.id, dailyDate: ui.dailyDate, ...(left ? { left } : {}) }));
    else localStorage.removeItem(SAVE_KEY);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Reads saved preferences and the saved game separately, so a corrupt or outdated game save never costs the
 * player their preferences (and vice versa).
 */
export function load(): { state: GameState | null; setup: Setup | null; dailyDate: string | null; left: boolean } {
  let setup: Setup | null = null;
  try {
    const rawSetup: unknown = JSON.parse(localStorage.getItem(SETUP_KEY) ?? 'null');
    setup = sanitizeSetup(rawSetup);
    // Heal setups saved while a `?server=` link could still redirect the multiplayer server.
    if (rawSetup && typeof rawSetup === 'object' && 'mpServer' in rawSetup) {
      if (setup) localStorage.setItem(SETUP_KEY, JSON.stringify(setup));
      else localStorage.removeItem(SETUP_KEY);
    }
  } catch {
    setup = null;
  }
  try {
    const restored = restoreSave(JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null'));
    return { setup, state: restored?.state ?? null, dailyDate: restored?.dailyDate ?? null, left: restored?.left ?? false };
  } catch {
    return { setup, state: null, dailyDate: null, left: false };
  }
}

/** The unfinished local game waiting to be resumed, if any. */
export function unfinishedGame(): GameState | null {
  const { state } = load();
  return state && !state.end ? state : null;
}

/** Rebuilds a saved game, upgrading older save shapes; returns null if the save is unusable. */
function restoreSave(raw: unknown): { state: GameState; dailyDate: string | null; left: boolean } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;
  const map = MAPS.find((m) => m.id === r.map);
  if (!map) return null;
  if (!Array.isArray(r.players) || r.players.length < 2 || r.players.length > 3) return null;
  if (!Array.isArray(r.regions) || r.regions.length !== map.regions.length) return null;
  if (!Array.isArray(r.order) || !Array.isArray(r.log) || typeof r.current !== 'number' || !r.players[r.current]) return null;
  for (const p of r.players) {
    if (!p || typeof p !== 'object' || !Array.isArray(p.hand) || !Array.isArray(p.court)) return null;
  }
  if (r.end) {
    // Saves from before shared wins carry a single `winner`.
    if (!Array.isArray(r.end.winners)) r.end.winners = typeof r.end.winner === 'number' ? [r.end.winner] : [];
    delete r.end.winner;
    if (!r.end.winners.length || r.end.winners.some((w: unknown) => typeof w !== 'number' || !r.players[w])) return null;
  }
  const dailyDate = typeof r.dailyDate === 'string' ? r.dailyDate : null;
  const left = r.left === true;
  delete r.dailyDate;
  delete r.left;
  return { state: { ...r, map } as GameState, dailyDate, left };
}
