import { normalizeRoomCode, randomRoomCode, type ClientMsg, type SeatConfig, type ServerMsg } from '../../src/mp/protocol';
import {
  applyRoomMove,
  createRoom,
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
  type RoomData,
} from '../../src/mp/room';

// Minimal Cloudflare Workers / Durable Objects runtime declarations so the worker
// typechecks cleanly with or without @cloudflare/workers-types installed.
interface DOStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  setAlarm(scheduledTime: number | Date): Promise<void>;
}

interface DOState {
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
const ROOM_KEY = 'room';

export class GameRoom {
  private room: RoomData | null = null;

  constructor(private readonly ctx: DOState) {}

  private async getRoom(code: string): Promise<RoomData> {
    if (!this.room) {
      this.room = (await this.ctx.storage.get<RoomData>(ROOM_KEY)) ?? createRoom(code);
    }
    return this.room;
  }

  private async saveRoom(room: RoomData): Promise<void> {
    this.room = room;
    await this.ctx.storage.put(ROOM_KEY, room);
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket already closed */
    }
  }

  private broadcast(room: RoomData) {
    for (const raw of this.ctx.getWebSockets()) {
      const ws = raw as HibernatingWebSocket;
      const att = (ws.deserializeAttachment() as SocketAttachment | null) ?? { seat: null };
      this.send(ws, { type: 'state', room: toRoomView(room, att.seat) });
    }
  }

  private async maybeScheduleBot(room: RoomData) {
    if (needsBotMove(room)) {
      await this.ctx.storage.setAlarm(Date.now() + BOT_DELAY_MS);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const code = normalizeRoomCode(url.searchParams.get('code') ?? '') ?? 'ROOM';

    if (request.method === 'POST' && url.pathname.endsWith('/init')) {
      const existing = await this.ctx.storage.get<RoomData>(ROOM_KEY);
      if (existing) return json({ exists: true, room: toRoomView(existing, null) }, 409);
      const body = (await request.json().catch(() => ({}))) as { mapId?: string; seats?: SeatConfig[] };
      const room = createRoom(code, body.mapId, body.seats);
      await this.saveRoom(room);
      return json({ code: room.code, room: toRoomView(room, null) }, 201);
    }

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1] as HibernatingWebSocket];
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ seat: null } satisfies SocketAttachment);
      return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: WebSocket });
    }

    const room = await this.getRoom(code);
    return json({ room: toRoomView(room, null) });
  }

  async webSocketMessage(rawWs: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const ws = rawWs as HibernatingWebSocket;
    let msg: ClientMsg;
    try {
      const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
      msg = JSON.parse(text) as ClientMsg;
    } catch {
      this.send(ws, { type: 'error', message: 'Invalid JSON message.' });
      return;
    }

    if (msg.type === 'ping') {
      this.send(ws, { type: 'pong' });
      return;
    }

    const room = await this.getRoom('ROOM');
    const att = (ws.deserializeAttachment() as SocketAttachment | null) ?? { seat: null };

    if (msg.type === 'join') {
      const joined = joinSeat(room, { name: msg.name, token: msg.token, seat: msg.seat });
      ws.serializeAttachment({ seat: joined.seat } satisfies SocketAttachment);
      await this.saveRoom(room);
      this.send(ws, {
        type: 'welcome',
        seat: joined.seat,
        token: joined.token,
        room: toRoomView(room, joined.seat),
      });
      this.broadcast(room);
      await this.maybeScheduleBot(room);
      return;
    }

    let err: string | null = null;
    switch (msg.type) {
      case 'config':
        err = updateConfig(room, att.seat, { mapId: msg.mapId, seats: msg.seats });
        break;
      case 'rename':
        err = renameSeat(room, att.seat, msg.name);
        break;
      case 'start':
        err = startRoomGame(room, att.seat);
        break;
      case 'move':
        err = applyRoomMove(room, att.seat, msg.move);
        break;
      case 'rematch':
        err = rematchRoomGame(room, att.seat);
        break;
      case 'leave':
        err = leaveSeat(room, att.seat);
        if (!err) ws.serializeAttachment({ seat: null } satisfies SocketAttachment);
        break;
    }

    if (err) {
      this.send(ws, { type: 'error', message: err });
      return;
    }

    await this.saveRoom(room);
    this.broadcast(room);
    await this.maybeScheduleBot(room);
  }

  async webSocketClose(rawWs: WebSocket): Promise<void> {
    const ws = rawWs as HibernatingWebSocket;
    const att = (ws.deserializeAttachment() as SocketAttachment | null) ?? { seat: null };
    if (att.seat === null) return;
    // Only mark disconnected if no other active socket holds this same seat.
    const stillHere = this.ctx.getWebSockets().some((other) => {
      if (other === ws) return false;
      const o = (other as HibernatingWebSocket).deserializeAttachment() as SocketAttachment | null;
      return o?.seat === att.seat;
    });
    if (stillHere) return;
    const room = await this.getRoom('ROOM');
    if (setSeatConnected(room, att.seat, false)) {
      await this.saveRoom(room);
      this.broadcast(room);
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const room = await this.getRoom('ROOM');
    const moved = stepRoomBot(room, 250);
    if (!moved) return;
    await this.saveRoom(room);
    this.broadcast(room);
    await this.maybeScheduleBot(room);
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
      for (let attempt = 0; attempt < 6; attempt++) {
        const code = randomRoomCode(4);
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch(
          new Request(`https://room.internal/init?code=${code}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: bodyText || '{}',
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
