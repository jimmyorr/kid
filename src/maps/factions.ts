import type { FactionDef, RegionId } from '../engine/types';

// The three factions are the same on every map: Red, Blue and Yellow.
// A map only says where each one's home region is.
const FACTIONS: Omit<FactionDef, 'home'>[] = [
  { id: 'red', name: 'Red', color: '#c62828', ink: '#ffffff' },
  { id: 'blue', name: 'Blue', color: '#1e56b0', ink: '#ffffff' },
  { id: 'yellow', name: 'Yellow', color: '#f2c200', ink: '#222222' },
];

/** Builds a map's factions from its home regions, in Red, Blue, Yellow order. */
export const factionsWithHomes = (homes: [red: RegionId, blue: RegionId, yellow: RegionId]): FactionDef[] =>
  FACTIONS.map((f, i) => ({ ...f, home: homes[i] }));
