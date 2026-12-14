import type { GameState } from '../engine/types';
import { getLang } from '../i18n';

export const GA_MEASUREMENT_ID = 'G-6RNVL7JZVJ';

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

let gameStartedAt: number | null = null;

function isLiveHost(): boolean {
  if (typeof location === 'undefined') return false;
  return !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|)$/.test(location.hostname);
}

/** Sends a GA4 custom event on live hosts; silently no-ops locally, in tests, or when blocked. */
export function trackEvent(name: string, params: Record<string, string | number | boolean> = {}): void {
  if (typeof window === 'undefined' || typeof window.gtag !== 'function' || !isLiveHost()) return;
  try {
    window.gtag('event', name, params);
  } catch {
    /* ignore analytics errors */
  }
}

export function trackGameStart(s: GameState, mode: 'local' | 'online'): void {
  gameStartedAt = Date.now();
  const bots = s.players
    .filter((p) => p.bot !== null)
    .map((p) => p.bot)
    .join(',');
  trackEvent('game_start', {
    map_id: s.map.id,
    mode,
    player_count: s.players.length,
    bots: bots || 'none',
    lang: getLang(),
  });
}

export function trackGameEnd(s: GameState, mode: 'local' | 'online', viewerSeat: number | null): void {
  if (!s.end) return;
  const durationSec = gameStartedAt !== null ? Math.max(0, Math.round((Date.now() - gameStartedAt) / 1000)) : 0;
  gameStartedAt = null;
  const humanWon =
    viewerSeat !== null ? s.end.winners.includes(viewerSeat) : s.end.winners.some((w) => s.players[w]?.bot === null);
  trackEvent('game_end', {
    map_id: s.map.id,
    mode,
    player_count: s.players.length,
    end_kind: s.end.kind,
    human_won: humanWon,
    showdowns: s.showdowns.length,
    unrest: s.unrest,
    duration_sec: durationSec,
    lang: getLang(),
  });
}

export function trackMultiplayer(action: 'create' | 'join' | 'rematch' | 'invite_copy', mapId?: string): void {
  trackEvent('multiplayer_room', {
    action,
    ...(mapId ? { map_id: mapId } : {}),
  });
}

export function trackSetting(setting: 'language' | 'theme' | 'hints' | 'schematic' | 'sound', value: string | boolean): void {
  trackEvent('settings_change', {
    setting,
    setting_value: String(value),
  });
}

export function trackRulesOpen(inGame: boolean): void {
  trackEvent('rules_open', { in_game: inGame });
}
