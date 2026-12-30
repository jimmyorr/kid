import { BOT_LEVELS } from '../bots/bots';
import type { BotLevel } from '../engine/types';
import { MAPS } from '../maps';
import { PALETTES } from '../maps/palettes';
import { normalizeRoomCode } from '../mp/protocol';

export type Theme = 'system' | 'light' | 'dark';
export type OpponentKind = BotLevel | 'human';
export type Mode = 'solo' | 'pnp' | 'online';

export const THEMES: { id: Theme; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

export const OPPONENT_KINDS: { id: OpponentKind; label: string }[] = [
  ...BOT_LEVELS,
  { id: 'human', label: 'Human' },
];

export interface Setup {
  mapId: string;
  /** Region fill palette. Older saves don't have one. */
  palette?: string;
  /** Color theme. Missing means follow the system setting. */
  theme?: Theme;
  /** Draw the board as a schematic (equal tiles and links) instead of the real map. */
  schematic?: boolean;
  /** Play subtle Web Audio sound effects. On unless turned off. */
  sound?: boolean;
  /** Play the Advanced variant (3 secret Advanced cards replace the Rally cards). Off unless turned on. */
  advanced?: boolean;
  name: string;
  /** Who plays. Missing means solo. */
  mode?: Mode;
  /** One entry per opponent, in every mode, so its length sets the player count. The levels are for solo games. */
  bots: OpponentKind[];
  /** Optional custom names for the solo bots (blank falls back to default label). */
  botNames?: string[];
  /** Who takes the third seat when seat 2 is a person (Pass & play and Online). Missing means a person. */
  third?: OpponentKind;
  /** Optional custom names for seats 2 and 3 in those modes. */
  guestNames?: string[];
}

/** The opponents to seat in a mode, in order. */
export function opponents(s: Setup, mode: Mode = s.mode ?? 'solo'): { kind: OpponentKind; name: string }[] {
  if (mode === 'solo') return s.bots.map((b, i) => ({ kind: b === 'human' ? 'normal' : b, name: (s.botNames?.[i] ?? '').trim() }));
  const kinds: OpponentKind[] = ['human', s.third ?? 'human'];
  return kinds.slice(0, s.bots.length).map((kind, i) => ({ kind, name: (s.guestNames?.[i] ?? '').trim() }));
}

/** Setup links and older saves list people among the bots (`bots=hard,human`). That is Pass & play now, with the people first. */
function peopleToSeats(s: Setup, names?: string[]): Setup {
  if (!s.bots.includes('human')) return s;
  const seats = s.bots.map((kind, i) => ({ kind, name: names?.[i] ?? '' })).sort((a, b) => Number(b.kind === 'human') - Number(a.kind === 'human'));
  return {
    ...s,
    mode: 'pnp',
    bots: s.bots.map((b) => (b === 'human' ? 'normal' : b)),
    ...(seats[1] ? { third: seats[1].kind } : {}),
    ...(names ? { guestNames: seats.map((x) => x.name) } : {}),
  };
}

/** Puts a setup link's choices on top of the current setup. */
export function withSetupUrl(base: Setup, url: Partial<Setup> | null): Setup {
  if (!url) return base;
  return peopleToSeats({ ...base, ...url, ...(url.bots ? { mode: 'solo' as const } : {}) }, url.botNames);
}

const VALID_OPPONENTS = new Set<string>(OPPONENT_KINDS.map((b) => b.id));
const VALID_THEMES = new Set<string>(THEMES.map((t) => t.id));
const VALID_PALETTES = new Set<string>(PALETTES.map((p) => p.id));
// `server` is listed so stripSetupUrl scrubs it from the address bar; it is never read as a setup value.
const SETUP_KEYS = new Set(['map', 'name', 'bots', 'bot', 'botnames', 'palette', 'colors', 'theme', 'schematic', 'sound', 'advanced', 'server']);
const VALID_MODES = new Set<string>(['solo', 'pnp', 'online']);
const MAX_NAME = 20;
const MAX_BOTS = 2;

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_]+/g, '-');

function matchMapId(raw: string): string | null {
  const q = norm(raw);
  if (!q) return null;
  const hit = MAPS.find((m) => m.id === q || norm(m.name) === q);
  return hit ? hit.id : null;
}

function parseBool(raw: string): boolean | null {
  const v = raw.trim().toLowerCase();
  if (v === '' || v === '1' || v === 'on' || v === 'true' || v === 'yes') return true;
  if (v === '0' || v === 'off' || v === 'false' || v === 'no') return false;
  return null;
}

function parseParams(qs: string, out: Partial<Setup>, bots: OpponentKind[]) {
  if (!qs) return;
  for (const [rawKey, rawVal] of new URLSearchParams(qs)) {
    const key = rawKey.trim().toLowerCase();
    const val = rawVal.trim();
    if (!key) continue;
    // Bare map slug shorthand, e.g. #manhattan or #japan&bots=hard
    if (val === '' && !SETUP_KEYS.has(key)) {
      const mapId = matchMapId(key);
      if (mapId) out.mapId = mapId;
      continue;
    }
    switch (key) {
      case 'map': {
        const mapId = matchMapId(val);
        if (mapId) out.mapId = mapId;
        break;
      }
      case 'name': {
        const name = val.slice(0, MAX_NAME);
        if (name) out.name = name;
        break;
      }
      case 'bots':
      case 'bot': {
        for (const part of val.split(',')) {
          const b = part.trim().toLowerCase();
          if (VALID_OPPONENTS.has(b) && bots.length < MAX_BOTS) bots.push(b as OpponentKind);
        }
        break;
      }
      case 'botnames': {
        const names = val
          .split(',')
          .slice(0, MAX_BOTS)
          .map((s) => s.trim().slice(0, MAX_NAME));
        if (names.some(Boolean)) out.botNames = names;
        break;
      }
      case 'palette':
      case 'colors': {
        const p = val.toLowerCase();
        if (VALID_PALETTES.has(p)) out.palette = p;
        break;
      }
      case 'theme': {
        const t = val.toLowerCase();
        if (VALID_THEMES.has(t)) out.theme = t as Theme;
        break;
      }
      case 'schematic': {
        const b = parseBool(val);
        if (b !== null) out.schematic = b;
        break;
      }
      case 'sound': {
        const b = parseBool(val);
        if (b !== null) out.sound = b;
        break;
      }
      case 'advanced': {
        const b = parseBool(val);
        if (b !== null) out.advanced = b;
        break;
      }
    }
  }
}

/**
 * Reads new-game setup overrides from the URL hash and/or query string.
 * Supports bare map anchors (`#manhattan`, `#japan&bots=hard,hard`) as well as
 * key-value pairs in the hash or query string (`#map=manhattan&bots=hard`,
 * `?map=japan&name=Jimmy&palette=vintage&theme=dark&schematic=on`).
 * Hash values take precedence over query string values.
 * Returns null when no recognized setup parameters are present.
 */
export function parseSetupUrl(hash: string, search = ''): Partial<Setup> | null {
  const out: Partial<Setup> = {};
  const queryBots: OpponentKind[] = [];
  const hashBots: OpponentKind[] = [];
  parseParams(search.replace(/^\?/, ''), out, queryBots);
  parseParams(hash.replace(/^[#/?]+/, ''), out, hashBots);
  if (hashBots.length) out.bots = hashBots;
  else if (queryBots.length) out.bots = queryBots;
  return Object.keys(out).length ? out : null;
}

/** Hostnames of a local dev server, the only place a `server=` multiplayer override is honored. */
export function isLocalDevHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

/**
 * Extracts an online room invite (`?room=ABCD` or `#room=ABCD`). A `server` override is only returned when
 * `hostname` is a local dev host: on the real site an invite link must never point players at another server.
 */
export function parseRoomLink(hash: string, search = '', hostname = ''): { room: string; server?: string } | null {
  const q = new URLSearchParams(search.replace(/^\?/, ''));
  const h = new URLSearchParams(hash.replace(/^[#/?]+/, ''));
  const rawRoom = h.get('room') ?? q.get('room') ?? '';
  const room = normalizeRoomCode(rawRoom);
  if (!room) return null;
  const server = isLocalDevHost(hostname) ? (h.get('server') ?? q.get('server') ?? '').trim() : '';
  return server ? { room, server } : { room };
}

/**
 * Validates a setup saved in localStorage by any earlier version, dropping unknown or invalid fields
 * (including the retired `mpServer` override) and falling back to defaults. Returns null if unusable.
 */
export function sanitizeSetup(raw: unknown): Setup | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const mapId = typeof r.mapId === 'string' && MAPS.some((m) => m.id === r.mapId) ? r.mapId : MAPS[0].id;
  const name = typeof r.name === 'string' ? r.name.slice(0, MAX_NAME) : '';
  let bots = Array.isArray(r.bots)
    ? r.bots.filter((b): b is OpponentKind => typeof b === 'string' && VALID_OPPONENTS.has(b)).slice(0, MAX_BOTS)
    : [];
  if (!bots.length) bots = ['normal', 'normal'];
  const out: Setup = { mapId, name, bots };
  for (const key of ['botNames', 'guestNames'] as const) {
    const names = r[key];
    if (Array.isArray(names)) out[key] = names.slice(0, MAX_BOTS).map((n) => (typeof n === 'string' ? n.slice(0, MAX_NAME) : ''));
  }
  if (typeof r.mode === 'string' && VALID_MODES.has(r.mode)) out.mode = r.mode as Mode;
  if (typeof r.third === 'string' && VALID_OPPONENTS.has(r.third)) out.third = r.third as OpponentKind;
  if (typeof r.palette === 'string' && VALID_PALETTES.has(r.palette)) out.palette = r.palette;
  if (typeof r.theme === 'string' && VALID_THEMES.has(r.theme)) out.theme = r.theme as Theme;
  if (typeof r.schematic === 'boolean') out.schematic = r.schematic;
  if (typeof r.sound === 'boolean') out.sound = r.sound;
  if (typeof r.advanced === 'boolean') out.advanced = r.advanced;
  if (!out.bots.includes('human')) return out;
  const { botNames, ...rest } = out;
  return peopleToSeats(rest, botNames);
}

/**
 * Strips recognized setup params from `search` and `hash` (called once a game starts,
 * so refreshing mid-game resumes the saved game instead of reopening the setup screen).
 */
export function stripSetupUrl(pathname: string, search: string, hash: string): string {
  const keptSearch = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search.replace(/^\?/, ''))) {
    const key = k.trim().toLowerCase();
    if (!SETUP_KEYS.has(key) && !(v.trim() === '' && matchMapId(key))) keptSearch.append(k, v);
  }
  const qs = keptSearch.toString();
  const hashHasSetup = parseSetupUrl(hash) !== null;
  return pathname + (qs ? `?${qs}` : '') + (hashHasSetup ? '' : hash);
}
