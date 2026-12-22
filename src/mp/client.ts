import {
  normalizeRoomCode,
  ROOM_NOT_FOUND_MESSAGE,
  WS_CLOSE_ROOM_NOT_FOUND,
  type ClientMsg,
  type RoomView,
  type SeatConfig,
  type ServerMsg,
} from './protocol';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'closed';

const TOKEN_PREFIX = 'kid.mp.token.v1.';

const DEFAULT_MP_URL = 'https://kid-mp.jimmyorr.workers.dev';

export function isBrowserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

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

export function loadRoomToken(code: string, serverUrl: string = defaultServerUrl()): string | undefined {
  try {
    const key = tokenKey(serverUrl, code);
    const token = localStorage.getItem(key);
    if (token !== null) return token;
    // One-time migration of tokens saved before keys were namespaced by server (only the default server used them).
    if (serverOrigin(serverUrl) === serverOrigin(DEFAULT_MP_URL)) {
      const legacy = localStorage.getItem(TOKEN_PREFIX + code);
      if (legacy !== null) {
        localStorage.setItem(key, legacy);
        localStorage.removeItem(TOKEN_PREFIX + code);
        return legacy;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function saveRoomToken(code: string, token: string | null, serverUrl: string = defaultServerUrl()) {
  try {
    const key = tokenKey(serverUrl, code);
    if (token) localStorage.setItem(key, token);
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

/** Origin (scheme://host[:port]) of a server URL, used to namespace saved tokens. */
function serverOrigin(serverUrl: string): string {
  const base = normalizeServerUrl(serverUrl);
  try {
    return new URL(base).origin;
  } catch {
    return base;
  }
}

/** localStorage key for a room's seat token on a given server: `kid.mp.token.v1.<origin>.<CODE>`. */
export function tokenKey(serverUrl: string, code: string): string {
  return `${TOKEN_PREFIX}${serverOrigin(serverUrl)}.${code}`;
}

export async function createOnlineRoom(
  serverUrl: string,
  opts: { mapId: string; seats?: SeatConfig[]; advanced?: boolean },
  timeoutMs = 10_000,
): Promise<string> {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('No multiplayer server URL configured.');
  if (!isBrowserOnline()) throw new Error('Offline — local and bot games still work.');

  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? globalThis.setTimeout(() => ac.abort(), timeoutMs) : null;
  try {
    const res = await fetch(`${base}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
      ...(ac ? { signal: ac.signal } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
    if (!res.ok || !data.code) throw new Error(data.error ?? `Server returned ${res.status}`);
    return data.code;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Connection timed out.');
    }
    if (!isBrowserOnline()) {
      throw new Error('Offline — local and bot games still work.');
    }
    if (err instanceof TypeError) {
      throw new Error('Could not reach multiplayer server.');
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export interface RoomConnectionHandlers {
  onStatus: (status: ConnectionStatus) => void;
  onRoom: (room: RoomView) => void;
  onError: (message: string) => void;
}

export interface RoomConnectionOptions {
  connectTimeoutMs?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  initialRetryMs?: number;
  maxRetryMs?: number;
}

/** Auto-reconnecting WebSocket connection to a Cloudflare Durable Object GameRoom with flaky-network resilience. */
export class RoomConnection {
  readonly code: string;
  private readonly serverUrl: string;
  private readonly handlers: RoomConnectionHandlers;
  private readonly connectTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly initialRetryMs: number;
  private readonly maxRetryMs: number;
  private name: string;
  private token: string | undefined;
  private ws: WebSocket | null = null;
  private closed = false;
  private hasOpenedOnce = false;
  private retryMs: number;
  private retryTimer = 0;
  private connectTimer = 0;
  private pingTimer = 0;
  private pongTimer = 0;

  private readonly onOnline = () => {
    if (this.closed) return;
    this.retryMs = this.initialRetryMs;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.dropSocket();
      this.connect(this.hasOpenedOnce);
    } else {
      this.checkAlive(4000);
    }
  };

  private readonly onOffline = () => {
    if (this.closed) return;
    this.clearTimers();
    this.dropSocket();
    this.handlers.onStatus('offline');
  };

  private readonly onVisibility = () => {
    if (this.closed || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (!isBrowserOnline()) {
      this.onOffline();
      return;
    }
    if (!this.ws || this.ws.readyState === WebSocket.CLOSING || this.ws.readyState === WebSocket.CLOSED) {
      this.retryMs = this.initialRetryMs;
      clearTimeout(this.retryTimer);
      this.retryTimer = 0;
      this.connect(this.hasOpenedOnce);
    } else if (this.ws.readyState === WebSocket.OPEN) {
      // Immediately probe liveness after iOS/Android background suspension to catch silent zombie sockets.
      this.checkAlive(4000);
    }
  };

  constructor(
    serverUrl: string,
    rawCode: string,
    name: string,
    handlers: RoomConnectionHandlers,
    opts: RoomConnectionOptions = {},
  ) {
    const code = normalizeRoomCode(rawCode);
    if (!code) throw new Error('Invalid room code.');
    this.code = code;
    this.serverUrl = normalizeServerUrl(serverUrl);
    this.name = name;
    this.token = loadRoomToken(code, this.serverUrl);
    this.handlers = handlers;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 8000;
    this.pingIntervalMs = opts.pingIntervalMs ?? 20_000;
    this.pongTimeoutMs = opts.pongTimeoutMs ?? 7000;
    this.initialRetryMs = opts.initialRetryMs ?? 1000;
    this.maxRetryMs = opts.maxRetryMs ?? 8000;
    this.retryMs = this.initialRetryMs;

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    queueMicrotask(() => this.connect(false));
  }

  private clearTimers() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.connectTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.retryTimer = 0;
    this.connectTimer = 0;
    this.pingTimer = 0;
    this.pongTimer = 0;
  }

  private dropSocket() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }

  private scheduleReconnect() {
    if (this.closed) return;
    if (!isBrowserOnline()) {
      this.handlers.onStatus('offline');
      return;
    }
    this.handlers.onStatus('reconnecting');
    // Jittered exponential backoff (±20%) prevents synchronized reconnect bursts.
    const jitter = 0.8 + Math.random() * 0.4;
    const delay = Math.round(this.retryMs * jitter);
    this.retryMs = Math.min(this.maxRetryMs, this.retryMs * 2);
    clearTimeout(this.retryTimer);
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = 0;
      this.connect(true);
    }, delay) as unknown as number;
  }

  private armPongWatchdog(timeoutMs = this.pongTimeoutMs) {
    if (this.pongTimer) return;
    this.pongTimer = globalThis.setTimeout(() => {
      this.pongTimer = 0;
      if (this.closed) return;
      // Half-open zombie socket: no server response within watchdog window. Force reconnect.
      this.clearTimers();
      this.dropSocket();
      this.scheduleReconnect();
    }, timeoutMs) as unknown as number;
  }

  private connect(isRetry: boolean) {
    if (this.closed) return;
    if (!isBrowserOnline()) {
      this.handlers.onStatus('offline');
      return;
    }
    this.clearTimers();
    this.dropSocket();
    this.handlers.onStatus(isRetry ? 'reconnecting' : 'connecting');

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrlForRoom(this.serverUrl, this.code));
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    this.connectTimer = globalThis.setTimeout(() => {
      this.connectTimer = 0;
      if (this.closed || ws !== this.ws || ws.readyState === WebSocket.OPEN) return;
      this.dropSocket();
      this.scheduleReconnect();
    }, this.connectTimeoutMs) as unknown as number;

    ws.onopen = () => {
      if (this.closed || ws !== this.ws) return;
      clearTimeout(this.connectTimer);
      this.connectTimer = 0;
      this.hasOpenedOnce = true;
      this.retryMs = this.initialRetryMs;
      this.handlers.onStatus('connected');
      this.send({ type: 'join', name: this.name, token: this.token });
      this.armPongWatchdog(this.pongTimeoutMs);
      this.pingTimer = globalThis.setInterval(() => {
        if (this.send({ type: 'ping' })) {
          this.armPongWatchdog(this.pongTimeoutMs);
        }
      }, this.pingIntervalMs) as unknown as number;
    };

    ws.onmessage = (ev) => {
      if (this.closed || ws !== this.ws) return;
      // Any message from the server proves the socket is alive.
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = 0;
      }
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMsg;
      } catch {
        return;
      }
      if (typeof msg !== 'object' || msg === null) return;
      if (msg.type === 'error' && msg.code === 'room_not_found') {
        this.roomNotFound(msg.message || ROOM_NOT_FOUND_MESSAGE);
        return;
      }
      if (msg.type === 'welcome') {
        if (msg.token) {
          this.token = msg.token;
          saveRoomToken(this.code, msg.token, this.serverUrl);
        }
        this.handlers.onRoom(msg.room);
      } else if (msg.type === 'state') {
        this.handlers.onRoom(msg.room);
      } else if (msg.type === 'error') {
        this.handlers.onError(msg.message);
      }
    };

    ws.onclose = (ev) => {
      if (this.closed || ws !== this.ws) return;
      if (ev && ev.code === WS_CLOSE_ROOM_NOT_FOUND) {
        this.roomNotFound(ROOM_NOT_FOUND_MESSAGE);
        return;
      }
      this.ws = null;
      this.clearTimers();
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      /* close event triggers reconnect */
    };
  }

  /**
   * The room doesn't exist (never created, or expired after being idle): stop reconnecting for good,
   * forget any saved seat token for it, and report status 'closed' followed by the error message.
   */
  private roomNotFound(message: string) {
    if (this.closed) return;
    this.token = undefined;
    saveRoomToken(this.code, null, this.serverUrl);
    this.close();
    this.handlers.onError(message);
  }

  /** Probes an open socket for liveness or kicks off an immediate reconnect if disconnected. */
  checkAlive(timeoutMs = 4000) {
    if (this.closed) return;
    if (!isBrowserOnline()) {
      this.onOffline();
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (this.send({ type: 'ping' })) {
        clearTimeout(this.pongTimer);
        this.pongTimer = 0;
        this.armPongWatchdog(timeoutMs);
      }
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.CONNECTING) {
      this.retryMs = this.initialRetryMs;
      this.connect(true);
    }
  }

  send(msg: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      this.clearTimers();
      this.dropSocket();
      this.scheduleReconnect();
      return false;
    }
  }

  setName(name: string) {
    this.name = name;
    this.send({ type: 'rename', name });
  }

  /** Gives up this browser's seat (possible only in the lobby) and disconnects. */
  leaveSeat() {
    if (this.send({ type: 'leave' })) {
      this.token = undefined;
      saveRoomToken(this.code, null, this.serverUrl);
    }
    this.close();
  }

  close() {
    this.closed = true;
    this.clearTimers();
    this.dropSocket();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    this.handlers.onStatus('closed');
  }
}
