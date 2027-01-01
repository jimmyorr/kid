import { readFileSync } from 'node:fs';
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

test('the tutorial opened mid-game leads back to that game', async ({ page }) => {
  await startGame(page, 'italy&bots=human');
  const before = await savedGame(page);
  await act(page, 'open-menu').click();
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
  await act(page, 'set-mode', '[data-v="pnp"]').click();
  await expect(page.locator('.seat-who')).toHaveText('Human');
  await page.getByRole('radio', { name: 'Bot' }).click();
  await act(page, 'set-third', '[data-v="hard"]').click();
  await page.getByLabel('Opponent 1 name').fill('Sam');
  await act(page, 'start').click();
  await expect(page.locator('.players')).toContainText('Sam');
  const saved = JSON.stringify(await savedGame(page));
  expect(saved).toContain('"italy"');
  expect(saved).toMatch(/"advanced":true/);
  expect((await savedGame(page))!.players.map((p) => p.bot)).toEqual([null, null, 'hard']);
});

test('every mode fits an iPhone 15 with three players', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 - 59 - 34 });
  await page.goto('/');
  for (const mode of ['pnp', 'online', 'solo']) {
    await act(page, 'set-mode', `[data-v="${mode}"]`).click();
    await expect(act(page, 'set-mode', `[data-v="${mode}"]`)).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  }
  // The third seat as a bot adds a line for its level.
  await act(page, 'set-mode', '[data-v="online"]').click();
  await expect(page.locator('.seat-who')).toHaveText('Joins by invite');
  await page.getByRole('radio', { name: 'Bot' }).click();
  await act(page, 'set-third', '[data-v="hard"]').click({ trial: true });
  await act(page, 'set-advanced').click({ trial: true });
  await act(page, 'mp-create').click({ trial: true });
  await expect(act(page, 'mp-create')).toBeInViewport({ ratio: 1 });
});

test('the keyboard leaves the name being typed in view', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/');
  const name = page.getByLabel('Opponent 2 name');
  await name.click();
  // The iOS app shortens the page by the keyboard's height.
  await page.setViewportSize({ width: 393, height: 516 });
  await expect(name).toBeFocused();
  await expect(name).toBeInViewport({ ratio: 1 });
  await page.keyboard.type('Sam');
  await name.click({ trial: true }); // Fails if something covers it.
  // Starting with the keyboard still up must not pick the small-phone board.
  await act(page, 'start').click();
  await page.setViewportSize({ width: 393, height: 852 });
  await expect(page.locator('.players')).toContainText('Sam');
  await expect(page.locator('.map.schematic, .schematic')).toHaveCount(0);
});

test('picking a mode, player count or bot moves nothing on the setup screen', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 - 59 - 34 });
  await startGame(page, 'manhattan&bots=easy');
  await act(page, 'open-menu').click();
  for (const resume of [true, false]) {
    if (resume) await act(page, 'menu').click();
    else {
      await page.evaluate(() => localStorage.removeItem('kid.save.v1'));
      await page.goto('/');
    }
    await expect(act(page, 'resume')).toHaveCount(resume ? 1 : 0);
    const top = (name: string) => act(page, name).evaluate((el) => el.getBoundingClientRect().top + scrollY);
    const tops = () => Promise.all(['set-map', 'set-mode', 'set-advanced', 'set-count'].map(top));
    const before = await tops();
    for (const mode of ['pnp', 'online']) {
      await act(page, 'set-mode', `[data-v="${mode}"]`).click();
      await act(page, 'set-count', '[data-v="1"]').click();
      const go = mode === 'pnp' ? 'start' : 'mp-create';
      const goTop = await top(go);
      await act(page, 'set-count', '[data-v="2"]').click();
      for (const who of ['bot', 'human']) {
        await act(page, 'set-third', `[data-v="${who}"]`).click();
        expect(await tops()).toEqual(before);
        expect(Math.abs((await top(go)) - goTop)).toBeLessThan(1);
        expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
      }
    }
    await act(page, 'set-mode', '[data-v="solo"]').click();
    expect(await tops()).toEqual(before);
  }
});

test('Online takes a room code, and the picked mode is remembered', async ({ page }) => {
  await page.goto('/');
  await act(page, 'set-mode', '[data-v="online"]').click();
  await expect(act(page, 'start')).toHaveCount(0);
  await act(page, 'mp-join-open').click();
  await expect(page.locator('input[name="join-code"]')).toBeFocused();
  await expect(act(page, 'mp-join')).toBeDisabled();
  await page.locator('input[name="join-code"]').fill('abcd');
  await expect(act(page, 'mp-join')).toBeEnabled();
  await page.reload();
  await expect(act(page, 'mp-create')).toBeVisible();
});

test('Play again repeats a solo game, even with Online picked since', async ({ page }) => {
  await startGame(page, 'manhattan&bots=hard');
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('kid.setup.v1')!);
    localStorage.setItem('kid.setup.v1', JSON.stringify({ ...s, mode: 'online' }));
  });
  await editGame(page, (s) => { s.current = 0; });
  await act(page, 'open-menu').click();
  await act(page, 'forfeit').click();
  await act(page, 'forfeit-yes').click();
  await act(page, 'start').click();
  await expect.poll(async () => (await savedGame(page))?.end ?? null).toBeNull();
  expect((await savedGame(page))!.players.map((p) => p.bot)).toEqual([null, 'hard']);
});

test('the menu leads to rules, settings and out of the game', async ({ page }) => {
  await startGame(page, 'manhattan&bots=human');
  const open = act(page, 'open-menu');
  await open.click();
  await act(page, 'rules').click();
  await expect(page.locator('.menu-modal')).toHaveCount(0);
  await act(page, 'rules-close').click();
  await expect(open).toBeFocused();
  await open.click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.overlay')).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await act(page, 'menu').click();
  await expect(act(page, 'start')).toBeVisible();
  await expect(page.locator('.overlay')).toHaveCount(0);
});

test('a game you leave waits on the setup screen, and resumes where it was', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 - 59 - 34 });
  await startGame(page, 'manhattan&bots=human,easy');
  const before = await savedGame(page);
  await act(page, 'open-menu').click();
  await act(page, 'menu').click();
  await expect(act(page, 'resume')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  // Changing the setup doesn't touch it, and neither does closing the app or a look at the tutorial.
  await act(page, 'set-map', '[data-v="italy"]').click();
  await act(page, 'tutorial').click();
  await act(page, 'tut-exit').click();
  await page.reload();
  await act(page, 'resume').click();
  await expect(page.locator('.board')).toBeVisible();
  expect(await savedGame(page)).toEqual(before);
  await page.reload();
  await expect(page.locator('.board')).toBeVisible();
});

test('leaving during a bot turn, then resuming, lets the bot play', async ({ page }) => {
  await startGame(page, 'manhattan&bots=easy');
  await editGame(page, (s) => { s.current = 1; });
  await act(page, 'open-menu').click();
  await act(page, 'menu').click();
  const seq = (await savedGame(page))!.log.length;
  await act(page, 'resume').click();
  await expect.poll(async () => (await savedGame(page))!.log.length, { timeout: 10_000 }).toBeGreaterThan(seq);
});

test('forfeiting asks first, then ends the game as a loss', async ({ page }) => {
  await startGame(page, 'manhattan&bots=easy');
  await editGame(page, (s) => { s.current = 0; });
  const forfeit = async () => {
    await act(page, 'open-menu').click();
    await act(page, 'forfeit').click();
  };
  await forfeit();
  await act(page, 'leave-no').click();
  expect((await savedGame(page))!.end).toBeNull();
  await forfeit();
  await act(page, 'forfeit-yes').click();
  await expect(page.locator('.result')).toContainText('Bot 1 wins');
  await expect(page.locator('.result')).toContainText('You forfeited.');
  expect((await savedGame(page))!.end).toMatchObject({ kind: 'forfeit', winners: [1], forfeitedBy: 0 });
  await act(page, 'open-menu').click();
  await expect(act(page, 'forfeit')).toHaveCount(0);
  await page.locator('.menu-modal [data-act="menu"]').click();
  await expect(act(page, 'start')).toBeVisible();
  await expect(act(page, 'resume')).toHaveCount(0);
});

test('a finished game does not come back when the app is reopened', async ({ page }) => {
  await startGame(page, 'manhattan&bots=easy');
  await editGame(page, (s) => { s.current = 0; });
  await act(page, 'open-menu').click();
  await act(page, 'forfeit').click();
  await act(page, 'forfeit-yes').click();
  await expect(page.locator('.result')).toBeVisible();
  await page.reload();
  await expect(act(page, 'start')).toBeVisible();
  await expect(page.locator('.result')).toHaveCount(0);
  await expect(act(page, 'resume')).toHaveCount(0);
});

test('settings links to the privacy policy, and the page is there', async ({ page, request }) => {
  await page.goto('/');
  await act(page, 'settings').click();
  await expect(page.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', 'https://king.cowneck.com/privacy.html');
  expect(await (await request.get('/privacy.html')).text()).toContain('<h1>Privacy policy</h1>');
});

test('settings links to the map credits, and the page is there', async ({ page, request }) => {
  await page.goto('/');
  await act(page, 'settings').click();
  await expect(page.getByRole('link', { name: 'Map credits' })).toHaveAttribute('href', 'https://king.cowneck.com/credits.html');
  expect(await (await request.get('/credits.html')).text()).toContain('<h1>Map credits</h1>');
});

test('settings shows the version from package.json', async ({ page }) => {
  await page.goto('/');
  await act(page, 'settings').click();
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  await expect(page.locator('.app-version')).toHaveText(`King of Cowneck v${version}`);
});
