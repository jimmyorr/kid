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

export interface WaterLabel {
  name: string;
  x: number;
  y: number;
  /** Optional clockwise rotation in degrees to follow a strait or shoreline. */
  rotate?: number;
}

export interface MapDef {
  id: string;
  name: string;
  /** Short label used in compact headers (e.g. 'LI', 'NYC', 'UK', or 'Cowneck'). Falls back to `name`. */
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
  /** Non-playable, non-invader neighboring land drawn subtly so peninsulas and river-bordered maps sit in real geography. */
  contextLand?: string[];
  /** Borders that cross water, drawn as dashed lines (an SVG path each). */
  seaLanes?: { between: [RegionId, RegionId]; path: string }[];
  /** Subtle italic cartographic water names drawn in open water. */
  waterLabels?: WaterLabel[];
  viewBox: string;
  /** Optional quarter-turn on an upright phone for wide horizontal maps ('cw' or 'ccw'). Default 'none' keeps it upright. */
  portraitTurn?: 'cw' | 'ccw' | 'none';
  /** Compass heading of true North in degrees clockwise from up (0 = north up, 90 = north right). */
  northDeg?: number;
  /** Background color (water) for the schematic. */
  water: string;
}

/** The base game's card kinds. `rally` carries a faction index. */
export type BaseCardKind = 'rally' | 'gather' | 'bargain' | 'shift' | 'scheme';
/** Advanced-variant cards whose effect is a list of follower ops (see `OpsMove`). */
export type OpsCardKind =
  | 'exodus'
  | 'underdog'
  | 'raid'
  | 'recruit'
  | 'backlash'
  | 'exchange'
  | 'purge'
  | 'turncoat'
  | 'sweep'
  | 'bribe';
/** Advanced-variant cards: the ops cards, plus Mimic (copies a discard) and Wildcard (never played). */
export type AdvancedCardKind = OpsCardKind | 'mimic' | 'wildcard';
export type CardKind = BaseCardKind | AdvancedCardKind;
export interface Card {
  kind: CardKind;
  /** Faction index for rally cards and the faction-specific Advanced cards. */
  faction?: number;
}

/** One step of an ops card: add from supply, remove to supply, or move between regions. */
export type Op =
  | { t: 'add'; r: number; f: number }
  | { t: 'del'; r: number; f: number }
  | { t: 'mv'; r: number; to: number; f: number };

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
  /** Sequence number at which the hand ran out of playable cards, or Infinity. */
  emptiedSeq: number;
  /** Cards played so far, oldest first (the last one is the top of the discard pile). Missing in older saves. */
  played?: Card[];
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
  | { kind: 'summon'; pick: Pick | null }
  | OpsMove
  | MimicMove;

/** An Advanced ops card play. `ops` is empty when the card has no effect. */
export interface OpsMove {
  kind: OpsCardKind;
  card: number;
  ops: Op[];
}

/** Mimic: resolve the top card of another player's discard pile. `move` is that card's move (same `card` index). */
export interface MimicMove {
  kind: 'mimic';
  card: number;
  from: number | null;
  move: CardMove | null;
}

/** A card play of any kind other than Mimic (what Mimic can copy). */
export type CardMove = Exclude<Move, { kind: 'pass' } | { kind: 'summon' } | MimicMove>;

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

export type LogEvent =
  | { kind: 'start'; player: number }
  | { kind: 'pass'; player: number }
  | { kind: 'summon'; player: number; faction: number; region: number }
  | { kind: 'no_effect'; player: number; card: Card }
  | { kind: 'rally'; player: number; faction: number; count: number; region: number }
  | { kind: 'gather'; player: number; placements: { faction: number; region: number }[] }
  | { kind: 'bargain'; player: number; slots: [number, number]; regions: [number, number]; sealSlot: number; sealRegion: number }
  | { kind: 'shift'; player: number; a: Pick; b: Pick }
  | { kind: 'scheme'; player: number; a: Pick; region: number; b: number[] }
  | { kind: 'ops'; player: number; card: Card; ops: Op[] }
  | { kind: 'mimic'; player: number; from: number; copied: Card }
  | { kind: 'showdown_win'; region: number; faction: number }
  | { kind: 'showdown_unrest'; region: number; unrest: number }
  | { kind: 'end_line'; index: number };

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
  /** Advanced variant: each player drops their Rally cards and gets 3 secret Advanced cards. */
  advanced?: boolean;
  /** Structured counterparts to `log` (1:1 by index) so clients can render moves in any language. */
  events?: LogEvent[];
}

export interface GameOptions {
  players: { name: string; bot: null | BotLevel }[];
  seed?: number;
  /** Index of the player who starts. */
  startPlayer?: number;
  /** Play the Advanced variant. */
  advanced?: boolean;
}
