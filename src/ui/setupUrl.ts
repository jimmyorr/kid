import { BOT_LEVELS } from '../bots/bots';
import type { BotLevel } from '../engine/types';
import { MAPS } from '../maps';
import { PALETTES } from '../maps/palettes';
import { normalizeRoomCode } from '../mp/protocol';

export type Theme = 'system' | 'light' | 'dark';
export type OpponentKind = BotLevel | 'human';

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
  /** Show the standings panel and forecast badges. Off unless turned on. */
  hints?: boolean;
  /** Draw the board as a schematic (equal tiles and links) instead of the real map. */
  schematic?: boolean;
  /** Play subtle Web Audio sound effects. On unless turned off. */
  sound?: boolean;
  /** Optional Cloudflare Worker URL for online multiplayer rooms. */
  mpServer?: string;
  name: string;
  bots: OpponentKind[];
  /** Optional custom names for each opponent slot (blank falls back to default label). */
  botNames?: string[];
}

const VALID_OPPONENTS = new Set<string>(OPPONENT_KINDS.map((b) => b.id));
const VALID_THEMES = new Set<string>(THEMES.map((t) => t.id));
const VALID_PALETTES = new Set<string>(PALETTES.map((p) => p.id));
const SETUP_KEYS = new Set(['map', 'name', 'bots', 'bot', 'botnames', 'palette', 'colors', 'theme', 'hints', 'schematic', 'sound', 'server']);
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
      case 'hints': {
        const b = parseBool(val);
        if (b !== null) out.hints = b;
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
      case 'server': {
        if (val) out.mpServer = val;
        break;
      }
    }
  }
}

/**
 * Reads new-game setup overrides from the URL hash and/or query string.
 * Supports bare map anchors (`#manhattan`, `#japan&bots=hard,hard`) as well as
 * key-value pairs in the hash or query string (`#map=manhattan&bots=hard`,
 * `?map=japan&name=Jimmy&palette=vintage&theme=dark&hints=on&schematic=on`).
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

/** Extracts an online room invite (`?room=ABCD` or `#room=ABCD`) and optional `server` URL. */
export function parseRoomLink(hash: string, search = ''): { room: string; server?: string } | null {
  const q = new URLSearchParams(search.replace(/^\?/, ''));
  const h = new URLSearchParams(hash.replace(/^[#/?]+/, ''));
  const rawRoom = h.get('room') ?? q.get('room') ?? '';
  const room = normalizeRoomCode(rawRoom);
  if (!room) return null;
  const server = (h.get('server') ?? q.get('server') ?? '').trim() || undefined;
  return server ? { room, server } : { room };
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
