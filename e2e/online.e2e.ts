import { expect, test } from '@playwright/test';
import { act, LocalRoom, savedGame, startGame } from './helpers';

test('an online room leaves the saved solo game alone, and leaving goes back to it', async ({ page, browser }) => {
  await startGame(page, 'manhattan&bots=human');
  const solo = await savedGame(page);
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  await page.locator('input[name=name]').fill('Jo');
  expect(await savedGame(page)).toEqual(solo);

  const guest = await (await browser.newContext()).newPage();
  await room.attach(guest);
  await guest.goto('/?room=ABCD');
  await act(page, 'mp-start').click();
  await expect(guest.locator('.board')).toBeVisible();
  await act(page, 'open-menu').click();
  await act(page, 'settings').click();
  await act(page, 'set-theme', '[data-v="dark"]').click();
  await act(page, 'settings-close').click();
  expect(await savedGame(page)).toEqual(solo);

  await act(page, 'open-menu').click();
  await act(page, 'menu').click();
  await act(page, 'leave-yes').click();
  await expect(page.locator('.board')).toBeVisible();
  await expect(page.locator('.mp-pill')).toHaveCount(0);
  expect(await savedGame(page)).toEqual(solo);
});

test('leaving an online game does not reopen a solo game the player had left', async ({ page, browser }) => {
  await startGame(page, 'manhattan&bots=human');
  await act(page, 'open-menu').click();
  await act(page, 'menu').click();
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  const guest = await (await browser.newContext()).newPage();
  await room.attach(guest);
  await guest.goto('/?room=ABCD');
  await act(page, 'mp-start').click();
  await expect(page.locator('.mp-pill')).toBeVisible();
  await act(page, 'open-menu').click();
  await expect(act(page, 'forfeit')).toHaveCount(0);
  await act(page, 'menu').click();
  await act(page, 'leave-yes').click();
  await expect(act(page, 'resume')).toBeVisible();
});

test('leaving the lobby frees the seat for someone else', async ({ page, browser }) => {
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  const join = async () => {
    const p = await (await browser.newContext()).newPage();
    await room.attach(p);
    await p.goto('/?room=ABCD');
    await expect(p.locator('.lobby-wait')).toBeVisible();
    return p;
  };
  const first = await join();
  await expect(act(page, 'mp-start')).toBeEnabled();
  await act(first, 'mp-leave').click();
  await expect(act(page, 'mp-copy')).toBeVisible();
  const second = await join();
  await expect(second.locator('input[name=name]')).toBeVisible();
  await expect(act(page, 'mp-start')).toBeEnabled();
});

test('joining by code with Enter, then leaving, goes back to Online', async ({ page }) => {
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/');
  await act(page, 'set-mode', '[data-v="online"]').click();
  await act(page, 'mp-join-open').click();
  await page.locator('input[name="join-code"]').pressSequentially('abcd');
  await page.keyboard.press('Enter');
  await act(page, 'mp-leave').click();
  await expect(act(page, 'mp-create')).toBeVisible();
});

for (const outcome of ['works', 'fails']) {
  test(`switching modes calls off a room that is still being created, when creating it ${outcome}`, async ({ page }) => {
    let answer = () => {};
    const closed = new Promise<void>((resolve) => (answer = resolve));
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    await page.route('**/api/rooms', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      await closed;
      return outcome === 'works' ? route.fulfill({ headers, json: { code: 'ABCD' } }) : route.fulfill({ status: 500, headers, json: { error: 'no' } });
    });
    await page.goto('/#manhattan&bots=human');
    await act(page, 'set-mode', '[data-v="online"]').click();
    await act(page, 'mp-create').click();
    await expect(act(page, 'mp-create')).toBeDisabled();
    await act(page, 'set-mode', '[data-v="pnp"]').click();
    await act(page, 'start').click();
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/rooms') && r.request().method() === 'POST');
    answer();
    await (await answered).finished();
    await page.waitForTimeout(200);
    await expect(page.locator('.board')).toBeVisible();
    await act(page, 'open-menu').click();
    await act(page, 'menu').click();
    await expect(act(page, 'start')).toBeVisible();
    await expect(page.locator('.mp-err')).toHaveCount(0);
  });
}

test('the room invites until everyone is in, then the same button starts the game', async ({ page, browser }) => {
  await page.setViewportSize({ width: 393, height: 852 - 59 - 34 });
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  const box = async (name: string) => (await act(page, name).boundingBox())!;
  const fits = () => page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  await expect(page.locator('.room-id')).toHaveText('ABCD');
  const share = await box('mp-copy');
  expect(await fits()).toBeLessThanOrEqual(0);

  // The Change sheet: a bot is offered for the third seat only.
  await act(page, 'mp-change').click();
  await act(page, 'mp-count', '[data-v="2"]').click();
  await expect(act(page, 'mp-count', '[data-v="2"]')).toBeFocused();
  await expect(page.locator('[data-act="mp-seat"][data-n="1"]')).toHaveCount(0);
  await expect(page.locator('.change-rows .player-row', { hasText: 'Player 2' })).toContainText('Joins by invite');
  const done = await box('change-close');
  await act(page, 'mp-seat', '[data-n="2"][data-v="bot"]').click();
  await act(page, 'mp-seat', '[data-n="2"][data-v="hard"]').click();
  await expect(act(page, 'mp-seat', '[data-n="2"][data-v="hard"]')).toBeChecked();
  await expect(act(page, 'mp-seat', '[data-n="2"][data-v="hard"]')).toBeFocused();
  expect(await box('change-close')).toEqual(done);
  await act(page, 'mp-count', '[data-v="1"]').click();
  await expect(page.locator('.change-rows .player-row', { hasText: 'Player 2' })).toBeVisible();
  expect(await box('change-close')).toEqual(done);
  await act(page, 'mp-count', '[data-v="2"]').click();
  await act(page, 'mp-seat', '[data-n="2"][data-v="bot"]').click();
  await act(page, 'mp-seat', '[data-n="2"][data-v="hard"]').click();
  await act(page, 'mp-map', '[data-v="italy"]').click();
  await page.keyboard.press('Escape');
  await expect(act(page, 'mp-change')).toBeFocused();
  await expect(page.locator('.room-game')).toContainText('Italy');
  await expect(page.locator('.player-row')).toHaveCount(3);
  await expect(page.locator('.player-row').nth(1)).toContainText('Waiting to join');
  await expect(page.locator('.player-row').nth(2)).toContainText('Hard');
  await expect(page.locator('.player-row').nth(2)).toContainText('Bot 1');
  expect(await box('mp-copy')).toEqual(share);
  expect(await fits()).toBeLessThanOrEqual(0);

  // Someone joining while the host types a name leaves the field alone.
  await page.locator('input[name=name]').pressSequentially('Ji');
  const guest = await (await browser.newContext()).newPage();
  await room.attach(guest);
  await guest.goto('/?room=ABCD');
  await expect(act(page, 'mp-start')).toBeDisabled(); // For a moment, so a tap on Share can't start the game.
  await expect(act(page, 'mp-start')).toBeEnabled();
  expect(await box('mp-start')).toEqual(share);
  await expect(page.locator('input[name=name]')).toBeFocused();
  await page.keyboard.type('m');
  await page.keyboard.press('Enter');
  await expect(guest.locator('.room-cap')).toHaveText('Jim’s room');
  await expect(guest.locator('.lobby-wait')).toHaveText('Waiting for Jim to start');
  await expect(act(guest, 'mp-change')).toHaveCount(0);

  // A lost connection goes back to inviting.
  await guest.goto('about:blank');
  await expect(act(page, 'mp-copy')).toBeEnabled();
  await expect(page.locator('.player-row').nth(1)).toContainText('Away');
  await expect(page.locator('.room-hint')).toContainText('is away');
  expect(await box('mp-copy')).toEqual(share);

  // The host can put a bot in that seat instead of waiting.
  await act(page, 'mp-change').click();
  const row = page.locator('.change-rows .player-row').nth(2);
  await expect(row).toContainText('Away');
  await row.getByRole('button', { name: 'Use a bot' }).click();
  await expect(act(page, 'mp-seat', '[data-n="1"][data-v="bot"]')).toBeChecked();
  await expect(page.locator('.change-rows .seat-name')).toHaveText(['Jim', 'Bot 1', 'Bot 2']);
  await page.keyboard.press('Escape');
  await expect(act(page, 'mp-start')).toBeEnabled();
});

test('a wrong room code can be corrected', async ({ page }) => {
  await page.routeWebSocket(/\/api\/rooms\//, (ws) => {
    ws.onMessage(() => ws.send(JSON.stringify({ type: 'error', message: 'Room not found.', code: 'room_not_found' })));
  });
  await page.goto('/?room=ABCD');
  await act(page, 'mp-retry').click();
  await expect(page.locator('input[name=join-code]')).toBeFocused();
  await expect(page.locator('input[name=join-code]')).toHaveValue('ABCD');
  await expect(page).not.toHaveURL(/room=/);
  await page.keyboard.type('ABCE');
  await expect(page.locator('input[name=join-code]')).toHaveValue('ABCE');
});

test('when seat 2 leaves, the third player moves up', async ({ page, browser }) => {
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  await act(page, 'mp-change').click();
  await act(page, 'mp-count', '[data-v="2"]').click();
  await act(page, 'change-close').click();
  const join = async (name: string) => {
    const p = await (await browser.newContext()).newPage();
    await room.attach(p);
    await p.goto('/?room=ABCD');
    await p.locator('input[name=name]').fill(name);
    await p.keyboard.press('Enter');
    await expect(page.locator('.lobby')).toContainText(name);
    return p;
  };
  const ann = await join('Ann');
  const bob = await join('Bob');
  await act(ann, 'mp-leave').click();
  await expect(page.locator('.player-row').nth(1)).toContainText('Bob');
  await expect(page.locator('.player-row').nth(2)).toContainText('Waiting to join');
  await expect(bob.locator('.player-row').nth(1).locator('input')).toHaveValue('Bob');
  // Two players will do: Bob stays, and can play.
  await act(page, 'mp-change').click();
  await act(page, 'mp-count', '[data-v="1"]').click();
  await act(page, 'change-close').click();
  await act(page, 'mp-start').click();
  await expect(bob.locator('.board')).toBeVisible();
  await expect(bob.locator('.players')).toContainText('Bob');
});
