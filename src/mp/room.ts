import { BOT_LEVELS, EASY, greedyMove, mctsMove, NORMAL } from '../bots/bots';
import { applyMove, createGame, isLegal } from '../engine/game';
import type { BotLevel, GameState, Move } from '../engine/types';
import { MAPS } from '../maps';
import {
  deserializeState,
  randomToken,
  serializeState,
  type RoomView,
  type SeatConfig,
  type SeatView,
  type SerializedGameState,
} from './protocol';

export interface StoredSeat {
  kind: 'human' | 'bot';
  name: string;
  token: string | null;
  connected: boolean;
  level?: BotLevel;
}

export interface RoomData {
  code: string;
  mapId: string;
  seats: StoredSeat[];
  state: SerializedGameState | null;
  lastMove: Move | null;
  seq: number;
  startPlayer: number;
  updatedAt: number;
}

const MAX_NAME = 20;
const cleanName = (raw: string | undefined, fallback: string) => (raw ?? '').trim().slice(0, MAX_NAME) || fallback;
const cleanHumanName = (raw: string | undefined, fallback: string) => {
  const trimmed = (raw ?? '').trim().slice(0, MAX_NAME);
  return !trimmed || trimmed.toLowerCase() === 'you' ? fallback : trimmed;
};

function uniqueSeatName(room: RoomData, seatIndex: number, raw: string | undefined): string {
  const base = cleanHumanName(raw, `Player ${seatIndex + 1}`);
  const taken = new Set(
    room.seats
      .filter((s, i) => i !== seatIndex && (s.kind === 'bot' || s.token !== null))
      .map((s) => s.name.toLowerCase()),
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n <= 9; n++) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, MAX_NAME - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `Player ${seatIndex + 1}`;
}

function makeSeat(cfg: SeatConfig, index: number): StoredSeat {
  if (cfg.kind === 'bot') {
    const label = BOT_LEVELS.find((b) => b.id === cfg.level)?.label ?? 'Normal';
    return {
      kind: 'bot',
      name: cleanName(cfg.name, `Bot ${index} (${label})`),
      token: null,
      connected: true,
      level: cfg.level,
    };
  }
  return {
    kind: 'human',
    name: cleanHumanName(cfg.name, `Player ${index + 1}`),
    token: null,
    connected: false,
  };
}

export function createRoom(code: string, mapId = MAPS[0].id, seats?: SeatConfig[]): RoomData {
  const validMap = MAPS.some((m) => m.id === mapId) ? mapId : MAPS[0].id;
  const spec: SeatConfig[] =
    seats && seats.length >= 2 && seats.length <= 3
      ? seats
      : [{ kind: 'human' }, { kind: 'human' }];
  return {
    code,
    mapId: validMap,
    seats: spec.map((s, i) => makeSeat(s, i)),
    state: null,
    lastMove: null,
    seq: 0,
    startPlayer: 0,
    updatedAt: Date.now(),
  };
}

export function canStartRoom(room: RoomData): boolean {
  if (room.state !== null) return false;
  if (room.seats.length < 2 || room.seats.length > 3) return false;
  return room.seats.every((s) => s.kind === 'bot' || s.token !== null);
}

/**
 * Joins a human client to a room:
 * 1. If `token` matches an existing seat, reclaims that seat (reconnect / async return).
 * 2. Otherwise, if in lobby (or an open human seat exists), claims the requested or first open seat.
 * 3. Otherwise joins as a spectator (`seat: null`).
 */
export function joinSeat(
  room: RoomData,
  opts: { name: string; token?: string; seat?: number },
): { seat: number | null; token: string | null } {
  if (opts.token) {
    const existing = room.seats.findIndex((s) => s.kind === 'human' && s.token === opts.token);
    if (existing >= 0) {
      room.seats[existing].connected = true;
      if (!room.state && opts.name.trim()) room.seats[existing].name = uniqueSeatName(room, existing, opts.name);
      room.updatedAt = Date.now();
      return { seat: existing, token: room.seats[existing].token };
    }
  }
  if (!room.state) {
    const preferred =
      opts.seat !== undefined && room.seats[opts.seat]?.kind === 'human' && !room.seats[opts.seat].token
        ? opts.seat
        : room.seats.findIndex((s) => s.kind === 'human' && !s.token);
    if (preferred >= 0) {
      const token = randomToken();
      room.seats[preferred].token = token;
      room.seats[preferred].name = uniqueSeatName(room, preferred, opts.name);
      room.seats[preferred].connected = true;
      room.seq++;
      room.updatedAt = Date.now();
      return { seat: preferred, token };
    }
  }
  return { seat: null, token: null };
}

export function setSeatConnected(room: RoomData, seat: number | null, connected: boolean): boolean {
  if (seat === null || !room.seats[seat] || room.seats[seat].kind !== 'human') return false;
  if (room.seats[seat].connected === connected) return false;
  room.seats[seat].connected = connected;
  room.updatedAt = Date.now();
  return true;
}

export function leaveSeat(room: RoomData, seat: number | null): string | null {
  if (seat === null || !room.seats[seat] || room.seats[seat].kind !== 'human') return 'Not seated.';
  if (room.state) return 'Cannot leave a seat once the game has started.';
  if (seat === 0) return 'The host cannot vacate seat 1.';
  room.seats[seat].token = null;
  room.seats[seat].connected = false;
  room.seats[seat].name = `Player ${seat + 1}`;
  room.seq++;
  room.updatedAt = Date.now();
  return null;
}

export function renameSeat(room: RoomData, seat: number | null, name: string): string | null {
  if (seat === null || !room.seats[seat] || room.seats[seat].kind !== 'human') return 'Not seated.';
  if (room.state) return 'Cannot rename after the game starts.';
  room.seats[seat].name = uniqueSeatName(room, seat, name);
  room.seq++;
  room.updatedAt = Date.now();
  return null;
}

export function updateConfig(
  room: RoomData,
  seat: number | null,
  patch: { mapId?: string; seats?: SeatConfig[] },
): string | null {
  if (seat !== 0) return 'Only the host can change room settings.';
  if (room.state) return 'Cannot change settings after the game starts.';
  if (patch.mapId !== undefined) {
    if (!MAPS.some((m) => m.id === patch.mapId)) return `Unknown map: ${patch.mapId}`;
    room.mapId = patch.mapId;
  }
  if (patch.seats !== undefined) {
    if (patch.seats.length < 2 || patch.seats.length > 3) return 'Games require 2 or 3 players.';
    if (patch.seats[0].kind !== 'human') return 'Seat 1 must remain human (host).';
    room.seats = patch.seats.map((cfg, i) => {
      const prev = room.seats[i];
      if (cfg.kind === 'human' && prev?.kind === 'human') {
        return { ...prev, name: cfg.name ? cleanName(cfg.name, prev.name) : prev.name };
      }
      return makeSeat(cfg, i);
    });
  }
  room.seq++;
  room.updatedAt = Date.now();
  return null;
}

function startFreshGame(room: RoomData): string | null {
  const map = MAPS.find((m) => m.id === room.mapId);
  if (!map) return `Unknown map: ${room.mapId}`;
  const players = room.seats.map((s) => ({
    name: s.name,
    bot: s.kind === 'bot' ? (s.level ?? 'normal') : null,
  }));
  const startPlayer = room.startPlayer % players.length;
  const state = createGame(map, { players, startPlayer });
  room.state = serializeState(state);
  room.lastMove = null;
  room.seq++;
  room.updatedAt = Date.now();
  return null;
}

export function startRoomGame(room: RoomData, seat: number | null): string | null {
  if (seat !== 0) return 'Only the host can start the game.';
  if (room.state) return 'Game has already started.';
  if (!canStartRoom(room)) return 'Waiting for all human seats to be filled.';
  return startFreshGame(room);
}

export function rematchRoomGame(room: RoomData, seat: number | null): string | null {
  if (seat === null) return 'Only seated players can start a rematch.';
  if (!room.state || !room.state.end) return 'Game is not finished yet.';
  room.startPlayer = (room.startPlayer + 1) % room.seats.length;
  return startFreshGame(room);
}

export function applyRoomMove(room: RoomData, seat: number | null, move: Move): string | null {
  if (!room.state) return 'Game has not started yet.';
  const state = deserializeState(room.state);
  if (!state) return 'Invalid game state.';
  if (state.end) return 'Game is already over.';
  if (seat === null || state.current !== seat) return 'Not your turn.';
  if (!isLegal(state, move)) return 'Illegal move.';
  const next = applyMove(state, move);
  room.state = serializeState(next);
  room.lastMove = move;
  room.seq++;
  room.updatedAt = Date.now();
  return null;
}

export function needsBotMove(room: RoomData): boolean {
  if (!room.state || room.state.end) return false;
  return room.state.players[room.state.current]?.bot !== null;
}

/** Computes a bot move with a Cloudflare-Workers-safe MCTS budget for Hard bots. */
function chooseRoomBotMove(s: GameState, level: BotLevel, hardBudgetMs: number): Move {
  switch (level) {
    case 'easy':
      return greedyMove(s, EASY.noise, EASY.hold);
    case 'normal':
      return greedyMove(s, NORMAL.noise);
    case 'hard':
      return mctsMove(s, hardBudgetMs);
  }
}

export function stepRoomBot(room: RoomData, hardBudgetMs = 250): Move | null {
  if (!room.state || room.state.end) return null;
  const state = deserializeState(room.state);
  if (!state || state.end) return null;
  const level = state.players[state.current].bot;
  if (!level) return null;
  const move = chooseRoomBotMove(state, level, hardBudgetMs);
  const next = applyMove(state, move);
  room.state = serializeState(next);
  room.lastMove = move;
  room.seq++;
  room.updatedAt = Date.now();
  return move;
}

export function toRoomView(room: RoomData, mySeat: number | null): RoomView {
  const seats: SeatView[] = room.seats.map((s) => ({
    kind: s.kind,
    name: s.name,
    claimed: s.kind === 'bot' || s.token !== null,
    connected: s.connected,
    ...(s.level ? { level: s.level } : {}),
  }));
  return {
    code: room.code,
    mapId: room.mapId,
    seats,
    state: room.state,
    lastMove: room.lastMove,
    seq: room.seq,
    mySeat,
    canStart: canStartRoom(room),
    updatedAt: room.updatedAt,
  };
}
