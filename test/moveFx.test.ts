import { describe, expect, it } from 'vitest';
import { applyMove, createGame, legalMoves } from '../src/engine/game';
import { longIsland } from '../src/maps/longIsland';
import { arcPath, buildMoveFx, renderMoveFxSvg } from '../src/ui/moveFx';

const PLAYERS = [
  { name: 'You', bot: null },
  { name: 'Bot 1', bot: 'normal' as const },
];

describe('moveFx', () => {
  it('builds flying swap arcs and deltas for shift (Swap 1-for-1)', () => {
    const before = createGame(longIsland, { players: PLAYERS, seed: 42 });
    const shift = legalMoves(before).find((m) => m.kind === 'shift' && m.a && m.b);
    expect(shift).toBeDefined();
    const after = applyMove(before, shift!);
    const fx = buildMoveFx(before, after, shift!, 1000);

    expect(fx.moveKind).toBe('shift');
    expect(fx.cardKind).toBe('shift');
    expect(fx.arcs).toHaveLength(2);
    expect(fx.arcs[0].from).toBe(shift!.kind === 'shift' ? shift!.a!.region : -1);
    expect(fx.arcs[0].to).toBe(shift!.kind === 'shift' ? shift!.b!.region : -1);
    expect(fx.arcs[1].from).toBe(fx.arcs[0].to);
    expect(fx.arcs[1].to).toBe(fx.arcs[0].from);
    expect(fx.deltas.length).toBeGreaterThan(0);

    const centers: [number, number][] = longIsland.regions.map((r) => [r.label.x, r.label.y]);
    const svg = renderMoveFxSvg(fx, after, centers, 11, 1, 100);
    expect(svg).toContain('fx-arc');
    expect(svg).toContain('animateMotion');
    expect(svg).toContain('fx-delta');
  });

  it('builds a court-bound negative delta for summon even if the region faction drops to 0', () => {
    const start = createGame(longIsland, { players: PLAYERS, seed: 7 });
    const cardMove = legalMoves(start).find((m) => m.kind === 'rally' && m.region !== null)!;
    const beforeSummon = applyMove(start, cardMove);
    const summon = legalMoves(beforeSummon).find((m) => m.kind === 'summon' && m.pick !== null)!;
    const afterSummon = applyMove(beforeSummon, summon);

    const fx = buildMoveFx(beforeSummon, afterSummon, summon, 2000);
    expect(fx.moveKind).toBe('summon');
    expect(fx.deltas).toHaveLength(1);
    expect(fx.deltas[0].delta).toBe(-1);
    expect(fx.deltas[0].toCourt).toBe(true);
    expect(fx.badgeFaction).toBe(summon.kind === 'summon' ? summon.pick!.faction : -1);

    const centers: [number, number][] = longIsland.regions.map((r) => [r.label.x, r.label.y]);
    const svg = renderMoveFxSvg(fx, afterSummon, centers, 11, 1, 0);
    expect(svg).toContain('-1↑');
  });

  it('records swapped and sealed slots for bargain (Swap order)', () => {
    const before = createGame(longIsland, { players: PLAYERS, seed: 11 });
    const bargain = legalMoves(before).find((m) => m.kind === 'bargain' && m.slots !== null && m.seal !== null)!;
    const after = applyMove(before, bargain);
    const fx = buildMoveFx(before, after, bargain, 3000);

    expect(fx.cardKind).toBe('bargain');
    expect(fx.swappedSlots).toEqual(bargain.kind === 'bargain' ? bargain.slots : undefined);
    expect(fx.sealedSlot).toBe(bargain.kind === 'bargain' ? bargain.seal : undefined);
  });

  it('builds opposite-bowing quadratic curves for opposite travel directions', () => {
    const ab = arcPath(100, 100, 300, 100, 1);
    const ba = arcPath(300, 100, 100, 100, 1);
    expect(ab).not.toBe(ba);
    expect(ab).toContain('Q200.0,148.0');
    expect(ba).toContain('Q200.0,52.0');
  });
});
