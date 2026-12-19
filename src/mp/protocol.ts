import type { BotLevel, GameState, Move } from '../engine/types';
import { MAPS } from '../maps';

/** Characters used for short, unambiguous room codes (no 0/O/1/I). */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomRoomCode(length = 4): string {
  let out = '';
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return out;
}

export function normalizeRoomCode(raw: string): string | null {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean.length >= 3 && clean.length <= 12 ? clean : null;
}

export function randomToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export type SeatConfig =
  | { kind: 'human'; name?: string }
  | { kind: 'bot'; level: BotLevel; name?: string };

export interface SeatView {
  kind: 'human' | 'bot';
  name: string;
  claimed: boolean;
  connected: boolean;
  level?: BotLevel;
}

/** JSON-safe representation of GameState (replaces MapDef with map ID and Infinity with null). */
export type SerializedGameState = Omit<GameState, 'map' | 'players'> & {
  map: string;
  players: (Omit<GameState['players'][number], 'emptiedSeq'> & { emptiedSeq: number | null })[];
};

export interface RoomView {
  code: string;
  mapId: string;
  seats: SeatView[];
  state: SerializedGameState | null;
  lastMove: Move | null;
  seq: number;
  mySeat: number | null;
  canStart: boolean;
  /** The Advanced variant is on for this room's games. */
  advanced?: boolean;
  updatedAt: number;
}

export type ClientMsg =
  | { type: 'join'; name: string; token?: string; seat?: number }
  | { type: 'config'; mapId?: string; seats?: SeatConfig[]; advanced?: boolean }
  | { type: 'rename'; name: string }
  | { type: 'start' }
  | { type: 'move'; move: Move }
  | { type: 'rematch' }
  | { type: 'leave' }
  | { type: 'ping' };

export type ServerMsg =
  | { type: 'welcome'; seat: number | null; token: string | null; room: RoomView }
  | { type: 'state'; room: RoomView }
  | { type: 'error'; message: string; code?: ServerErrorCode }
  | { type: 'pong' };

/** Machine-readable error codes (the `message` stays a short English sentence). */
export type ServerErrorCode = 'room_not_found';

/** WebSocket close code sent when the room doesn't exist (never created or expired). */
export const WS_CLOSE_ROOM_NOT_FOUND = 4404;
export const ROOM_NOT_FOUND_MESSAGE = 'Room not found.';

export function serializeState(s: GameState): SerializedGameState {
  return {
    ...s,
    map: s.map.id,
    players: s.players.map((p) => ({
      ...p,
      emptiedSeq: Number.isFinite(p.emptiedSeq) ? p.emptiedSeq : null,
    })),
  };
}

export function deserializeState(raw: SerializedGameState): GameState | null {
  const map = MAPS.find((m) => m.id === raw.map);
  if (!map) return null;
  return {
    ...raw,
    map,
    players: raw.players.map((p) => ({
      ...p,
      emptiedSeq: p.emptiedSeq === null ? Infinity : p.emptiedSeq,
    })),
  };
}
