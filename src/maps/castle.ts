import type { MapDef } from '../engine/types';
import { factionsWithHomes } from './factions';

// An invented castle floor plan, not a real place. The Tower is the tip (Red's
// home), the Barracks the western home (Blue) and the Kitchens the eastern home
// (Yellow), with the Gatehouse at the bottom. It stands in a moat, and unrest gathers in
// the Village on the shore below.

export const castle: MapDef = {
  id: 'castle',
  name: 'The Castle',
  shortName: 'Castle',
  viewBox: '0 0 560 761',
  water: '#e3faff',
  northDeg: 0,
  regions: [
    {
      id: 'tower',
      name: "The Tower",
      label: { x: 280, y: 119 },
      shape: [
        '349,137 350,126 349,115 347,104 342,94 337,85 329,77 321,69 312,64 302,59 291,57 280,56 269,57 258,59 248,64 239,69 231,77 223,85 218,94 213,104 211,115 210,126 211,137 213,148 218,158 223,167 231,175 238,182 323,183 329,175 337,167 342,158 347,148',
      ],
    },
    {
      id: 'keep',
      name: "The Keep",
      label: { x: 341, y: 224 },
      shape: [
        '384,267 383,182 178,183 177,266',
      ],
    },
    {
      id: 'great-hall',
      name: "Great Hall",
      label: { x: 163, y: 336 },
      shape: [
        '281,407 280,266 132,267 131,229 57,230 56,303 94,304 93,406',
      ],
    },
    {
      id: 'chapel',
      name: "Chapel",
      label: { x: 364, y: 336 },
      shape: [
        '281,407 467,406 468,304 504,303 505,230 429,229 430,267 280,266',
      ],
    },
    {
      id: 'barracks',
      name: "Barracks",
      label: { x: 149, y: 462 },
      shape: [
        '206,566 205,406 94,407 93,565',
      ],
    },
    {
      id: 'courtyard',
      name: "Courtyard",
      label: { x: 280, y: 490 },
      shape: [
        '356,566 355,406 206,407 205,565',
      ],
    },
    {
      id: 'kitchens',
      name: "Kitchens",
      label: { x: 411, y: 462 },
      shape: [
        '468,566 467,406 356,407 355,565',
      ],
    },
    {
      id: 'gatehouse',
      name: "Gatehouse",
      label: { x: 280, y: 612 },
      shape: [
        '234,659 215,658 216,706 252,705 253,678 308,677 309,706 345,705 346,659 327,658 328,622 429,621 430,659 504,658 505,584 467,583 468,566 93,565 94,584 56,583 57,659 131,658 132,622 233,621',
      ],
    },
  ],
  borders: [
    ['tower', 'keep'],
    ['keep', 'great-hall'],
    ['keep', 'chapel'],
    ['great-hall', 'chapel'],
    ['great-hall', 'barracks'],
    ['great-hall', 'courtyard'],
    ['chapel', 'courtyard'],
    ['chapel', 'kitchens'],
    ['barracks', 'courtyard'],
    ['barracks', 'gatehouse'],
    ['courtyard', 'kitchens'],
    ['courtyard', 'gatehouse'],
    ['kitchens', 'gatehouse'],
  ],
  waterLabels: [
    { name: "Moat", x: 280, y: 51, rotate: 0 },
  ],
  factions: factionsWithHomes(['tower', 'barracks', 'kitchens']),
  otherRegions: ['gatehouse', 'courtyard', 'great-hall', 'keep', 'chapel'],
  offshore: {
    name: "The Village",
    label: { x: 40, y: 40 },
    shape: [
      '261,765 243,766 233,767 215,772 196,781 159,801 140,810 121,815 103,817 84,816 65,811 28,799 9,795 -9,793 -28,795 -47,801 -65,809 -103,829 -121,838 -140,844 -159,846 -177,845 -196,841 -233,829 -400,832 -399,1162 960,1161 961,825 793,820 775,816 756,815 737,818 719,823 681,834 663,838 645,839 625,835 607,829 588,819 551,799 532,792 513,787 495,786 476,788 457,793 420,804 401,808 383,809 364,807 345,800 327,792 289,771 271,765',
    ],
  },
};
