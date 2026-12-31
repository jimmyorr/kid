import type { BotLevel, GameState, MapDef } from '../engine/types';
import { mapTitle } from '../i18n/format';
import { t } from '../i18n';
import { MAPS } from '../maps';
import { WEB_URL } from './native';

export interface DailySpec {
  dateKey: string;
  seed: number;
  map: MapDef;
  bots: BotLevel[];
  startPlayer: number;
}

export interface DailyRecord {
  results: Record<string, 'win' | 'loss'>;
  streak: number;
  lastWinDate: string | null;
}

const DAILY_KEY = 'kid.daily.v1';
const DAILY_URL = `${WEB_URL}#daily`;

/** Local calendar date key in YYYY-MM-DD format. */
export function todayKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function hashString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic daily board setup derived solely from the calendar date key. */
export function dailySpec(dateKey: string): DailySpec {
  const seed = hashString(`kid-daily:${dateKey}`);
  const map = MAPS[seed % MAPS.length];
  const threePlayer = ((seed >>> 8) & 1) === 1;
  const bots: BotLevel[] = threePlayer ? ['hard', 'hard'] : ['hard'];
  const startPlayer = (seed >>> 16) % (bots.length + 1);
  return { dateKey, seed, map, bots, startPlayer };
}

function prevDayKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  return dt.toISOString().slice(0, 10);
}

export function loadDailyRecord(): DailyRecord {
  try {
    const raw = JSON.parse(localStorage.getItem(DAILY_KEY) ?? 'null') as DailyRecord | null;
    if (raw && typeof raw === 'object' && raw.results) return raw;
  } catch {
    /* ignore */
  }
  return { results: {}, streak: 0, lastWinDate: null };
}

export function recordDailyResult(dateKey: string, won: boolean): DailyRecord {
  const rec = loadDailyRecord();
  // First completed attempt of the day sets the daily record.
  if (rec.results[dateKey]) return rec;
  rec.results[dateKey] = won ? 'win' : 'loss';
  if (won) {
    rec.streak = rec.lastWinDate === prevDayKey(dateKey) ? rec.streak + 1 : 1;
    rec.lastWinDate = dateKey;
  } else {
    rec.streak = 0;
  }
  try {
    localStorage.setItem(DAILY_KEY, JSON.stringify(rec));
  } catch {
    /* storage unavailable */
  }
  return rec;
}

const FACTION_EMOJI = ['🟥', '🟦', '🟨'];

/** Builds a spoiler-free shareable emoji summary of a completed Daily Challenge. */
export function dailyShareText(spec: DailySpec, state: GameState, humanSeat = 0): string {
  const end = state.end;
  const won = !!end && end.winners.includes(humanSeat);
  const shared = !!end && won && end.winners.length > 1;
  const endKind = end ? { invasion: t('invasion'), crowning: t('crowning'), forfeit: t('forfeit') }[end.kind] : '';
  const outcome = !end
    ? t('In progress')
    : won
      ? shared
        ? t('Shared win ({kind})', { kind: endKind })
        : t('Won by {kind}', { kind: endKind })
      : t('Lost ({kind})', { kind: endKind });
  const cardsLeft = state.players[humanSeat]?.hand.length ?? 0;
  const cardsLabel = cardsLeft === 1
    ? t('{n} card left', { n: cardsLeft })
    : t('{n} cards left', { n: cardsLeft });
  const strip = state.order
    .map((o) => {
      if (!o.resolved) return '⬜';
      const marker = state.regions[o.region].marker;
      return marker === 'unrest' ? '⬛' : marker === null ? '⬜' : FACTION_EMOJI[marker] ?? '⬜';
    })
    .join('');
  return `${mapTitle(spec.map)} — ${t('Daily {date}', { date: spec.dateKey })}\n${outcome} · ${cardsLabel}\n${strip}\n${DAILY_URL}`;
}
