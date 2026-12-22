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
