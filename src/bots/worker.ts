import { chooseMove } from './bots';
import type { BotLevel, GameState } from '../engine/types';

// Bots think off the main thread so the page stays responsive.
self.onmessage = (e: MessageEvent<{ id: number; state: GameState; level: BotLevel }>) => {
  const { id, state, level } = e.data;
  const move = chooseMove(state, level);
  (self as unknown as Worker).postMessage({ id, move });
};
