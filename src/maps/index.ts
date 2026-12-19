import type { MapDef } from '../engine/types';
import { greatBritain } from './greatBritain';
import { japan } from './japan';
import { longIsland } from './longIsland';
import { manhattan } from './manhattan';
import { newJersey } from './newJersey';
import { portWashington } from './portWashington';
import { ireland } from './ireland';
import { italy } from './italy';
import { italy_b } from './italy-b';
import { nyc } from './nyc';
import { rome } from './rome';
import { castle } from './castle';

/** Every playable map. Add a new map by writing a MapDef file and listing it here.
 *  Factions are shared: a map picks only their homes, with factionsWithHomes(). */
export const MAPS: MapDef[] = [portWashington, longIsland, manhattan, newJersey, greatBritain, japan, ireland, italy, italy_b, nyc, rome, castle];
