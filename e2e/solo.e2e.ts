import { expect, test } from '@playwright/test';
import { act, card, chip, editGame, followers, region, savedGame, startGame, tap } from './helpers';

test('a full turn against a bot, then undo', async ({ page }) => {
  await startGame(page, 'manhattan&bots=human');
  const before = await savedGame(page);
  await card(page, 'Place 3').click();
  for (let i = 0; i < 3; i++) await tap(region(page, i));
  await expect(card(page, 'Place 3')).toBeVisible();
  await expect(page.locator('.prompt-text')).toContainText('pick any follower');
  await tap(page.locator('g.chip.clickable').first());
  await expect(page.locator('.prompt-text')).toContainText('Player');
  expect((await savedGame(page))!.seq).toBe(1);
  await act(page, 'undo').click();
  expect(followers(await savedGame(page))).toEqual(followers(before));
});

test('a bot takes its turn', async ({ page }) => {
  await startGame(page, 'manhattan&bots=easy');
  await editGame(page, (s) => void (s.current = 0));
  await act(page, 'pass').click();
  await expect.poll(async () => (await savedGame(page))!.log.length, { timeout: 10_000 }).toBeGreaterThan(2);
});

test('Place 3 with an empty supply asks before it is played', async ({ page }) => {
  await startGame(page, 'manhattan&bots=human');
  await editGame(page, (s) => void (s.supply = [0, 0, 0]));
  await card(page, 'Place 3').click();
  await expect(page.locator('.card')).toHaveCount(8);
  await act(page, 'confirm').click();
  await expect(page.locator('.prompt-text')).toContainText('pick any follower');
});

test('an Advanced card with only one possible play still needs a tap', async ({ page }) => {
  await startGame(page, 'manhattan&bots=human&advanced=on');
  await editGame(page, (s) => {
    const last = s.order[7].region;
    s.order.forEach((o, i) => (o.resolved = i < 7));
    s.regions.forEach((r, i) => i !== last && ((r.marker = 0), (r.followers = [0, 0, 0])));
    s.showdowns = s.order.slice(0, 7).map((o) => ({ region: o.region, winner: 0 }));
    s.supply = [9, 1, 1];
    s.players[s.current].hand = [{ kind: 'underdog' }, { kind: 'gather' }];
  });
  await card(page, 'Underdog').click();
  expect((await savedGame(page))!.seq).toBe(0);
  await act(page, 'pick').click();
  await expect.poll(async () => (await savedGame(page))!.seq).toBe(1);
});

test('Hints do not give away a rival’s Wildcard', async ({ page }) => {
  await startGame(page, 'manhattan&bots=normal&advanced=on&hints=on');
  await editGame(page, (s) => {
    s.current = 0;
    const o = s.order[0];
    o.resolved = true;
    s.regions[o.region] = { followers: [0, 0, 0], marker: 0 };
    s.showdowns = [{ region: o.region, winner: 0 }];
    s.players.forEach((p) => ((p.court = [2, 1, 1]), (p.hand = [{ kind: 'gather' }])));
    s.players[1].hand.push({ kind: 'wildcard' });
  });
  await expect(page.locator('.st-row', { hasText: 'If it ended now' })).toContainText('You and Bot 1');
});

test('the tutorial opened mid-game leads back to that game', async ({ page }) => {
  await startGame(page, 'italy&bots=human');
  const before = await savedGame(page);
  await act(page, 'rules').click();
  await act(page, 'tutorial').click();
  await card(page, 'Rally Red').click();
  await tap(region(page, 1));
  await tap(chip(page, 3, 0));
  await act(page, 'pass').click({ timeout: 10_000 });
  await page.locator('.card.tut-focus').click({ timeout: 10_000 });
  await tap(chip(page, 2, 2));
  await tap(chip(page, 3, 0));
  await tap(chip(page, 3, 1));
  await act(page, 'pass').click({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Keep playing' }).click({ timeout: 10_000 });
  await expect(page.locator('.players')).toContainText('Player 2');
  expect(await savedGame(page)).toEqual(before);
});

test('phone layout shows the board and cards without errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 393, height: 852 });
  for (const map of ['cowneck', 'long-island', 'japan']) {
    await page.goto('about:blank');
    await startGame(page, `${map}&bots=human`);
    await expect(page.locator('svg.map.rot')).toBeVisible();
    await expect(page.locator('.card')).toHaveCount(8);
  }
  expect(errors).toEqual([]);
});

test('the setup screen fits an iPhone 15 and its picks reach the game', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 - 59 - 34 });
  await page.goto('/#manhattan&bots=normal,normal');
  await expect(page.locator('.map-grid svg')).toHaveCount(9);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  await act(page, 'set-map', '[data-v="italy"]').locator('svg').click();
  const advanced = page.getByRole('switch', { name: 'Advanced' });
  await advanced.click();
  await expect(advanced).toBeChecked();
  await expect(advanced).toBeFocused();
  await act(page, 'set-bot', '[data-n="0"][data-v="human"]').click();
  await page.getByLabel('Opponent 1 name').fill('Sam');
  await act(page, 'start').click();
  await expect(page.locator('.players')).toContainText('Sam');
  const saved = JSON.stringify(await savedGame(page));
  expect(saved).toContain('"italy"');
  expect(saved).toMatch(/"advanced":true/);
});

test('Play online opens, takes a room code and closes', async ({ page }) => {
  await page.goto('/');
  await act(page, 'online').click();
  await expect(act(page, 'mp-create')).toBeFocused();
  await expect(act(page, 'mp-join')).toBeDisabled();
  await page.locator('input[name="join-code"]').fill('abcd');
  await expect(act(page, 'mp-join')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(act(page, 'online')).toBeFocused();
});

test('settings links to the privacy policy, and the page is there', async ({ page, request }) => {
  await page.goto('/');
  await act(page, 'settings').click();
  await expect(page.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', 'https://king.cowneck.com/privacy.html');
  expect(await (await request.get('/privacy.html')).text()).toContain('<h1>Privacy policy</h1>');
});
