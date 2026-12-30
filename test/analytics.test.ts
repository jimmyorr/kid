import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('queues commands as `arguments` objects, which is all that gtag.js reads', async () => {
  const win: { dataLayer?: unknown[]; addEventListener: () => void } = { addEventListener: () => {} };
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', { querySelector: () => ({}) });
  vi.stubGlobal('location', { hostname: 'king.cowneck.com', href: 'https://king.cowneck.com/?room=ABCD&utm_source=x' });
  const { initAnalytics, trackRulesOpen } = await import('../src/ui/analytics');
  initAnalytics();
  expect([...(win.dataLayer!.at(-1) as IArguments)][2]).toEqual({ page_location: 'https://king.cowneck.com/?utm_source=x' });
  trackRulesOpen(true);
  const last = win.dataLayer!.at(-1) as IArguments;
  expect(Object.prototype.toString.call(last)).toBe('[object Arguments]');
  expect([...last]).toEqual(['event', 'rules_open', { in_game: true }]);
});

it('sends events to Firebase in the app, with booleans as text like gtag', async () => {
  const logEvent = vi.fn(async () => {});
  vi.doMock('../src/ui/nativeShell', () => ({ logEvent }));
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
  const { trackRulesOpen } = await import('../src/ui/analytics');
  trackRulesOpen(true);
  await vi.waitFor(() => expect(logEvent).toHaveBeenCalledWith('rules_open', { in_game: 'true' }));
});
