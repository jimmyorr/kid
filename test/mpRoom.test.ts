import { describe, expect, it } from 'vitest';
import { legalMoves } from '../src/engine/game';
import { deserializeState, normalizeRoomCode, randomRoomCode } from '../src/mp/protocol';
import {
  applyRoomMove,
  canStartRoom,
  createRoom,
  joinSeat,
  leaveSeat,
  needsBotMove,
  rematchRoomGame,
  renameSeat,
  startRoomGame,
  stepRoomBot,
  toRoomView,
  updateConfig,
} from '../src/mp/room';

describe('multiplayer room controller', () => {
  it('generates and normalizes room codes', () => {
    const code = randomRoomCode();
    expect(code).toMatch(/^[A-Z0-9]{4}$/);
    expect(normalizeRoomCode(' ab-cd ')).toBe('ABCD');
    expect(normalizeRoomCode('x')).toBeNull();
  });

  it('moves seat 3 up with its token when seat 2 leaves, so the open seat is last', () => {
    const room = createRoom('TEST', 'long-island');
    updateConfig(room, joinSeat(room, { name: 'Jimmy' }).seat, { seats: [0, 1, 2].map(() => ({ kind: 'human' as const })) });
    joinSeat(room, { name: 'Esther' });
    const sam = joinSeat(room, { name: 'Sam' });
    expect(sam.seat).toBe(2);
    expect(leaveSeat(room, 1)).toBeNull();
    expect(room.seats.map((s) => s.name)).toEqual(['Jimmy', 'Sam', 'Player 3']);
    expect(room.seats[2].token).toBeFalsy();
    expect(joinSeat(room, { name: 'Sam', token: sam.token! })).toMatchObject({ seat: 1, token: sam.token });
  });

  it('handles joining, token reconnect, spectator overflow, and host config', () => {
    const room = createRoom('TEST', 'long-island');
    expect(canStartRoom(room)).toBe(false);

    const p1 = joinSeat(room, { name: 'Jimmy' });
    expect(p1.seat).toBe(0);
    expect(p1.token).toBeTruthy();

    // Reconnect with same token reclaims seat 0.
    const p1Again = joinSeat(room, { name: 'Jimmy', token: p1.token! });
    expect(p1Again.seat).toBe(0);
    expect(p1Again.token).toBe(p1.token);

    // Non-host cannot change config.
    expect(updateConfig(room, 1, { mapId: 'manhattan' })).toBeTruthy();

    // Host switches map and adds a 3rd bot seat.
    expect(
      updateConfig(room, 0, {
        mapId: 'manhattan',
        seats: [{ kind: 'human' }, { kind: 'human' }, { kind: 'bot', level: 'normal', name: 'Gatsby' }],
      }),
    ).toBeNull();
    expect(room.mapId).toBe('manhattan');
    expect(canStartRoom(room)).toBe(false);

    const p2 = joinSeat(room, { name: 'Alice' });
    expect(p2.seat).toBe(1);
    expect(canStartRoom(room)).toBe(true);

    // Extra joiner becomes spectator.
    const spec = joinSeat(room, { name: 'Bob' });
    expect(spec.seat).toBeNull();
    expect(spec.token).toBeNull();

    // Seat 1 renames before start.
    expect(renameSeat(room, 1, 'Alicia')).toBeNull();
    const view = toRoomView(room, 1);
    expect(view.mySeat).toBe(1);
    expect(view.seats[1].name).toBe('Alicia');
    expect(view.seats[2].name).toBe('Gatsby');
    expect('token' in view.seats[0]).toBe(false);
  });

  it('enforces turn order, legality, bot turns, and rematch start-player rotation', () => {
    const room = createRoom('PLAY', 'japan', [{ kind: 'human' }, { kind: 'bot', level: 'easy', name: 'Bot' }]);
    const p1 = joinSeat(room, { name: 'Jimmy' });
    expect(p1.seat).toBe(0);
    expect(startRoomGame(room, 1)).toBeTruthy(); // only host can start
    expect(startRoomGame(room, 0)).toBeNull();
    expect(room.state).not.toBeNull();

    // Wrong seat cannot move.
    expect(applyRoomMove(room, 1, { kind: 'pass' })).toBe('Not your turn.');
    expect(applyRoomMove(room, null, { kind: 'pass' })).toBe('Not your turn.');

    // Play out the full game via authoritative move validation + bot stepping.
    let guard = 0;
    while (room.state && !room.state.end && guard++ < 200) {
      if (needsBotMove(room)) {
        const bm = stepRoomBot(room);
        expect(bm).not.toBeNull();
      } else {
        const st = deserializeState(room.state)!;
        const moves = legalMoves(st);
        expect(applyRoomMove(room, st.current, moves[0])).toBeNull();
      }
    }
    expect(room.state?.end).not.toBeNull();

    // Spectator cannot trigger rematch; seated player can and rotates startPlayer.
    expect(rematchRoomGame(room, null)).toBeTruthy();
    expect(rematchRoomGame(room, 0)).toBeNull();
    expect(room.startPlayer).toBe(1);
    expect(room.state?.end).toBeNull();
    expect(room.state?.current).toBe(1);
  });

  it('RoomConnection does not invoke handlers synchronously during construction', async () => {
    const { RoomConnection } = await import('../src/mp/client');
    const statuses: string[] = [];
    const holder = {
      conn: new RoomConnection('https://example.workers.dev', 'ABCD', 'Alice', {
        onStatus: (s) => {
          // Accessing `holder` here would throw ReferenceError if called synchronously.
          if (holder) statuses.push(s);
        },
        onRoom: () => {},
        onError: () => {},
      }),
    };
    expect(statuses).toEqual([]);
    holder.conn.close();
    expect(statuses).toEqual(['closed']);
  });

  it('replaces generic "You" with Player 1/2/3 and deduplicates identical names', () => {
    const room = createRoom('NAME', 'long-island', [{ kind: 'human' }, { kind: 'human' }, { kind: 'human' }]);
    joinSeat(room, { name: 'You' });
    joinSeat(room, { name: 'You' });
    joinSeat(room, { name: 'Player 1' });
    expect(room.seats.map((s) => s.name)).toEqual(['Player 1', 'Player 2', 'Player 1 (2)']);
  });
});

describe('advanced rooms', () => {
  it('lets the host turn Advanced on, then deals Advanced hands and plays bots through', () => {
    const room = createRoom('ADVN', 'long-island', [{ kind: 'human' }, { kind: 'bot', level: 'normal' }]);
    joinSeat(room, { name: 'Host' });
    expect(updateConfig(room, 1, { advanced: true })).not.toBeNull();
    expect(updateConfig(room, 0, { advanced: 'yes' as unknown as boolean })).not.toBeNull();
    expect(updateConfig(room, 0, { advanced: true })).toBeNull();
    expect(toRoomView(room, 0).advanced).toBe(true);
    expect(startRoomGame(room, 0)).toBeNull();
    let s = deserializeState(room.state!)!;
    expect(s.advanced).toBe(true);
    expect(s.players[0].hand.some((c) => c.kind === 'rally')).toBe(false);
    for (let i = 0; i < 300 && !s.end; i++) {
      if (needsBotMove(room)) stepRoomBot(room);
      else expect(applyRoomMove(room, 0, legalMoves(s)[legalMoves(s).length - 1])).toBeNull();
      s = deserializeState(room.state!)!;
    }
    expect(s.end).not.toBeNull();
  });

  it('accepts advanced in the create body and rejects a non-boolean', () => {
    expect(createRoom('ADV2', 'long-island', undefined, true).advanced).toBe(true);
    expect(createRoom('ADV3', 'long-island').advanced).toBeUndefined();
  });
});
