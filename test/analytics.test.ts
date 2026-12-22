import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('queues commands as `arguments` objects, which is all that gtag.js reads', async () => {
  const win: { dataLayer?: unknown[]; addEventListener: () => void } = { addEventListener: () => {} };
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', { querySelector: () => ({}) });
  vi.stubGlobal('location', { hostname: 'kid.cowneck.com' });
  const { initAnalytics, trackRulesOpen } = await import('../src/ui/analytics');
  initAnalytics();
  trackRulesOpen(true);
  const last = win.dataLayer!.at(-1) as IArguments;
  expect(Object.prototype.toString.call(last)).toBe('[object Arguments]');
  expect([...last]).toEqual(['event', 'rules_open', { in_game: true }]);
});
