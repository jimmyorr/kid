// In-memory stand-ins for the Durable Object runtime, shared by the unit and browser tests.
import type { ServerMsg } from '../src/mp/protocol';
import type { DOState, DOStorage } from '../worker/src/index';

export class FakeStorage implements DOStorage {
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

export class FakeSocket {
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
  /** The latest message sent to this socket. */
  last() {
    return this.sent[this.sent.length - 1];
  }
}

export class FakeState implements DOState {
  storage = new FakeStorage();
  sockets: FakeSocket[] = [];
  acceptWebSocket(ws: WebSocket) {
    this.sockets.push(ws as unknown as FakeSocket);
  }
  getWebSockets() {
    return this.sockets.filter((s) => !s.closed) as unknown as WebSocket[];
  }
}
