import type { MapDef } from '../engine/types';
import { longIsland } from './longIsland';

/** Every playable map. Add a new map by writing a MapDef file and listing it here.
 *  Factions are shared: a map picks only their homes, with factionsWithHomes(). */
export const MAPS: MapDef[] = [longIsland];
