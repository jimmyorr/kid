import type { MapDef } from '../engine/types';
import { cowNeck } from './cowNeck';
import { greatBritain } from './greatBritain';
import { japan } from './japan';
import { longIsland } from './longIsland';
import { manhattan } from './manhattan';
import { newJersey } from './newJersey';
import { portWashington } from './portWashington';

/** Every playable map. Add a new map by writing a MapDef file and listing it here.
 *  Factions are shared: a map picks only their homes, with factionsWithHomes(). */
export const MAPS: MapDef[] = [longIsland, manhattan, newJersey, portWashington, cowNeck, greatBritain, japan];
