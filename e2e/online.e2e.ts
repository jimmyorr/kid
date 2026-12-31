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
  await expect(act(page, 'mp-start')).toBeDisabled();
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

test('the lobby offers a bot for the third seat only', async ({ page, browser }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  const startTop = (await act(page, 'mp-start').boundingBox())!.y;
  await act(page, 'mp-count', '[data-v="2"]').click();
  await expect(page.locator('[data-act="mp-seat"][data-n="1"]')).toHaveCount(0);
  await expect(page.locator('.player-row').nth(1)).toContainText('Waiting for player…');
  await act(page, 'mp-seat', '[data-n="2"][data-v="bot"]').click();
  await act(page, 'mp-seat', '[data-n="2"][data-v="hard"]').click();
  await expect(act(page, 'mp-seat', '[data-n="2"][data-v="hard"]')).toBeChecked();
  await expect(act(page, 'mp-seat', '[data-n="2"][data-v="hard"]')).toBeFocused();
  // Rows come and go without moving Start game.
  expect((await act(page, 'mp-start').boundingBox())!.y).toBeCloseTo(startTop, 0);
  await expect(act(page, 'mp-start')).toBeDisabled();
  const guest = await (await browser.newContext()).newPage();
  await room.attach(guest);
  await guest.goto('/?room=ABCD');
  await expect(guest.locator('.player-row').nth(2)).toContainText('Bot');
  await expect(act(guest, 'mp-seat')).toHaveCount(0);
  await expect(act(page, 'mp-start')).toBeEnabled();
  await act(page, 'mp-seat', '[data-n="2"][data-v="human"]').click();
  await expect(act(page, 'mp-start')).toBeDisabled();
  await act(page, 'mp-count', '[data-v="1"]').click();
  await expect(page.locator('.player-row')).toHaveCount(2);
  await expect(act(page, 'mp-count', '[data-v="1"]')).toBeFocused();
  await expect(act(page, 'mp-start')).toBeEnabled();
});
