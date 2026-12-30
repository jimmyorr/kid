import type { GameState } from '../engine/types';
import { getLang } from '../i18n';
import { isApp, logAppEvent } from './native';

export const GA_MEASUREMENT_ID = 'G-6RNVL7JZVJ';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

let gameStartedAt: number | null = null;
let analyticsInitialized = false;

function isLiveHost(): boolean {
  // The app counts through Firebase instead (trackEvent), so the website's script stays out of it.
  if (isApp()) return false;
  if (typeof location === 'undefined') return false;
  return !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1|)$/.test(location.hostname);
}

/** The page's address as analytics may see it: an online room's address holds the code that lets people in. */
export function addressWithoutRoom(href: string): string {
  const url = new URL(href);
  url.searchParams.delete('room');
  url.hash = '';
  return url.toString();
}

/** Lazily loads GA4 on live hosts once online so flaky/offline PWA startup is never delayed. */
export function initAnalytics(): void {
  if (analyticsInitialized || typeof window === 'undefined' || typeof document === 'undefined' || !isLiveHost()) return;
  analyticsInitialized = true;
  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== 'function') {
    // Google's script only reads commands pushed as the `arguments` object and ignores plain arrays.
    window.gtag = function gtag() {
      window.dataLayer!.push(arguments);
    };
  }
  window.gtag('js', new Date());
  window.gtag('config', GA_MEASUREMENT_ID, { page_location: addressWithoutRoom(location.href) });

  const loadScript = () => {
    if (document.querySelector('script[data-kid-ga]')) return;
    const s = document.createElement('script');
    s.async = true;
    s.dataset.kidGa = '1';
    s.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
    s.onerror = () => s.remove();
    document.head.appendChild(s);
  };

  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    loadScript();
  } else {
    window.addEventListener('online', loadScript, { once: true });
  }
}

/**
 * Sends a GA4 custom event: through gtag on live hosts, through Firebase in the iOS app. Silently no-ops
 * locally, in tests, or when blocked. Never send names players type or room codes: the privacy policy says we don't.
 */
export function trackEvent(name: string, params: Record<string, string | number | boolean> = {}): void {
  if (isApp()) {
    // gtag turns true into "true" but Firebase turns it into 1, so spell it out for both to match in reports.
    logAppEvent(
      name,
      Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'boolean' ? String(v) : v])),
    );
    return;
  }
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

export function trackSetting(setting: 'language' | 'theme' | 'hints' | 'schematic' | 'sound' | 'advanced', value: string | boolean): void {
  trackEvent('settings_change', {
    setting,
    setting_value: String(value),
  });
}

export function trackRulesOpen(inGame: boolean): void {
  trackEvent('rules_open', { in_game: inGame });
}
