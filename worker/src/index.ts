import {
  normalizeRoomCode,
  randomRoomCode,
  ROOM_NOT_FOUND_MESSAGE,
  WS_CLOSE_ROOM_NOT_FOUND,
  type SeatConfig,
  type ServerMsg,
} from '../../src/mp/protocol';
import {
  applyRoomMove,
  createRoom,
  IDLE_TTL_MS,
  joinSeat,
  leaveSeat,
  needsBotMove,
  rematchRoomGame,
  renameSeat,
  setSeatConnected,
  startRoomGame,
  stepRoomBot,
  toRoomView,
  updateConfig,
  validateCreateBody,
  type RoomData,
} from '../../src/mp/room';
import type { Move } from '../../src/engine/types';

// Minimal Cloudflare Workers / Durable Objects runtime declarations so the worker
// typechecks cleanly with or without @cloudflare/workers-types installed.
export interface DOStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  deleteAll(): Promise<void>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface DOState {
  storage: DOStorage;
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
}

interface DOStub {
  fetch(request: Request): Promise<Response>;
}

interface DONamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DOStub;
}

interface Env {
  ROOMS: DONamespace;
}

interface SocketAttachment {
  seat: number | null;
  /** The seat token this socket joined with, so a seat reassigned by the host is detected. */
  token?: string | null;
}

type HibernatingWebSocket = WebSocket & {
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
};

declare const WebSocketPair: {
  new (): { 0: WebSocket; 1: WebSocket };
};

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });

const BOT_DELAY_MS = 650;
/** Don't rewrite the expiry on every message: only when it would move by more than this. */
const EXPIRY_SLACK_MS = 60 * 1000;
const ROOM_KEY = 'room';
const BOT_AT_KEY = 'botAt';
const EXPIRES_AT_KEY = 'expiresAt';

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export class GameRoom {
  private room: RoomData | null = null;
  private botAt: number | undefined;
  private expiresAt: number | undefined;

  constructor(private readonly ctx: DOState) {}

  /** The stored room, or null if this room was never created (or has expired). Never creates one. */
  private async loadRoom(): Promise<RoomData | null> {
    if (this.room) return this.room;
    const stored = await this.ctx.storage.get<RoomData>(ROOM_KEY);
    if (!stored) return null;
    this.room = stored;
    this.botAt = await this.ctx.storage.get<number>(BOT_AT_KEY);
    this.expiresAt = await this.ctx.storage.get<number>(EXPIRES_AT_KEY);
    // Rooms created before idle expiry existed get a deadline the first time they're touched.
    if (this.expiresAt === undefined) await this.touch();
    return this.room;
  }

  private async saveRoom(room: RoomData): Promise<void> {
    this.room = room;
    await this.ctx.storage.put(ROOM_KEY, room);
  }

  /** Records activity: pushes the idle-expiry deadline out to IDLE_TTL_MS from now. */
  private async touch(): Promise<void> {
    const next = Date.now() + IDLE_TTL_MS;
    if (this.expiresAt !== undefined && next - this.expiresAt < EXPIRY_SLACK_MS) return;
    this.expiresAt = next;
    await this.ctx.storage.put(EXPIRES_AT_KEY, next);
    await this.reschedule();
  }

  /** Points the single DO alarm at whichever is due first: the next bot turn or idle expiry. */
  private async reschedule(): Promise<void> {
    const due = [this.botAt, this.expiresAt].filter((t): t is number => t !== undefined);
    if (due.length) await this.ctx.storage.setAlarm(Math.min(...due));
    else await this.ctx.storage.deleteAlarm();
  }

  private async scheduleBot(room: RoomData): Promise<void> {
    if (needsBotMove(room)) {
      this.botAt = Date.now() + BOT_DELAY_MS;
      await this.ctx.storage.put(BOT_AT_KEY, this.botAt);
    } else if (this.botAt !== undefined) {
      this.botAt = undefined;
      await this.ctx.storage.delete(BOT_AT_KEY);
    }
    await this.reschedule();
  }

  /** Deletes the room entirely and tells anyone still connected. */
  private async expire(): Promise<void> {
    this.room = null;
    this.botAt = undefined;
    this.expiresAt = undefined;
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    for (const ws of this.ctx.getWebSockets()) this.rejectNotFound(ws);
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket already closed */
    }
  }

  /** Tells a socket the room doesn't exist and closes it, so clients stop retrying. */
  private rejectNotFound(ws: WebSocket) {
    this.send(ws, { type: 'error', message: ROOM_NOT_FOUND_MESSAGE, code: 'room_not_found' });
    try {
      ws.close(WS_CLOSE_ROOM_NOT_FOUND, 'Room not found');
    } catch {
      /* already closed */
    }
  }

  private attachment(ws: WebSocket): SocketAttachment {
    try {
      const att = (ws as HibernatingWebSocket).deserializeAttachment();
      if (isObj(att) && (att.seat === null || Number.isInteger(att.seat))) return att as unknown as SocketAttachment;
    } catch {
      /* fall through */
    }
    return { seat: null };
  }

  /** The seat this socket may act for: null if it never had one or the seat was since reassigned. */
  private seatFor(room: RoomData, att: SocketAttachment): number | null {
    if (att.seat === null) return null;
    // Look the token up, as its player may have moved to another seat.
    if (att.token) {
      const at = room.seats.findIndex((s) => s.kind === 'human' && s.token === att.token);
      return at < 0 ? null : at;
    }
    const s = room.seats[att.seat];
    if (!s || s.kind !== 'human' || s.token === null || att.token === null) return null;
    return att.seat;
  }

  /** After the host changes seats, clear attachments of sockets whose seat became a bot, vanished, or changed hands. */
  private reconcileSockets(room: RoomData) {
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.attachment(ws);
      if (att.seat !== null && this.seatFor(room, att) === null) {
        (ws as HibernatingWebSocket).serializeAttachment({ seat: null, token: null } satisfies SocketAttachment);
      }
    }
  }

  private broadcast(room: RoomData) {
    for (const ws of this.ctx.getWebSockets()) {
      const att = this.attachment(ws);
      this.send(ws, { type: 'state', room: toRoomView(room, this.seatFor(room, att)) });
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const code = normalizeRoomCode(url.searchParams.get('code') ?? '');

    if (request.method === 'POST' && url.pathname.endsWith('/init')) {
      if (!code) return json({ error: 'Invalid room code.' }, 400);
      const existing = await this.ctx.storage.get<RoomData>(ROOM_KEY);
      if (existing) return json({ exists: true }, 409);
      const body: unknown = await request.json().catch(() => ({}));
      const err = validateCreateBody(body);
      if (err) return json({ error: err }, 400);
      const b = (body ?? {}) as { mapId?: string; seats?: SeatConfig[]; advanced?: boolean };
      const room = createRoom(code, b.mapId, b.seats, b.advanced === true);
      await this.saveRoom(room);
      this.botAt = undefined;
      this.expiresAt = undefined;
      await this.touch();
      return json({ code: room.code, room: toRoomView(room, null) }, 201);
    }

    const room = await this.loadRoom();
    if (room && code && room.code !== code) {
      // Rooms saved by older versions could carry the placeholder code 'ROOM'.
      room.code = code;
      await this.saveRoom(room);
    }

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1] as HibernatingWebSocket];
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ seat: null } satisfies SocketAttachment);
      // A browser can't read the HTTP status of a failed upgrade, so accept and explain instead.
      if (!room) this.rejectNotFound(server);
      return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: WebSocket });
    }

    if (!room) return json({ error: ROOM_NOT_FOUND_MESSAGE }, 404);
    return json({ room: toRoomView(room, null) });
  }

  async webSocketMessage(rawWs: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const ws = rawWs as HibernatingWebSocket;
    let msg: unknown;
    try {
      const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
      msg = JSON.parse(text);
    } catch {
      this.send(ws, { type: 'error', message: 'Invalid JSON message.' });
      return;
    }
    if (!isObj(msg) || typeof msg.type !== 'string') {
      this.send(ws, { type: 'error', message: 'Invalid message.' });
      return;
    }
    if (msg.type === 'ping') {
      this.send(ws, { type: 'pong' });
      return;
    }
    try {
      await this.handleMessage(ws, msg);
    } catch (e) {
      console.error('webSocketMessage failed', e);
      this.send(ws, { type: 'error', message: 'Server error.' });
    }
  }

  private async handleMessage(ws: HibernatingWebSocket, msg: Record<string, unknown>): Promise<void> {
    const room = await this.loadRoom();
    if (!room) {
      this.rejectNotFound(ws);
      return;
    }

    if (msg.type === 'join') {
      const joined = joinSeat(room, {
        name: msg.name as string,
        token: msg.token as string | undefined,
        seat: msg.seat as number | undefined,
      });
      ws.serializeAttachment({ seat: joined.seat, token: joined.token } satisfies SocketAttachment);
      await this.saveRoom(room);
      await this.touch();
      this.send(ws, {
        type: 'welcome',
        seat: joined.seat,
        token: joined.token,
        room: toRoomView(room, joined.seat),
      });
      this.broadcast(room);
      await this.scheduleBot(room);
      return;
    }

    const seat = this.seatFor(room, this.attachment(ws));
    let err: string | null = null;
    switch (msg.type) {
      case 'config':
        err = updateConfig(room, seat, {
          mapId: msg.mapId as string | undefined,
          seats: msg.seats as SeatConfig[] | undefined,
          advanced: msg.advanced as boolean | undefined,
        });
        if (!err) this.reconcileSockets(room);
        break;
      case 'rename':
        err = renameSeat(room, seat, msg.name as string);
        break;
      case 'start':
        err = startRoomGame(room, seat);
        break;
      case 'move':
        err = applyRoomMove(room, seat, msg.move as Move);
        break;
      case 'rematch':
        err = rematchRoomGame(room, seat);
        break;
      case 'leave':
        err = leaveSeat(room, seat);
        if (!err) ws.serializeAttachment({ seat: null, token: null } satisfies SocketAttachment);
        break;
      default:
        err = 'Unknown message type.';
    }

    if (err) {
      this.send(ws, { type: 'error', message: err });
      return;
    }

    await this.saveRoom(room);
    await this.touch();
    this.broadcast(room);
    await this.scheduleBot(room);
  }

  async webSocketClose(rawWs: WebSocket): Promise<void> {
    try {
      const att = this.attachment(rawWs);
      if (att.seat === null) return;
      // Only mark disconnected if no other active socket holds this same seat.
      const stillHere = this.ctx.getWebSockets().some((other) => other !== rawWs && this.attachment(other).seat === att.seat);
      if (stillHere) return;
      const room = await this.loadRoom();
      if (!room) return;
      if (setSeatConnected(room, att.seat, false)) {
        await this.saveRoom(room);
        this.broadcast(room);
      }
    } catch (e) {
      console.error('webSocketClose failed', e);
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const room = await this.loadRoom();
    if (!room) {
      // Stale alarm for a room that no longer exists: make sure nothing lingers.
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const now = Date.now();
    if (this.expiresAt !== undefined && now >= this.expiresAt) {
      await this.expire();
      return;
    }
    if (this.botAt !== undefined && now >= this.botAt - 25) {
      // botAt stays stored until the move lands, so if this turn is cut short the retried alarm plays it.
      let moved: Move | null = null;
      try {
        moved = stepRoomBot(room);
      } catch (e) {
        console.error('bot move failed', e);
      }
      if (moved) {
        await this.saveRoom(room);
        await this.touch();
        this.broadcast(room);
        await this.scheduleBot(room);
        return;
      }
      this.botAt = undefined;
      await this.ctx.storage.delete(BOT_AT_KEY);
    }
    await this.reschedule();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const parts = url.pathname.replace(/^\/+|\/+$/g, '').split('/');

    // POST /api/rooms — allocate a fresh room code and initialize its Durable Object.
    if (request.method === 'POST' && parts.length === 2 && parts[0] === 'api' && parts[1] === 'rooms') {
      const bodyText = await request.text();
      let body: unknown = {};
      if (bodyText.trim()) {
        try {
          body = JSON.parse(bodyText);
        } catch {
          return json({ error: 'Invalid request body.' }, 400);
        }
      }
      const err = validateCreateBody(body);
      if (err) return json({ error: err }, 400);
      for (let attempt = 0; attempt < 6; attempt++) {
        const code = randomRoomCode(4);
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch(
          new Request(`https://room.internal/init?code=${code}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body ?? {}),
          }),
        );
        if (res.status !== 409) return res;
      }
      return json({ error: 'Could not allocate room code.' }, 503);
    }

    // GET /api/rooms/:code or GET /api/rooms/:code/ws
    if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2]) {
      const code = normalizeRoomCode(parts[2]);
      if (!code) return json({ error: 'Invalid room code.' }, 400);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const fwd = new URL(request.url);
      fwd.searchParams.set('code', code);
      return stub.fetch(new Request(fwd.toString(), request));
    }

    return json({ ok: true, service: 'kid-multiplayer' });
  },
};
