import { determinize, EASY, greedyMove, mctsMove, NORMAL } from '../bots/bots';
import { applyMove, createGame, findLegalMove, summonMoves } from '../engine/game';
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
  /** Play the Advanced variant. Missing in rooms made before it existed. */
  advanced?: boolean;
}

/** Rooms with no messages or moves for this long are deleted (their code becomes reusable). */
export const IDLE_TTL_MS = 48 * 60 * 60 * 1000;
/**
 * Search size for online Hard bots. The clock doesn't advance during a turn on Cloudflare, so this, not a time
 * budget, is what keeps a turn far below the 30-second CPU limit.
 */
export const ROOM_HARD_ITERS = 80;
const ROOM_HARD_BUDGET_MS = 1000;

const MAX_NAME = 20;
const asName = (raw: unknown) => (typeof raw === 'string' ? raw.trim().slice(0, MAX_NAME) : '');
const cleanName = (raw: unknown, fallback: string) => asName(raw) || fallback;
const cleanHumanName = (raw: unknown, fallback: string) => {
  const trimmed = asName(raw);
  return !trimmed || trimmed.toLowerCase() === 'you' ? fallback : trimmed;
};

export const BOT_LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard'];
export const isBotLevel = (x: unknown): x is BotLevel => typeof x === 'string' && (BOT_LEVELS as readonly string[]).includes(x);
const isMapId = (x: unknown): x is string => typeof x === 'string' && MAPS.some((m) => m.id === x);

/**
 * Validates an untrusted seat list (room creation body or host `config` message).
 * Returns an error message, or null if it is a usable 2–3 seat list with a human host in seat 1.
 */
export function validateSeatConfigs(seats: unknown): string | null {
  if (!Array.isArray(seats)) return 'Invalid seats.';
  if (seats.length < 2 || seats.length > 3) return 'Games require 2 or 3 players.';
  for (const s of seats) {
    if (typeof s !== 'object' || s === null) return 'Invalid seats.';
    const cfg = s as Record<string, unknown>;
    if (cfg.kind !== 'human' && cfg.kind !== 'bot') return 'Invalid seats.';
    if (cfg.name !== undefined && cfg.name !== null && typeof cfg.name !== 'string') return 'Invalid seats.';
    if (cfg.kind === 'bot' && !isBotLevel(cfg.level)) return 'Invalid bot level.';
  }
  if ((seats[0] as SeatConfig).kind !== 'human') return 'Seat 1 must remain human (host).';
  return null;
}

/** Validates an untrusted room-creation body: `{ mapId?, seats? }`. Returns an error message or null. */
export function validateCreateBody(body: unknown): string | null {
  if (body === null || body === undefined) return null;
  if (typeof body !== 'object' || Array.isArray(body)) return 'Invalid request body.';
  const b = body as Record<string, unknown>;
  if (b.mapId !== undefined && !isMapId(b.mapId)) return `Unknown map: ${String(b.mapId).slice(0, 40)}`;
  if (b.advanced !== undefined && typeof b.advanced !== 'boolean') return 'Invalid advanced setting.';
  if (b.seats !== undefined) return validateSeatConfigs(b.seats);
  return null;
}

function uniqueSeatName(room: RoomData, seatIndex: number, raw: unknown): string {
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
    return {
      kind: 'bot',
      name: cleanName(cfg.name, `Bot ${index}`),
      token: null,
      connected: true,
      // Never let an unknown level reach the bot runner.
      level: isBotLevel(cfg.level) ? cfg.level : 'normal',
    };
  }
  return {
    kind: 'human',
    name: cleanHumanName(cfg.name, `Player ${index + 1}`),
    token: null,
    connected: false,
  };
}

export function createRoom(code: string, mapId: string = MAPS[0].id, seats?: SeatConfig[], advanced = false): RoomData {
  const validMap = isMapId(mapId) ? mapId : MAPS[0].id;
  const spec: SeatConfig[] = seats !== undefined && validateSeatConfigs(seats) === null ? seats : [{ kind: 'human' }, { kind: 'human' }];
  return {
    code,
    mapId: validMap,
    seats: spec.map((s, i) => makeSeat(s, i)),
    state: null,
    lastMove: null,
    seq: 0,
    startPlayer: 0,
    updatedAt: Date.now(),
    ...(advanced === true ? { advanced: true } : {}),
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
  if (typeof opts.token === 'string' && opts.token) {
    const existing = room.seats.findIndex((s) => s.kind === 'human' && s.token === opts.token);
    if (existing >= 0) {
      room.seats[existing].connected = true;
      if (!room.state && asName(opts.name)) room.seats[existing].name = uniqueSeatName(room, existing, opts.name);
      room.updatedAt = Date.now();
      return { seat: existing, token: room.seats[existing].token };
    }
  }
  if (!room.state) {
    const wanted = Number.isInteger(opts.seat) ? (opts.seat as number) : -1;
    const preferred =
      wanted >= 0 && room.seats[wanted]?.kind === 'human' && !room.seats[wanted].token
        ? wanted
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
  room.seats[seat] = makeSeat({ kind: 'human' }, seat);
  // Whoever has seat 3 moves up, so the open seat is the last one and can become a bot or be dropped.
  const last = room.seats[2];
  if (seat === 1 && last?.kind === 'human' && last.token) {
    room.seats[1] = { ...last, name: last.name === 'Player 3' ? 'Player 2' : last.name };
    room.seats[2] = makeSeat({ kind: 'human' }, 2);
  }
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
  patch: { mapId?: string; seats?: SeatConfig[]; advanced?: boolean },
): string | null {
  if (seat !== 0) return 'Only the host can change room settings.';
  if (room.state) return 'Cannot change settings after the game starts.';
  // Validate everything before mutating, so a bad patch never half-applies.
  if (patch.mapId !== undefined && !isMapId(patch.mapId)) return `Unknown map: ${String(patch.mapId).slice(0, 40)}`;
  if (patch.advanced !== undefined && typeof patch.advanced !== 'boolean') return 'Invalid advanced setting.';
  if (patch.seats !== undefined) {
    const err = validateSeatConfigs(patch.seats);
    if (err) return err;
  }
  if (patch.mapId !== undefined) room.mapId = patch.mapId;
  if (patch.advanced !== undefined) room.advanced = patch.advanced;
  if (patch.seats !== undefined) {
    room.seats = patch.seats.map((cfg, i) => {
      const prev = room.seats[i];
      if (cfg.kind === 'human' && prev?.kind === 'human') {
        return { ...prev, name: asName(cfg.name) ? cleanHumanName(cfg.name, prev.name) : prev.name };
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
    bot: s.kind === 'bot' ? (isBotLevel(s.level) ? s.level : 'normal') : null,
  }));
  const startPlayer = room.startPlayer % players.length;
  const state = createGame(map, { players, startPlayer, advanced: !!room.advanced });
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
  if (seat === null || room.seats[seat]?.kind !== 'human') return 'Only seated players can start a rematch.';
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
  // Untrusted input: apply the engine's own copy of the move so stray fields never reach storage.
  const legal = findLegalMove(state, move);
  if (!legal) return 'Illegal move.';
  const next = applyMove(state, legal, { trusted: true });
  room.state = serializeState(next);
  room.lastMove = legal;
  room.seq++;
  room.updatedAt = Date.now();
  return null;
}

export function needsBotMove(room: RoomData): boolean {
  if (!room.state || room.state.end) return false;
  const p = room.state.players[room.state.current];
  return !!p && p.bot !== null;
}

/** Computes a bot move, with a Cloudflare-safe search size for Hard bots. */
function chooseRoomBotMove(real: GameState, level: BotLevel): Move {
  // Advanced: plan against a guess of rivals' secret cards, never their real hands.
  const s = determinize(real);
  switch (level) {
    case 'easy':
      return greedyMove(s, EASY.noise, EASY.hold);
    case 'hard':
      return mctsMove(s, ROOM_HARD_BUDGET_MS, ROOM_HARD_ITERS);
    case 'normal':
    default:
      // Unknown levels (e.g. legacy or corrupted storage) play as Normal.
      return greedyMove(s, NORMAL.noise);
  }
}

export function stepRoomBot(room: RoomData): Move | null {
  if (!room.state || room.state.end) return null;
  const state = deserializeState(room.state);
  if (!state || state.end) return null;
  const level = state.players[state.current]?.bot;
  if (!level) return null;
  let move: Move;
  try {
    move = chooseRoomBotMove(state, level);
  } catch (e) {
    // A bot that can't decide must never leave the room stuck on its turn.
    console.error('bot search failed', e);
    move = state.phase === 'summon' ? summonMoves(state)[0] : { kind: 'pass' };
  }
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
    ...(room.advanced ? { advanced: true } : {}),
  };
}
