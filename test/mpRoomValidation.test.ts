import { describe, expect, it } from 'vitest';
import { legalMoves } from '../src/engine/game';
import type { Move } from '../src/engine/types';
import { deserializeState, type SeatConfig } from '../src/mp/protocol';
import {
  applyRoomMove,
  createRoom,
  joinSeat,
  renameSeat,
  startRoomGame,
  stepRoomBot,
  updateConfig,
  validateCreateBody,
  validateSeatConfigs,
} from '../src/mp/room';

describe('multiplayer room input hardening', () => {
  it('treats non-string names as missing instead of throwing', () => {
    const room = createRoom('NAME', 'long-island');
    const a = joinSeat(room, { name: 42 as unknown as string });
    expect(a.seat).toBe(0);
    expect(room.seats[0].name).toBe('Player 1');
    // Reconnect with a non-string name keeps the seat and name.
    expect(joinSeat(room, { name: { x: 1 } as unknown as string, token: a.token! }).seat).toBe(0);
    expect(room.seats[0].name).toBe('Player 1');
    expect(renameSeat(room, 0, null as unknown as string)).toBeNull();
    expect(room.seats[0].name).toBe('Player 1');
    // Non-string tokens and non-integer seats are ignored.
    expect(joinSeat(room, { name: 'Bo', token: 7 as unknown as string, seat: 'x' as unknown as number }).seat).toBe(1);
  });

  it('validates host config: seats shape, bot levels, human host; never half-applies', () => {
    const room = createRoom('CONF', 'long-island');
    joinSeat(room, { name: 'Host' });
    const before = JSON.stringify(room);
    const bad: unknown[] = [
      null,
      'seats',
      {},
      [{ kind: 'human' }],
      [{ kind: 'human' }, { kind: 'human' }, { kind: 'human' }, { kind: 'human' }],
      [{ kind: 'human' }, null],
      [{ kind: 'human' }, { kind: 'alien' }],
      [{ kind: 'human' }, { kind: 'bot', level: 'godlike' }],
      [{ kind: 'human' }, { kind: 'bot' }],
      [{ kind: 'human' }, { kind: 'human', name: 5 }],
      [{ kind: 'bot', level: 'easy' }, { kind: 'human' }],
    ];
    for (const seats of bad) {
      expect(updateConfig(room, 0, { mapId: 'manhattan', seats: seats as SeatConfig[] })).toBeTruthy();
      expect(JSON.stringify(room)).toBe(before);
    }
    expect(updateConfig(room, 0, { mapId: 'nowhere' })).toBe('Unknown map: nowhere');
    expect(updateConfig(room, 0, { mapId: 7 as unknown as string })).toBe('Unknown map: 7');
    expect(validateSeatConfigs([{ kind: 'human' }, { kind: 'bot', level: 'godlike' }])).toBe('Invalid bot level.');
    expect(validateSeatConfigs([{ kind: 'bot', level: 'easy' }, { kind: 'human' }])).toBe('Seat 1 must remain human (host).');
  });

  it("doesn't let the host rename a player to 'You'", () => {
    const room = createRoom('YOU1', 'long-island');
    joinSeat(room, { name: 'Host' });
    joinSeat(room, { name: 'Guest' });
    expect(updateConfig(room, 0, { seats: [{ kind: 'human' }, { kind: 'human', name: 'you' }] })).toBeNull();
    expect(room.seats[1].name).toBe('Guest');
  });

  it('createRoom ignores an invalid seat spec and never stores an unknown bot level', () => {
    const room = createRoom('BAD1', 'long-island', [{ kind: 'bot', level: 'easy' }, { kind: 'human' }]);
    expect(room.seats.map((s) => s.kind)).toEqual(['human', 'human']);
    const room2 = createRoom('BAD2', 'nowhere', [{ kind: 'human' }, { kind: 'bot', level: 'godlike' as 'easy' }]);
    expect(room2.mapId).toBe('port-washington');
    expect(room2.seats.map((s) => s.kind)).toEqual(['human', 'human']);
  });

  it('a corrupted stored bot level still plays (as Normal) instead of throwing', () => {
    const room = createRoom('LVL1', 'long-island', [{ kind: 'human' }, { kind: 'bot', level: 'easy' }]);
    joinSeat(room, { name: 'Host' });
    room.startPlayer = 1;
    expect(startRoomGame(room, 0)).toBeNull();
    (room.state!.players[1] as { bot: string }).bot = 'godlike';
    expect(stepRoomBot(room, 10)).not.toBeNull();
  });

  it('validates room-creation bodies', () => {
    expect(validateCreateBody(undefined)).toBeNull();
    expect(validateCreateBody({})).toBeNull();
    expect(validateCreateBody({ mapId: 'manhattan', seats: [{ kind: 'human' }, { kind: 'bot', level: 'hard' }] })).toBeNull();
    expect(validateCreateBody([])).toBe('Invalid request body.');
    expect(validateCreateBody('x')).toBe('Invalid request body.');
    expect(validateCreateBody({ mapId: 'atlantis' })).toBe('Unknown map: atlantis');
    expect(validateCreateBody({ seats: [{ kind: 'human' }, { kind: 'bot', level: 'x' }] })).toBe('Invalid bot level.');
    expect(validateCreateBody({ seats: [{ kind: 'bot', level: 'easy' }, { kind: 'human' }] })).toBe('Seat 1 must remain human (host).');
    expect(validateCreateBody({ seats: 'two' })).toBe('Invalid seats.');
  });

  it('rejects malformed moves and stores the canonical move', () => {
    const room = createRoom('MOVE', 'long-island', [{ kind: 'human' }, { kind: 'bot', level: 'easy' }]);
    joinSeat(room, { name: 'Host' });
    expect(startRoomGame(room, 0)).toBeNull();
    const st = deserializeState(room.state!)!;
    expect(st.current).toBe(0);
    for (const m of [null, 'pass', { kind: 'rally', card: 'x' }, { kind: 'scheme', card: 7, b: null }]) {
      expect(applyRoomMove(room, 0, m as unknown as Move)).toBe('Illegal move.');
    }
    const legal = legalMoves(st).find((m) => m.kind !== 'pass')!;
    expect(applyRoomMove(room, 0, { ...legal, extra: 'junk' } as unknown as Move)).toBeNull();
    expect(room.lastMove).toEqual(legal);
  });
});
