import { normalizeRoomCode, type ClientMsg, type RoomView, type SeatConfig, type ServerMsg } from './protocol';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

const TOKEN_PREFIX = 'kid.mp.token.v1.';

const DEFAULT_MP_URL = 'https://kid-mp.jimmyorr.workers.dev';

export function defaultServerUrl(): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return normalizeServerUrl(env?.VITE_MP_URL || DEFAULT_MP_URL);
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(trimmed)) return `http://${trimmed}`;
  return `https://${trimmed}`;
}

export function wsUrlForRoom(serverUrl: string, code: string): string {
  const base = normalizeServerUrl(serverUrl);
  const wsBase = base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  return `${wsBase}/api/rooms/${encodeURIComponent(code)}/ws`;
}

export function loadRoomToken(code: string): string | undefined {
  try {
    return localStorage.getItem(TOKEN_PREFIX + code) ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveRoomToken(code: string, token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_PREFIX + code, token);
    else localStorage.removeItem(TOKEN_PREFIX + code);
  } catch {
    /* storage unavailable */
  }
}

export async function createOnlineRoom(
  serverUrl: string,
  opts: { mapId: string; seats?: SeatConfig[] },
): Promise<string> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('No multiplayer server URL configured.');
  const res = await fetch(`${base}/api/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts),
  });
  const data = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
  if (!res.ok || !data.code) throw new Error(data.error ?? `Server returned ${res.status}`);
  return data.code;
}

export interface RoomConnectionHandlers {
  onStatus: (status: ConnectionStatus) => void;
  onRoom: (room: RoomView) => void;
  onError: (message: string) => void;
}

/** Auto-reconnecting WebSocket connection to a Cloudflare Durable Object GameRoom. */
export class RoomConnection {
  readonly code: string;
  private readonly serverUrl: string;
  private readonly handlers: RoomConnectionHandlers;
  private name: string;
  private token: string | undefined;
  private ws: WebSocket | null = null;
  private closed = false;
  private retryMs = 1000;
  private retryTimer = 0;
  private pingTimer = 0;

  constructor(serverUrl: string, rawCode: string, name: string, handlers: RoomConnectionHandlers) {
    const code = normalizeRoomCode(rawCode);
    if (!code) throw new Error('Invalid room code.');
    this.code = code;
    this.serverUrl = normalizeServerUrl(serverUrl);
    this.name = name;
    this.token = loadRoomToken(code);
    this.handlers = handlers;
    queueMicrotask(() => this.connect(false));
  }

  private connect(isRetry: boolean) {
    if (this.closed) return;
    this.handlers.onStatus(isRetry ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(wsUrlForRoom(this.serverUrl, this.code));
    this.ws = ws;
    ws.onopen = () => {
      if (this.closed || ws !== this.ws) return;
      this.retryMs = 1000;
      this.handlers.onStatus('connected');
      this.send({ type: 'join', name: this.name, token: this.token });
      this.pingTimer = globalThis.setInterval(() => this.send({ type: 'ping' }), 25000) as unknown as number;
    };
    ws.onmessage = (ev) => {
      if (this.closed || ws !== this.ws) return;
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMsg;
      } catch {
        return;
      }
      if (msg.type === 'welcome') {
        if (msg.token) {
          this.token = msg.token;
          saveRoomToken(this.code, msg.token);
        }
        this.handlers.onRoom(msg.room);
      } else if (msg.type === 'state') {
        this.handlers.onRoom(msg.room);
      } else if (msg.type === 'error') {
        this.handlers.onError(msg.message);
      }
    };
    ws.onclose = () => {
      clearInterval(this.pingTimer);
      if (this.closed || ws !== this.ws) return;
      this.handlers.onStatus('reconnecting');
      const delay = this.retryMs;
      this.retryMs = Math.min(8000, this.retryMs * 2);
      this.retryTimer = globalThis.setTimeout(() => this.connect(true), delay) as unknown as number;
    };
    ws.onerror = () => {
      /* close event triggers reconnect */
    };
  }

  send(msg: ClientMsg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  setName(name: string) {
    this.name = name;
    this.send({ type: 'rename', name });
  }

  close() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.handlers.onStatus('closed');
  }
}
