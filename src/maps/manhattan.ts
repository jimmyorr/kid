import type { MapDef } from '../engine/types';
import { factionsWithHomes } from './factions';

// Manhattan, from NYC's borough outline, turned so the street grid runs
// across the screen: downtown on the left, uptown on the right, New Jersey
// across the Hudson along the top. Borders follow Houston, 59th, 110th and
// 155th Streets and the middle of Central Park. Between Houston and 59th the
// island is split into equal thirds (west, middle, east) so each has room.
//
// It keeps Long Island's borders exactly: Inwood is the far tip (home of Red),
// Hell's Kitchen the western home (Blue) and Murray Hill the eastern home (Yellow).

export const manhattan: MapDef = {
  id: 'manhattan',
  name: 'Manhattan',
  shortName: 'NYC',
  viewBox: '16 14 908 338',
  water: '#e3faff',
  // On an upright phone, turn so north is on top.
  portraitTurn: 'ccw',
  northDeg: 61,
  regions: [
    {
      id: 'inwood',
      name: 'Inwood',
      label: { x: 790, y: 152 },
      shape: [
        '678,138 704,131 725,129 731,125 736,120 750,112 758,115 763,118 772,120 785,118 842,118 857,112 880,110 889,113 895,120 896,124 895,127 885,133 883,140 888,147 894,149 898,153 900,164 900,168 897,173 895,175 876,180 863,180 857,176 852,179 844,176 832,177 826,171 822,174 815,173 810,175 756,175 711,181 699,186 678,201',
      ],
    },
    {
      id: 'harlem',
      name: 'Harlem',
      label: { x: 585, y: 220 },
      shape: [
        '531,138 583,137 618,140 621,139 622,135 624,133 637,132 642,134 645,138 647,139 678,138 678,201 641,224 608,240 601,247 591,266 578,278 565,285 556,286 531,276',
      ],
    },
    {
      id: 'upper-west-side',
      name: 'Upper West Side',
      label: { x: 470, y: 175 },
      shape: [
        '363,141 374,141 384,140 387,142 397,142 408,140 531,138 531,206 363,206',
      ],
    },
    {
      id: 'upper-east-side',
      name: 'Upper East Side',
      label: { x: 420, y: 252 },
      shape: [
        '530,276 512,278 502,277 492,272 486,271 479,274 463,290 455,291 422,287 386,284 363,280 363,206 531,206',
      ],
    },
    {
      id: 'hells-kitchen',
      name: "Hell's Kitchen",
      label: { x: 298, y: 164 },
      shape: [
        '168,181 199,167 203,163 209,165 219,160 224,159 227,155 238,151 240,147 243,145 246,146 265,141 283,142 287,139 292,141 297,140 300,141 311,141 316,145 337,144 342,141 363,141 363,187 329,188 299,185 285,185 256,190 241,195 217,211 178,226 168,227',
      ],
    },
    {
      id: 'midtown',
      name: 'Midtown',
      label: { x: 268, y: 228 },
      shape: [
        '363,233 329,232 295,230 275,231 251,237 241,241 217,260 178,274 168,276 168,227 178,226 217,211 241,195 256,190 285,185 299,185 329,188 363,187',
      ],
    },
    {
      id: 'murray-hill',
      name: 'Murray Hill',
      label: { x: 200, y: 295 },
      shape: [
        '363,280 287,274 279,275 263,280 254,285 247,282 231,295 227,303 224,307 188,320 168,325 168,276 178,274 217,260 241,241 251,237 275,231 295,230 329,232 363,233',
      ],
    },
    {
      id: 'downtown',
      name: 'Downtown',
      label: { x: 110, y: 252 },
      shape: [
        '40,237 40,234 44,225 49,221 50,216 54,212 61,212 64,209 78,204 83,206 85,206 89,200 105,194 109,195 112,202 115,203 153,188 154,186 152,181 152,178 157,175 160,176 164,182 168,181 168,325 148,329 140,327 134,319 130,317 121,304 119,300 119,295 101,273 88,266 81,266 76,260 55,252 49,247 45,247 42,244 42,241',
      ],
    },
  ],
  borders: [
    ['inwood', 'harlem'],
    ['harlem', 'upper-west-side'],
    ['harlem', 'upper-east-side'],
    ['upper-west-side', 'upper-east-side'],
    ['upper-west-side', 'hells-kitchen'],
    ['upper-west-side', 'midtown'],
    ['upper-east-side', 'midtown'],
    ['upper-east-side', 'murray-hill'],
    ['hells-kitchen', 'midtown'],
    ['hells-kitchen', 'downtown'],
    ['midtown', 'murray-hill'],
    ['midtown', 'downtown'],
    ['murray-hill', 'downtown'],
  ],
  waterLabels: [
    { name: 'Hudson River', x: 505, y: 112 },
    { name: 'East River', x: 530, y: 318, rotate: -6 },
  ],
  factions: factionsWithHomes(['inwood',  'hells-kitchen',  'murray-hill']),
  otherRegions: ['downtown',  'midtown',  'upper-west-side',  'harlem',  'upper-east-side'],
  offshore: {
    name: 'New Jersey',
    label: { x: 470, y: 44 },
    shape: [
      '0,199 15,178 25,170 35,164 91,144 102,143 115,143 125,134 139,127 155,124 168,125 184,115 199,112 223,98 258,90 290,88 326,92 342,90 377,89 393,90 582,85 602,87 615,82 636,81 649,82 666,87 705,79 726,66 742,62 760,62 777,68 829,67 849,61 879,59 899,62 915,69 927,79 940,97 940,0 0,0',
    ],
  },
};
