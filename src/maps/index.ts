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
import { italy_c } from './italy-c';
import { nyc } from './nyc';
import { rome } from './rome';

/** Every playable map. Add a new map by writing a MapDef file and listing it here.
 *  Factions are shared: a map picks only their homes, with factionsWithHomes(). */
export const MAPS: MapDef[] = [portWashington, longIsland, manhattan, newJersey, greatBritain, japan, ireland, italy, italy_b, italy_c, nyc, rome];
