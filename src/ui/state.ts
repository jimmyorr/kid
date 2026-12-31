// The UI state every view reads, and the shapes it is made of.

import type { BotLevel, GameState, Move, Pick } from '../engine/types';
import { RoomConnection, type ConnectionStatus } from '../mp/client';
import type { RoomView } from '../mp/protocol';
import type { MoveFx } from './moveFx';
import type { Mode, Setup } from './setupUrl';
import type { TutorialState } from './tutorial';

interface CatchupStep {
  state: GameState;
  fx: MoveFx;
}

/** `copyFrom`: the card is being played through Mimic, copying that player's top discard. */
export type Sel = (
  | { kind: 'rally'; card: number }
  | { kind: 'gather'; card: number; regions: (number | null)[] }
  | { kind: 'bargain'; card: number; slots: number[] }
  | { kind: 'shift'; card: number; a: Pick | null }
  | { kind: 'scheme'; card: number; a: Pick | null; region: number | null; b: number[] }
  | { kind: 'mimic'; card: number }
  | { kind: 'ops'; card: number; path: Tok[] }
) & { copyFrom?: number };

/**
 * One tap while picking an Advanced ops card's move: a region, a follower chip, or a choice of
 * followers to add (shown as buttons). `role` picks the prompt.
 */
export type Tok =
  | { k: 'region'; r: number; role: 'place' | 'dest' }
  | { k: 'chip'; r: number; f: number; role: 'remove' | 'move' | 'swapA' | 'swapB' }
  | { k: 'facs'; fs: number[] };

export interface OnlineState {
  conn: RoomConnection;
  room: RoomView | null;
  status: ConnectionStatus;
  error: string | null;
  pendingSeq: number | null;
  pendingTimer?: number;
  copied?: boolean;
  /** The lobby's main button ignores taps until then (performance.now), as it has just changed from Share to Start or back. */
  holdUntil?: number;
}

export interface PendingBot {
  id: number;
  state: GameState;
  level: BotLevel;
  startedAt: number;
  /** Already handed to the main thread, so a later fallback can't compute (and play) it twice. */
  onMainThread?: boolean;
}

export interface UI {
  root: HTMLElement;
  /** The buttons shown while picking an ops card's followers to add, or Mimic's source (indexed by `n`). */
  pickOptions?: (Tok | { k: 'player'; p: number })[];
  state: GameState | null;
  sel: Sel | null;
  setup: Setup;
  thinking: boolean;
  requestId: number;
  /** Bot Web Worker; null until (re)spawned lazily on the next bot turn, or when workers are unavailable. */
  worker: Worker | null;
  /** Worker crashes and stalls so far (see MAX_WORKER_FAILURES). */
  workerFailures: number;
  /** The bot move being computed, tied to `requestId` and the exact state it was asked about. */
  pendingBot?: PendingBot | null;
  botWatchdog?: number;
  /** Delay before a bot acts, or a queued main-thread bot computation. */
  botTimer?: number;
  /** Multiplayer server override from a `server=` room link, honored on local dev hosts only and never saved. */
  devServer?: string;
  history: GameState[];
  /** Every GameState snapshot recorded in the current game, for post-game replay & win graph. */
  timeline: GameState[];
  /** When scrubbing a finished game, index into `timeline` (null shows the final board). */
  replayAt: number | null;
  /** Active online multiplayer room, or null for local play. */
  mp: OnlineState | null;
  /** Draft room code typed in the setup screen's Join box. */
  joinCode: string;
  /** The setup screen shows the Join box in place of Create room. */
  joinOpen?: boolean;
  /** Transient error message on the setup screen's online multiplayer box. */
  mpError: string | null;
  /** Creating a room request is in flight. */
  mpBusy?: boolean;
  /** Calendar date key if the active local game is a Daily Challenge. */
  dailyDate: string | null;
  /** Brief confirmation after copying a Daily Challenge share result. */
  dailyCopied?: boolean;
  /** The settings dialog is showing (setup screen or in a game). */
  showSettings?: boolean;
  /** Active sub-view inside the settings dialog. */
  settingsPage?: 'main' | 'language';
  /** In a game: the menu (rules, settings, leave) is showing. */
  showMenu?: boolean;
  /** In the lobby: the host's Change sheet is showing. */
  showChange?: boolean;
  /** The "leave this room?" or "forfeit this game?" dialog is showing. */
  confirm?: 'leave' | 'forfeit' | null;
  /** The rules dialog is showing (from Setup, the lobby, or a game). */
  showRules?: boolean;
  /** Recently changed pieces (see noteChanges) and when they changed. */
  flash: Map<string, number>;
  /** Active visual animation & callout for the latest opponent move. */
  activeFx: MoveFx | null;
  fxTimer?: number;
  /** Counting down to pass for a player who has no cards left. */
  autoPass?: { key: string; deadline: number; timer: number };
  /** Turn key where auto-pass is paused (e.g. immediately after Undo lands on a 0-card turn). */
  autoPassPausedKey?: string;
  /** Latched small-phone schematic default for the active game so browser toolbar resizes don't flip the board mid-turn. */
  autoSchematic?: boolean;
  /** Opponent moves since your last turn, replayable step-by-step on the board. */
  catchup: CatchupStep[];
  catchupAt: number | null;
  catchupTimer?: number;
  /** Log lines before this index were there at (or before) your last move. */
  logSeen: number;
  /** Phones: the whole log is showing instead of just the latest moves. */
  logOpen?: boolean;
  /** Active guided tutorial state, or null during normal play. */
  tutorial: TutorialState | null;
}

/** The setup screen's mode. Online also shows by itself to say why a room couldn't be reached. */
export const setupMode = (ui: UI): Mode => (ui.mpError ? 'online' : (ui.setup.mode ?? 'solo'));

/** The setup screen is showing its Online choices. */
export const onlineSetupOpen = (ui: UI) => !ui.state && !ui.mp && setupMode(ui) === 'online';

export interface Clickables {
  regions: Set<number>;
  chips: Set<string>; // `${region}:${faction}`
  slots: Set<number>;
  prompt: string;
  /** A ready-made move the player can confirm (e.g. no-effect plays). */
  confirm?: { label: string; move: Move };
  /** Extra buttons in the prompt that act like clicking a board element. */
  choices?: { label: string; act: string; n: number; /** Shown instead of the label (which stays as the accessible name). */ html?: string }[];
}
