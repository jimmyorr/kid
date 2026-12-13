import type { Counts } from '../engine/types';

export interface Lead {
  faction: number;
  /** Another player has just as many of this faction. */
  tied: boolean;
}

/**
 * For each player, the factions they hold the most of in their court (ties
 * included, zero never counts). Roughly: which factions would make this player
 * the winner if that faction ended up strongest.
 */
export function courtLeads(courts: Counts[]): Lead[][] {
  return courts.map((court) =>
    [0, 1, 2]
      .filter((f) => court[f] > 0 && courts.every((c) => c[f] <= court[f]))
      .map((f) => ({ faction: f, tied: courts.filter((c) => c[f] === court[f]).length > 1 })),
  );
}
