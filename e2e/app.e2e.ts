import { expect, test, type Page } from '@playwright/test';
import { act, LocalRoom, startGame } from './helpers';

// The iOS app's own behavior, with a stand-in for what Capacitor's shell adds before the page loads.
// Plugin calls are recorded instead of reaching a phone.
test.use({ viewport: { width: 393, height: 852 }, hasTouch: true });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    const methods = (...names: string[]) => names.map((name) => ({ name, rtype: 'promise' }));
    Object.assign(window, {
      calls,
      webkit: { messageHandlers: { bridge: { postMessage() {} } } },
      Capacitor: {
        isNativePlatform: () => true,
        PluginHeaders: [
          { name: 'SystemBars', methods: methods('setStyle') },
          { name: 'Haptics', methods: methods('impact', 'notification') },
          { name: 'Keyboard', methods: methods('setAccessoryBarVisible') },
          { name: 'Share', methods: methods('share') },
          { name: 'SplashScreen', methods: methods('hide') },
        ],
        nativePromise: async (plugin: string, method: string, o: unknown) => void calls.push(`${plugin}.${method} ${JSON.stringify(o)}`),
      },
    });
  });
});

const calls = (page: Page) => page.evaluate(() => (window as unknown as { calls: string[] }).calls);

async function dragSheet(page: Page, dy: number) {
  const box = (await page.locator('.overlay .rules-head').boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 12 + dy, { steps: 5 });
  // Rest before letting go, so this is a drag and not a flick.
  await page.waitForTimeout(80);
  await page.mouse.move(x, box.y + 13 + dy);
  await page.mouse.up();
}

test('the launch screen lifts and invites open the share sheet with the website link', async ({ page }) => {
  const room = await LocalRoom.open('ABCD');
  await room.attach(page);
  await page.goto('/?room=ABCD');
  await expect.poll(() => calls(page)).toContainEqual(expect.stringContaining('SplashScreen.hide'));
  await page.locator('.mp-copy', { hasText: 'Share invite link' }).click();
  await expect.poll(() => calls(page)).toContain('Share.share {"url":"https://king.cowneck.com/?room=ABCD"}');
});

test('settings is a sheet with switches that a pull down closes', async ({ page }) => {
  await startGame(page, 'manhattan&bots=human');
  await act(page, 'open-menu').click();
  await act(page, 'settings').click();
  const sheet = page.locator('.settings-modal');
  await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height); }).toBe(852);
  const schematic = page.getByRole('switch', { name: 'Schematic' });
  await schematic.click();
  await expect(schematic).toBeChecked();
  await expect.poll(() => calls(page)).toContain('Haptics.impact {"style":"LIGHT"}');
  await dragSheet(page, 40);
  await expect(sheet).toBeVisible();
  await dragSheet(page, 160);
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.board')).toBeVisible();
});

test('settings and rules slide up without a jump, with no visible close button', async ({ page }) => {
  await page.goto('/');
  for (const name of ['settings', 'rules']) {
    // Focusing a control inside a sheet that is still below the screen used to scroll the sheet up mid-slide.
    const path = await page.evaluate(async (name) => {
      document.querySelector<HTMLElement>(`[data-act="${name}"]`)!.click();
      const tops: number[] = [];
      for (const start = performance.now(); performance.now() - start < 450; ) {
        tops.push(document.querySelector('.overlay .end')!.getBoundingClientRect().top);
        await new Promise(requestAnimationFrame);
      }
      return { tops, scrolled: document.querySelector('.overlay')!.scrollTop };
    }, name);
    expect(path.scrolled).toBe(0);
    expect(path.tops).toEqual([...path.tops].sort((a, b) => b - a));
    expect(path.tops[0]).toBeGreaterThan(800);
    // Still there for VoiceOver.
    const close = page.getByRole('button', { name: `Close ${name}` });
    await expect(close).toHaveCSS('opacity', '0');
    await close.evaluate((el: HTMLElement) => el.click());
    await expect(page.locator('.overlay')).toHaveCount(0);
  }
});
