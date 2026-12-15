import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOnlineRoom, RoomConnection, type ConnectionStatus } from '../src/mp/client';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  throwOnSend = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  receive(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }

  drop() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  }

  send(payload: string) {
    if (this.throwOnSend) throw new Error('socket dead');
    this.sent.push(payload);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }
}

type Listener = () => void;

function installBrowserEnv(initialOnline = true) {
  let online = initialOnline;
  let visibility: DocumentVisibilityState = 'visible';
  const winListeners = new Map<string, Set<Listener>>();
  const docListeners = new Map<string, Set<Listener>>();

  const fakeWindow = {
    addEventListener(type: string, fn: Listener) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn();
    },
    listenerCount(type: string) {
      return winListeners.get(type)?.size ?? 0;
    },
  };

  const fakeDocument = {
    get visibilityState() {
      return visibility;
    },
    addEventListener(type: string, fn: Listener) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      docListeners.get(type)?.delete(fn);
    },
    setVisibility(next: DocumentVisibilityState) {
      visibility = next;
      for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) fn();
    },
    listenerCount(type: string) {
      return docListeners.get(type)?.size ?? 0;
    },
  };

  const fakeNavigator = {
    get onLine() {
      return online;
    },
  };

  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('document', fakeDocument);
  vi.stubGlobal('navigator', fakeNavigator);
  vi.stubGlobal('WebSocket', FakeWebSocket);

  return {
    setOnline(val: boolean) {
      online = val;
      fakeWindow.dispatch(val ? 'online' : 'offline');
    },
    setOnlineSilent(val: boolean) {
      online = val;
    },
    fakeWindow,
    fakeDocument,
  };
}

describe('PWA offline & flaky connection resilience', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fast-fails createOnlineRoom immediately when offline without issuing a network request', async () => {
    installBrowserEnv(false);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    await expect(createOnlineRoom('https://example.com', { mapId: 'long-island' })).rejects.toThrow(/Offline/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('aborts hanging createOnlineRoom requests after timeoutMs (lie-fi protection)', async () => {
    installBrowserEnv(true);
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }),
    );

    const promise = createOnlineRoom('https://example.com', { mapId: 'long-island' }, 2500);
    const assertion = expect(promise).rejects.toThrow('Connection timed out.');
    await vi.advanceTimersByTimeAsync(2500);
    await assertion;
  });

  it('times out stalled WebSocket handshakes and schedules a reconnect', async () => {
    installBrowserEnv(true);
    const statuses: ConnectionStatus[] = [];
    const conn = new RoomConnection(
      'https://example.com',
      'ABCD',
      'Tester',
      { onStatus: (s) => statuses.push(s), onRoom: () => {}, onError: () => {} },
      { connectTimeoutMs: 1000, initialRetryMs: 500, maxRetryMs: 2000 },
    );

    await Promise.resolve();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(statuses).toEqual(['connecting']);

    // Socket stalls in CONNECTING past connectTimeoutMs
    await vi.advanceTimersByTimeAsync(1000);
    expect(statuses).toEqual(['connecting', 'reconnecting']);

    // Retry fires after jittered backoff (at most 500 * 1.2 = 600ms)
    await vi.advanceTimersByTimeAsync(700);
    expect(FakeWebSocket.instances).toHaveLength(2);
    conn.close();
  });

  it('detects half-open zombie sockets via ping/pong watchdog and reconnects', async () => {
    installBrowserEnv(true);
    const statuses: ConnectionStatus[] = [];
    const conn = new RoomConnection(
      'https://example.com',
      'ABCD',
      'Tester',
      { onStatus: (s) => statuses.push(s), onRoom: () => {}, onError: () => {} },
      { pingIntervalMs: 5000, pongTimeoutMs: 1500, initialRetryMs: 400 },
    );

    await Promise.resolve();
    const ws1 = FakeWebSocket.instances[0];
    ws1.open();
    // Server replies to join (resets initial watchdog)
    ws1.receive({ type: 'pong' });
    expect(statuses).toEqual(['connecting', 'connected']);

    // First ping fires at 5000ms and server answers pong -> stays connected
    await vi.advanceTimersByTimeAsync(5000);
    expect(ws1.sent.some((m) => m.includes('"ping"'))).toBe(true);
    ws1.receive({ type: 'pong' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // Next ping fires at 10000ms, server silently drops it -> zombie detected after 1500ms
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(1500);
    expect(statuses.at(-1)).toBe('reconnecting');

    await vi.advanceTimersByTimeAsync(600);
    expect(FakeWebSocket.instances).toHaveLength(2);
    conn.close();
  });

  it('pauses retries while offline and reconnects immediately when back online', async () => {
    const env = installBrowserEnv(true);
    const statuses: ConnectionStatus[] = [];
    const conn = new RoomConnection(
      'https://example.com',
      'ABCD',
      'Tester',
      { onStatus: (s) => statuses.push(s), onRoom: () => {}, onError: () => {} },
      { initialRetryMs: 1000 },
    );

    await Promise.resolve();
    FakeWebSocket.instances[0].open();
    expect(statuses).toEqual(['connecting', 'connected']);

    // Device loses network -> immediately switches to offline and stops retrying
    env.setOnline(false);
    expect(statuses.at(-1)).toBe('offline');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // Network returns -> reconnects immediately without waiting for backoff
    env.setOnline(true);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(statuses.at(-1)).toBe('reconnecting');
    conn.close();
  });

  it('probes open sockets on visibilitychange resume and recovers dead sockets', async () => {
    const env = installBrowserEnv(true);
    const statuses: ConnectionStatus[] = [];
    const conn = new RoomConnection(
      'https://example.com',
      'ABCD',
      'Tester',
      { onStatus: (s) => statuses.push(s), onRoom: () => {}, onError: () => {} },
      { pingIntervalMs: 60_000, pongTimeoutMs: 7000, initialRetryMs: 300 },
    );

    await Promise.resolve();
    const ws1 = FakeWebSocket.instances[0];
    ws1.open();
    ws1.receive({ type: 'pong' });
    const pingsBefore = ws1.sent.length;

    // App backgrounded then foregrounded -> immediately sends liveness ping
    env.fakeDocument.setVisibility('hidden');
    env.fakeDocument.setVisibility('visible');
    expect(ws1.sent.length).toBe(pingsBefore + 1);
    expect(ws1.sent.at(-1)).toContain('"ping"');

    // No pong within 4s probe -> forces reconnect
    await vi.advanceTimersByTimeAsync(4000);
    expect(statuses.at(-1)).toBe('reconnecting');
    conn.close();
  });

  it('returns false from send() when closed or throwing, and cleans up all listeners on close()', async () => {
    const env = installBrowserEnv(true);
    const statuses: ConnectionStatus[] = [];
    const conn = new RoomConnection('https://example.com', 'ABCD', 'Tester', {
      onStatus: (s) => statuses.push(s),
      onRoom: () => {},
      onError: () => {},
    });

    await Promise.resolve();
    expect(conn.send({ type: 'ping' })).toBe(false);

    const ws1 = FakeWebSocket.instances[0];
    ws1.open();
    ws1.throwOnSend = true;
    expect(conn.send({ type: 'ping' })).toBe(false);
    expect(statuses.at(-1)).toBe('reconnecting');

    expect(env.fakeWindow.listenerCount('online')).toBe(1);
    expect(env.fakeWindow.listenerCount('offline')).toBe(1);
    expect(env.fakeDocument.listenerCount('visibilitychange')).toBe(1);

    conn.close();
    expect(statuses.at(-1)).toBe('closed');
    expect(env.fakeWindow.listenerCount('online')).toBe(0);
    expect(env.fakeWindow.listenerCount('offline')).toBe(0);
    expect(env.fakeDocument.listenerCount('visibilitychange')).toBe(0);
  });

  it('ships a compliant PWA manifest and non-blocking index.html', () => {
    const manifest = JSON.parse(readFileSync(resolve('public/manifest.webmanifest'), 'utf8')) as {
      id?: string;
      start_url?: string;
      display?: string;
      icons?: { src: string; purpose?: string }[];
    };
    expect(manifest.id).toBe('./');
    expect(manifest.start_url).toBe('./');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons?.length).toBeGreaterThanOrEqual(4);
    for (const icon of manifest.icons ?? []) {
      expect(icon.purpose).not.toBe('any maskable');
    }

    const html = readFileSync(resolve('index.html'), 'utf8');
    expect(html).not.toContain('googletagmanager.com');
    expect(html).toContain('id="app"');

    const swPlugin = readFileSync(resolve('vite.config.ts'), 'utf8');
    expect(swPlugin).toContain('ignoreVary: true');
    expect(swPlugin).toContain('isValidAppHtml');
    expect(swPlugin).toContain('isValidNonHtmlAsset');
    expect(swPlugin).toContain('unwrapRedirect');
    expect(swPlugin).toContain('SKIP_WAITING');
    expect(swPlugin).toContain('if (!self.registration.active) await self.skipWaiting()');
  });
});
