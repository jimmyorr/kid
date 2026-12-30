import { afterEach, describe, expect, it, vi } from 'vitest';
import { takeMovedData } from '../src/ui/moved';

afterEach(() => vi.unstubAllGlobals());

function open(sent: unknown, referrer: string, stored: Record<string, string> = {}) {
  const store = new Map(Object.entries(stored));
  const replaceState = vi.fn();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.stubGlobal('location', { pathname: '/', search: '?room=ABCD', hash: `#moved=${encodeURIComponent(JSON.stringify(sent))}` });
  vi.stubGlobal('document', { referrer });
  vi.stubGlobal('history', { replaceState });
  takeMovedData();
  return { store, address: replaceState.mock.calls[0]?.[2] };
}

const OLD = 'https://kid.cowneck.com/';

describe('takeMovedData', () => {
  it('takes saved data from the old address and restores the original link', () => {
    const { store, address } = open({ hash: '#daily', data: { 'kid.save.v1': 'game', other: 'x' } }, OLD);
    expect(store.get('kid.save.v1')).toBe('game');
    expect(store.has('other')).toBe(false);
    expect(address).toBe('/?room=ABCD#daily');
  });

  it('never replaces what is already saved here, and only runs once', () => {
    expect(open({ data: { 'kid.save.v1': 'old' } }, OLD, { 'kid.save.v1': 'new' }).store.get('kid.save.v1')).toBe('new');
    expect(open({ data: { 'kid.save.v1': 'old' } }, OLD, { 'kid.moved.v1': '1' }).store.has('kid.save.v1')).toBe(false);
  });

  it('ignores saved data in links from anywhere else', () => {
    for (const referrer of ['', 'https://evil.example/']) {
      const { store, address } = open({ hash: '', data: { 'kid.save.v1': 'planted' } }, referrer);
      expect(store.size).toBe(0);
      expect(address).toBe('/?room=ABCD');
    }
  });
});
