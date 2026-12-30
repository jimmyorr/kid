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
  await act(page, 'settings').click();
  await act(page, 'set-theme', '[data-v="dark"]').click();
  await act(page, 'settings-close').click();
  expect(await savedGame(page)).toEqual(solo);

  await act(page, 'menu').click();
  await act(page, 'leave-yes').click();
  await expect(page.locator('.board')).toBeVisible();
  await expect(page.locator('.mp-pill')).toHaveCount(0);
  expect(await savedGame(page)).toEqual(solo);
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

test('joining by code with Enter, then leaving, does not reopen Play online', async ({ page }) => {
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/');
  await act(page, 'online').click();
  await page.locator('input[name="join-code"]').pressSequentially('abcd');
  await page.keyboard.press('Enter');
  await act(page, 'mp-leave').click();
  await expect(act(page, 'start')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const outcome of ['works', 'fails']) {
  test(`closing Play online calls off a room that is still being created, when creating it ${outcome}`, async ({ page }) => {
    let answer = () => {};
    const closed = new Promise<void>((resolve) => (answer = resolve));
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    await page.route('**/api/rooms', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      await closed;
      return outcome === 'works' ? route.fulfill({ headers, json: { code: 'ABCD' } }) : route.fulfill({ status: 500, headers, json: { error: 'no' } });
    });
    await page.goto('/#manhattan&bots=human');
    await act(page, 'online').click();
    await act(page, 'mp-create').click();
    await expect(act(page, 'mp-create')).toBeDisabled();
    await page.keyboard.press('Escape');
    await act(page, 'start').click();
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/rooms') && r.request().method() === 'POST');
    answer();
    await (await answered).finished();
    await page.waitForTimeout(200);
    await expect(page.locator('.board')).toBeVisible();
    await act(page, 'menu').click();
    await act(page, 'leave-yes').click();
    await expect(act(page, 'start')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('inside the iOS app, the invite link points at the website', async ({ page }) => {
  await page.addInitScript(() => {
    // What Capacitor's iOS shell adds before the page loads. @capacitor/core looks for the second one.
    Object.assign(window, { Capacitor: { isNativePlatform: () => true }, webkit: { messageHandlers: { bridge: { postMessage() {} } } } });
    navigator.clipboard.writeText = async (s) => void ((window as { copied?: string }).copied = s);
  });
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  await act(page, 'mp-copy').click();
  expect(await page.evaluate(() => (window as { copied?: string }).copied)).toBe('https://kid.cowneck.com/?room=ABCD');
});
