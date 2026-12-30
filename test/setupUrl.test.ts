import { describe, expect, it } from 'vitest';
import { isLocalDevHost, opponents, parseRoomLink, parseSetupUrl, sanitizeSetup, stripSetupUrl, withSetupUrl } from '../src/ui/setupUrl';

describe('parseSetupUrl', () => {
  it('returns null when there are no recognized setup params', () => {
    expect(parseSetupUrl('')).toBeNull();
    expect(parseSetupUrl('#')).toBeNull();
    expect(parseSetupUrl('#unknown')).toBeNull();
    expect(parseSetupUrl('', '?foo=bar')).toBeNull();
  });

  it('supports bare map slug anchors', () => {
    expect(parseSetupUrl('#cowneck')).toEqual({ mapId: 'port-washington' });
    expect(parseSetupUrl('#manhattan')).toEqual({ mapId: 'manhattan' });
    expect(parseSetupUrl('#Japan')).toEqual({ mapId: 'japan' });
    expect(parseSetupUrl('#long-island')).toEqual({ mapId: 'long-island' });
    expect(parseSetupUrl('#long_island')).toEqual({ mapId: 'long-island' });
    expect(parseSetupUrl('#/manhattan')).toEqual({ mapId: 'manhattan' });
  });

  it('combines bare map slug with extra anchor params', () => {
    expect(parseSetupUrl('#japan&bots=hard,human&schematic')).toEqual({
      mapId: 'japan',
      bots: ['hard', 'human'],
      schematic: true,
    });
  });

  it('parses all setup fields from hash or query string', () => {
    expect(
      parseSetupUrl('#map=manhattan&name=Jimmy&bots=easy,hard&botNames=Gatsby,Daisy&palette=vintage&theme=dark&schematic=1&sound=off'),
    ).toEqual({
      mapId: 'manhattan',
      name: 'Jimmy',
      bots: ['easy', 'hard'],
      botNames: ['Gatsby', 'Daisy'],
      palette: 'vintage',
      theme: 'dark',
      schematic: true,
      sound: false,
    });
    expect(parseSetupUrl('', '?map=Long%20Island&bot=hard&schematic=false')).toEqual({
      mapId: 'long-island',
      bots: ['hard'],
      schematic: false,
    });
  });

  it('lets hash params override query params', () => {
    expect(parseSetupUrl('#japan&bots=hard', '?map=manhattan&bots=easy,normal&name=Jimmy')).toEqual({
      mapId: 'japan',
      bots: ['hard'],
      name: 'Jimmy',
    });
  });

  it('clamps bot count to 2, name length to 20, and ignores invalid values', () => {
    expect(
      parseSetupUrl('#map=nowhere&bots=easy,bogus,hard,normal&name=1234567890123456789012345&theme=neon&palette=neon'),
    ).toEqual({
      bots: ['easy', 'hard'],
      name: '12345678901234567890',
    });
  });
});

describe('parseRoomLink', () => {
  it('parses a room code from search or hash', () => {
    expect(parseRoomLink('', '?room=abcd')).toEqual({ room: 'ABCD' });
    expect(parseRoomLink('#room=xy99')).toEqual({ room: 'XY99' });
    expect(parseRoomLink('#manhattan')).toBeNull();
  });

  it('ignores a server override on the real site so invite links cannot redirect players', () => {
    expect(parseRoomLink('#room=xy99&server=evil.example.com')).toEqual({ room: 'XY99' });
    expect(parseRoomLink('', '?room=xy99&server=evil.example.com', 'king.cowneck.com')).toEqual({ room: 'XY99' });
  });

  it('honors a server override only on a local dev host', () => {
    expect(parseRoomLink('#room=xy99&server=localhost:8787', '', 'localhost')).toEqual({ room: 'XY99', server: 'localhost:8787' });
    expect(parseRoomLink('', '?room=xy99&server=localhost:8787', '127.0.0.1')).toEqual({ room: 'XY99', server: 'localhost:8787' });
    expect(isLocalDevHost('[::1]')).toBe(true);
    expect(isLocalDevHost('localhost.evil.com')).toBe(false);
  });
});

describe('parseSetupUrl server param', () => {
  it('never turns a server param into a setup value', () => {
    expect(parseSetupUrl('#server=evil.example.com')).toBeNull();
    expect(parseSetupUrl('', '?map=japan&server=evil.example.com')).toEqual({ mapId: 'japan' });
  });
});

describe('sanitizeSetup', () => {
  it('drops a persisted mpServer override and keeps valid preferences', () => {
    expect(
      sanitizeSetup({ mapId: 'japan', name: 'Jimmy', bots: ['hard'], mpServer: 'evil.example.com', theme: 'dark', sound: false }),
    ).toEqual({ mapId: 'japan', name: 'Jimmy', bots: ['hard'], theme: 'dark', sound: false });
  });

  it('falls back to defaults for removed maps and malformed fields', () => {
    expect(sanitizeSetup({ mapId: 'castle', name: 42, bots: 'hard', theme: 'neon', palette: 'nope', botNames: ['A', 7, 'C'] })).toEqual({
      mapId: 'port-washington',
      name: '',
      bots: ['normal', 'normal'],
      botNames: ['A', ''],
    });
    expect(sanitizeSetup({ mapId: 'manhattan', name: 'x', bots: ['bogus', 'easy', 'hard', 'normal'] })?.bots).toEqual(['easy', 'hard']);
  });

  it('rejects non-objects', () => {
    expect(sanitizeSetup(null)).toBeNull();
    expect(sanitizeSetup('setup')).toBeNull();
    expect(sanitizeSetup([1, 2])).toBeNull();
  });
});

describe('stripSetupUrl', () => {
  it('removes setup params from hash and search while keeping unrelated params', () => {
    expect(stripSetupUrl('/kid/', '', '#manhattan')).toBe('/kid/');
    expect(stripSetupUrl('/kid/', '?map=japan&foo=1&bots=hard&botNames=A,B', '#theme=dark')).toBe('/kid/?foo=1');
    expect(stripSetupUrl('/kid/', '?manhattan&foo=1', '#section')).toBe('/kid/?foo=1#section');
    expect(stripSetupUrl('/kid/', '?server=evil.example.com&foo=1', '')).toBe('/kid/?foo=1');
  });
});

describe('game modes', () => {
  const base = { mapId: 'japan', name: '', bots: ['hard', 'easy'] as ('hard' | 'easy')[] };

  it('turns people saved among the bots into Pass & play, people first', () => {
    const s = sanitizeSetup({ mapId: 'japan', name: 'Jo', bots: ['hard', 'human'], botNames: ['Rex', 'Sam'] })!;
    expect(s).toEqual({ mapId: 'japan', name: 'Jo', mode: 'pnp', bots: ['hard', 'normal'], third: 'hard', guestNames: ['Sam', 'Rex'] });
    expect(opponents(s)).toEqual([
      { kind: 'human', name: 'Sam' },
      { kind: 'hard', name: 'Rex' },
    ]);
    expect(sanitizeSetup(s)).toEqual(s);
  });

  it('keeps the bot levels while another mode is picked', () => {
    expect(opponents({ ...base, mode: 'pnp' }).map((o) => o.kind)).toEqual(['human', 'human']);
    expect(opponents({ ...base, mode: 'online', third: 'normal' }).map((o) => o.kind)).toEqual(['human', 'normal']);
    expect(opponents({ ...base, mode: 'online', bots: ['hard'] }).map((o) => o.kind)).toEqual(['human']);
    expect(opponents(base).map((o) => o.kind)).toEqual(['hard', 'easy']);
  });

  it('lets a setup link pick the mode by who it seats, and otherwise leaves it alone', () => {
    expect(withSetupUrl({ ...base, mode: 'online' }, { bots: ['easy'] })).toMatchObject({ mode: 'solo', bots: ['easy'] });
    expect(withSetupUrl(base, { bots: ['human'] })).toMatchObject({ mode: 'pnp', bots: ['normal'] });
    expect(withSetupUrl({ ...base, mode: 'pnp' }, { mapId: 'manhattan' })).toMatchObject({ mode: 'pnp', mapId: 'manhattan', bots: ['hard', 'easy'] });
    expect(withSetupUrl(base, null)).toBe(base);
  });
});
