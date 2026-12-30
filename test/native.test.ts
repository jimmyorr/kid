import { afterEach, describe, expect, it, vi } from 'vitest';
import { initAnalytics } from '../src/ui/analytics';
import { isApp, sheetCloses } from '../src/ui/native';

afterEach(() => vi.unstubAllGlobals());

describe('isApp', () => {
  it('is false in a browser and true inside Capacitor', () => {
    expect(isApp()).toBe(false);
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
    expect(isApp()).toBe(true);
  });

  it("keeps the website's analytics script out of the app", () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});
    vi.stubGlobal('location', { hostname: 'king.cowneck.com' });
    initAnalytics();
    expect((window as { gtag?: unknown }).gtag).toBeUndefined();
  });
});

describe('sheetCloses', () => {
  it('closes on a long pull or a quick flick, not a small nudge', () => {
    expect(sheetCloses(120, 0)).toBe(true);
    expect(sheetCloses(50, 1)).toBe(true);
    expect(sheetCloses(50, 0.1)).toBe(false);
    expect(sheetCloses(-80, 1)).toBe(false);
  });
});
