import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legalMoves } from '../src/engine/game';
import { deserializeState, type ServerMsg } from '../src/mp/protocol';
import worker, { GameRoom, IDLE_TTL_MS, type DOState, type DOStorage } from '../worker/src/index';

// ---------------------------------------------------------------- fakes

class FakeStorage implements DOStorage {
  data = new Map<string, unknown>();
  alarm: number | null = null;
  async get<T>(key: string) {
    return structuredClone(this.data.get(key)) as T | undefined;
  }
  async put<T>(key: string, value: T) {
    this.data.set(key, structuredClone(value));
  }
  async delete(key: string) {
    return this.data.delete(key);
  }
  async deleteAll() {
    this.data.clear();
  }
  async setAlarm(t: number | Date) {
    this.alarm = typeof t === 'number' ? t : t.getTime();
  }
  async deleteAlarm() {
    this.alarm = null;
  }
}

class FakeSocket {
  sent: ServerMsg[] = [];
  closed: { code?: number; reason?: string } | null = null;
  private att: unknown = null;
  send(s: string) {
    if (this.closed) throw new Error('closed');
    this.sent.push(JSON.parse(s));
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
  serializeAttachment(v: unknown) {
    this.att = structuredClone(v);
  }
  deserializeAttachment() {
    return structuredClone(this.att);
  }
  last() {
    return this.sent[this.sent.length - 1];
  }
}

class FakeState implements DOState {
  storage = new FakeStorage();
  sockets: FakeSocket[] = [];
  acceptWebSocket(ws: WebSocket) {
    this.sockets.push(ws as unknown as FakeSocket);
  }
  getWebSockets() {
    return this.sockets.filter((s) => !s.closed) as unknown as WebSocket[];
  }
}

/** Node's Response rejects status 101; allow it so the upgrade path can run. */
class TestResponse extends Response {
  constructor(body?: BodyInit | null, init?: ResponseInit) {
    super(body, init?.status === 101 ? { ...init, status: 200 } : init);
  }
}

class FakePair {
  0 = new FakeSocket();
  1 = new FakeSocket();
}

function setup() {
  const state = new FakeState();
  const room = new GameRoom(state);
  return { state, room };
}

async function init(room: GameRoom, body: unknown = {}, code = 'ABCD') {
  return room.fetch(
    new Request(`https://room.internal/init?code=${code}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

/** Connects a socket the way the runtime would (fetch upgrade), then optionally joins. */
async function connect(state: FakeState, room: GameRoom, code = 'ABCD') {
  await room.fetch(new Request(`https://x/api/rooms/${code}/ws?code=${code}`, { headers: { Upgrade: 'websocket' } }));
  return state.sockets[state.sockets.length - 1];
}

const msg = (room: GameRoom, ws: FakeSocket, m: unknown) => room.webSocketMessage(ws as unknown as WebSocket, typeof m === 'string' ? m : JSON.stringify(m));

beforeEach(() => {
  vi.stubGlobal('Response', TestResponse);
  vi.stubGlobal('WebSocketPair', FakePair);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------- tests

describe('worker GameRoom', () => {
  it('GET for a room that was never created is a 404 and creates nothing', async () => {
    const { state, room } = setup();
    const res = await room.fetch(new Request('https://x/api/rooms/ZZZZ?code=ZZZZ'));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Room not found.' });
    expect(state.storage.data.size).toBe(0);
    expect(state.storage.alarm).toBeNull();
  });

  it('a WebSocket to a missing room gets a room_not_found error and close 4404, and creates nothing', async () => {
    const { state, room } = setup();
    const ws = await connect(state, room, 'ZZZZ');
    expect(ws.sent).toEqual([{ type: 'error', message: 'Room not found.', code: 'room_not_found' }]);
    expect(ws.closed?.code).toBe(4404);
    // Even a message on a lingering socket must not create a ghost room.
    const ws2 = new FakeSocket();
    await msg(room, ws2, { type: 'join', name: 'Ghost' });
    expect(ws2.last()).toMatchObject({ type: 'error', code: 'room_not_found' });
    await room.webSocketClose(ws2 as unknown as WebSocket);
    await room.alarm();
    expect(state.storage.data.size).toBe(0);
  });

  it('persists the real room code and schedules idle expiry on creation', async () => {
    const { state, room } = setup();
    const res = await init(room, { mapId: 'manhattan' }, 'WXYZ');
    expect(res.status).toBe(201);
    expect((state.storage.data.get('room') as { code: string }).code).toBe('WXYZ');
    expect(state.storage.data.get('expiresAt')).toBeGreaterThan(Date.now() + IDLE_TTL_MS - 5000);
    expect(state.storage.alarm).toBe(state.storage.data.get('expiresAt'));
    expect((await init(room, {}, 'WXYZ')).status).toBe(409);
  });

  it('rejects invalid creation bodies with 400', async () => {
    const { state, room } = setup();
    for (const body of [{ mapId: 'atlantis' }, { seats: [{ kind: 'bot', level: 'easy' }, { kind: 'human' }] }, { seats: [{ kind: 'human' }, { kind: 'bot', level: 'x' }] }]) {
      expect((await init(room, body)).status).toBe(400);
    }
    expect(state.storage.data.size).toBe(0);
  });

  it('ignores non-object / typeless messages without throwing', async () => {
    const { state, room } = setup();
    await init(room);
    const ws = await connect(state, room);
    for (const m of ['nope{', 'null', '5', '"join"', '[]', '{"type":5}', '{}']) {
      await expect(msg(room, ws, m)).resolves.toBeUndefined();
    }
    expect(ws.sent.map((m) => (m.type === 'error' ? m.message : m.type))).toEqual([
      'Invalid JSON message.',
      'Invalid message.',
      'Invalid message.',
      'Invalid message.',
      'Invalid message.',
      'Invalid message.',
      'Invalid message.',
    ]);
    await msg(room, ws, { type: 'teleport' });
    expect(ws.last()).toEqual({ type: 'error', message: 'Unknown message type.' });
    await msg(room, ws, { type: 'join', name: 'Host' });
    await msg(room, ws, { type: 'move', move: { kind: 'pass', card: { evil: true } } });
    expect(ws.last()).toEqual({ type: 'error', message: 'Game has not started yet.' });
  });

  it('evicts sockets whose seat the host turns into a bot or removes', async () => {
    const { state, room } = setup();
    await init(room, { seats: [{ kind: 'human' }, { kind: 'human' }, { kind: 'human' }] });
    const host = await connect(state, room);
    const p2 = await connect(state, room);
    const p3 = await connect(state, room);
    await msg(room, host, { type: 'join', name: 'Host' });
    await msg(room, p2, { type: 'join', name: 'Two' });
    await msg(room, p3, { type: 'join', name: 'Three' });
    expect(p2.sent.find((m) => m.type === 'welcome')).toMatchObject({ seat: 1 });

    await msg(room, host, { type: 'config', seats: [{ kind: 'human' }, { kind: 'bot', level: 'easy' }] });
    const lastState = (ws: FakeSocket) => ws.sent.filter((m) => m.type === 'state').at(-1) as Extract<ServerMsg, { type: 'state' }>;
    expect(lastState(host).room.mySeat).toBe(0);
    expect(lastState(p2).room.mySeat).toBeNull();
    expect(lastState(p3).room.mySeat).toBeNull();
    expect(p2.deserializeAttachment()).toMatchObject({ seat: null });

    // Evicted clients can't act for their old seat.
    await msg(room, p2, { type: 'rename', name: 'Sneaky' });
    expect(p2.last()).toEqual({ type: 'error', message: 'Not seated.' });

    // The host makes seat 2 human again: a fresh joiner takes it, the old socket still can't act for it.
    await msg(room, host, { type: 'config', seats: [{ kind: 'human' }, { kind: 'human' }] });
    const p4 = await connect(state, room);
    await msg(room, p4, { type: 'join', name: 'Four' });
    expect(p4.sent.find((m) => m.type === 'welcome')).toMatchObject({ seat: 1 });
    await msg(room, p2, { type: 'leave' });
    expect(p2.last()).toEqual({ type: 'error', message: 'Not seated.' });
  });

  it('multiplexes the alarm between bot turns and idle expiry, then frees the code', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const { state, room } = setup();
    await init(room, { seats: [{ kind: 'human' }, { kind: 'bot', level: 'easy' }] });
    const host = await connect(state, room);
    await msg(room, host, { type: 'join', name: 'Host' });
    await msg(room, host, { type: 'start' });
    const roomData = () => state.storage.data.get('room') as { state: Parameters<typeof deserializeState>[0] };
    let st = deserializeState(roomData().state)!;
    if (st.current === 0) {
      const m = legalMoves(st).find((x) => x.kind === 'pass')!;
      await msg(room, host, { type: 'move', move: m });
      st = deserializeState(roomData().state)!;
    }
    // Bot to move: the alarm points at the bot turn, well before expiry.
    expect(st.current).toBe(1);
    const botAt = state.storage.data.get('botAt') as number;
    expect(botAt).toBeGreaterThan(Date.now());
    expect(state.storage.alarm).toBe(botAt);

    vi.setSystemTime(botAt);
    await room.alarm();
    expect(deserializeState(roomData().state)!.current === 1 && deserializeState(roomData().state)!.phase === 'act').toBe(false);
    // Drain any follow-up bot alarms (e.g. a bot summon after a card play).
    for (let i = 0; i < 5 && state.storage.data.get('botAt') !== undefined; i++) {
      vi.setSystemTime(state.storage.data.get('botAt') as number);
      await room.alarm();
    }
    expect(state.storage.data.get('botAt')).toBeUndefined();
    const expiresAt = state.storage.data.get('expiresAt') as number;
    expect(state.storage.alarm).toBe(expiresAt);

    // An alarm before expiry with nothing due changes nothing.
    vi.setSystemTime(expiresAt - 1000);
    await room.alarm();
    expect(state.storage.data.get('room')).toBeDefined();

    // Idle past the TTL: everything is deleted and connected sockets are told.
    vi.setSystemTime(expiresAt + 1);
    await room.alarm();
    expect(state.storage.data.size).toBe(0);
    expect(state.storage.alarm).toBeNull();
    expect(host.last()).toMatchObject({ type: 'error', code: 'room_not_found' });
    expect(host.closed?.code).toBe(4404);
    const res = await room.fetch(new Request('https://x/api/rooms/ABCD?code=ABCD'));
    expect(res.status).toBe(404);

    // The code can be reused.
    expect((await init(room, {}, 'ABCD')).status).toBe(201);
  });

  it('activity pushes the expiry out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(5_000_000);
    const { state, room } = setup();
    await init(room);
    const first = state.storage.data.get('expiresAt') as number;
    const ws = await connect(state, room);
    vi.setSystemTime(5_000_000 + 60 * 60 * 1000);
    await msg(room, ws, { type: 'join', name: 'Host' });
    const second = state.storage.data.get('expiresAt') as number;
    expect(second).toBe(first + 60 * 60 * 1000);
    // Pings don't count as activity.
    vi.setSystemTime(5_000_000 + 2 * 60 * 60 * 1000);
    await msg(room, ws, { type: 'ping' });
    expect(state.storage.data.get('expiresAt')).toBe(second);
  });
});

describe('worker entry', () => {
  it('rejects bad POST bodies before allocating a room', async () => {
    const stubFetch = vi.fn();
    const env = { ROOMS: { idFromName: (n: string) => n, get: () => ({ fetch: stubFetch }) } };
    const post = (body: string) => worker.fetch(new Request('https://w/api/rooms', { method: 'POST', body }), env);
    expect((await post('{not json')).status).toBe(400);
    const res = await post(JSON.stringify({ mapId: 'atlantis' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Unknown map: atlantis' });
    expect(stubFetch).not.toHaveBeenCalled();
  });
});
