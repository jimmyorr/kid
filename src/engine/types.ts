// Core data types. A map is pure data: regions, borders and factions.
// The engine never hard-codes region or faction names.

export type RegionId = string;
export type FactionId = string;

export interface RegionDef {
  id: RegionId;
  name: string;
  /** One or more SVG polygons (points strings) in the map's viewBox. */
  shape: string[];
  /** Where to draw the follower counters (centre of a row of three). */
  label: { x: number; y: number };
  /** Where to write the region's name. Defaults to just above the counters. */
  nameAt?: { x: number; y: number; anchor?: 'start' | 'middle' | 'end' };
}

export interface FactionDef {
  id: FactionId;
  name: string;
  color: string;
  /** Text color that reads well on top of `color`. */
  ink: string;
  home: RegionId;
}

export interface MapDef {
  id: string;
  name: string;
  /** Short abbreviation used in compact headers (e.g. 'LI', 'PW', 'NYC', 'UK'). Falls back to `name`. */
  shortName?: string;
  regions: RegionDef[];
  /** Undirected borders. */
  borders: [RegionId, RegionId][];
  /** Exactly three factions. */
  factions: FactionDef[];
  /** The five non-home regions, in the order they take a palette's `others` colors. */
  otherRegions: RegionId[];
  /** The off-board place where unrest gathers (name only). */
  offshore: { name: string; shape: string[]; label: { x: number; y: number } };
  /** Borders that cross water, drawn as dashed lines (an SVG path each). */
  seaLanes?: { between: [RegionId, RegionId]; path: string }[];
  viewBox: string;
  /** Which way the board turns on an upright phone. Default 'cw' (the map's left end on top); 'none' keeps it upright. */
  portraitTurn?: 'cw' | 'ccw' | 'none';
  /** Compass heading of true North in degrees clockwise from up (0 = north up, 90 = north right). */
  northDeg?: number;
  /** Background color (water) for the schematic. */
  water: string;
}

/** Card kinds. `rally` carries a faction index. */
export type CardKind = 'rally' | 'gather' | 'bargain' | 'shift' | 'scheme';
export interface Card {
  kind: CardKind;
  /** Faction index for rally cards. */
  faction?: number;
}

/** Faction-indexed counts, always length 3. */
export type Counts = [number, number, number];

export interface RegionState {
  followers: Counts;
  /** null = open, number = controlled by that faction index, 'unrest' = unrest marker. */
  marker: null | number | 'unrest';
}

export interface PlayerState {
  name: string;
  bot: null | BotLevel;
  hand: Card[];
  court: Counts;
  actionsTaken: number;
  /** Global action sequence number of this player's most recent card play, -1 if none. */
  lastPlayedSeq: number;
  /** Sequence number at which the hand became empty, or Infinity. */
  emptiedSeq: number;
}

export type BotLevel = 'easy' | 'normal' | 'hard';

export interface OrderSlot {
  region: number; // region index
  resolved: boolean;
  sealed: boolean;
}

export interface Showdown {
  region: number;
  winner: number | null; // faction index or null for unrest
}

/** A selected follower: a region and a faction. */
export interface Pick {
  region: number;
  faction: number;
}

export type Move =
  | { kind: 'pass' }
  | { kind: 'rally'; card: number; region: number | null }
  | { kind: 'gather'; card: number; regions: (number | null)[] }
  | { kind: 'bargain'; card: number; slots: [number, number] | null; seal: number | null }
  | { kind: 'shift'; card: number; a: Pick | null; b: Pick | null }
  | { kind: 'scheme'; card: number; a: Pick | null; region: number | null; b: number[] }
  | { kind: 'summon'; pick: Pick | null };

export interface SwapRecord {
  player: number;
  /** Followers moved: faction indices leaving `from` to `to`. */
  aRegion: number;
  aOut: number[];
  bRegion: number;
  bOut: number[];
}

export type Phase = 'act' | 'summon' | 'over';

export interface GameEnd {
  kind: 'invasion' | 'crowning';
  /** Usually one player; more than one when every tie-break is still tied (a shared win). */
  winners: number[];
  /** Faction ranking for crowning (strongest first). */
  ranking?: number[];
  explanation: string[];
}

export interface GameState {
  map: MapDef;
  /** Index lookup of borders: adj[i] = indices bordering region i. */
  adj: number[][];
  regions: RegionState[];
  supply: Counts;
  order: OrderSlot[];
  unrest: number;
  players: PlayerState[];
  current: number;
  phase: Phase;
  consecutivePasses: number;
  /** Sequence counter of card plays. */
  seq: number;
  lastSwap: SwapRecord | null;
  showdowns: Showdown[];
  end: GameEnd | null;
  log: string[];
}

export interface GameOptions {
  players: { name: string; bot: null | BotLevel }[];
  seed?: number;
  /** Index of the player who starts. */
  startPlayer?: number;
}
