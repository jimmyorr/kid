import { expect, type Page } from '@playwright/test';
import type { GameState } from '../src/engine/types';
import type { SerializedGameState } from '../src/mp/protocol';
import { createRoom } from '../src/mp/room';
import { FakeSocket, FakeState } from '../test/fakeRuntime';
import { GameRoom } from '../worker/src/index';

const SAVE_KEY = 'kid.save.v1';

export const act = (page: Page, name: string, extra = '') => page.locator(`[data-act="${name}"]${extra}`).first();
export const card = (page: Page, name: string) => page.locator('.card', { hasText: name }).first();
export const region = (page: Page, r: number) => page.locator(`g[data-act="region"][data-n="${r}"]`);
export const chip = (page: Page, r: number, f: number) => page.locator(`g[data-act="chip"][data-n="${r}"][data-f="${f}"]`);
/** Clicks a board element by event: pieces overlap their region, so its center may be covered. */
export const tap = async (target: ReturnType<typeof region>) => {
  await expect(target).toHaveClass(/clickable/);
  await target.dispatchEvent('click');
};

/** Starts a local game from a setup link, such as `manhattan&bots=human`. */
export async function startGame(page: Page, setup: string) {
  await page.goto(`/#${setup}`);
  await act(page, 'start').click();
  await expect(page.locator('.board')).toBeVisible();
}

export const savedGame = (page: Page) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null') as SerializedGameState | null, SAVE_KEY);

/** Edits the saved game and reloads into it. */
export async function editGame(page: Page, edit: (s: SerializedGameState) => void) {
  const s = (await savedGame(page))!;
  edit(s);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [SAVE_KEY, JSON.stringify(s)] as const);
  await page.reload();
  await expect(page.locator('.board')).toBeVisible();
}

export const followers = (s: Pick<GameState, 'regions'> | null) => s?.regions.map((r) => r.followers);

/** The real room code on in-memory storage. Pages reach it instead of the live server. */
export class LocalRoom {
  private state = new FakeState();
  private room = new GameRoom(this.state);

  static async open(code: string) {
    const r = new LocalRoom();
    await r.state.storage.put('room', createRoom(code, 'japan', [{ kind: 'human' }, { kind: 'human' }]));
    return r;
  }

  async attach(page: Page) {
    await page.routeWebSocket(/\/api\/rooms\//, (ws) => {
      const socket = new FakeSocket();
      socket.send = (m) => ws.send(m);
      this.state.sockets.push(socket);
      const server = socket as unknown as WebSocket;
      ws.onMessage((m) => this.room.webSocketMessage(server, String(m)));
      ws.onClose(async () => {
        socket.close();
        await this.room.webSocketClose(server);
      });
    });
  }
}
