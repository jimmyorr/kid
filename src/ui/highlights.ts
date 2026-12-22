// Brief highlights on pieces a move just changed.

import type { GameState } from '../engine/types';
import type { UI } from './state';

/** How long a changed piece stays highlighted after a move. */
export const FLASH_MS = 1800;

/**
 * Records what a move changed so the board can flash it. Bot moves flash everything they
 * touched; your own moves only flash regions being decided (you already know what you did).
 * Keys: `r:region`, `c:region:faction` (chip), `m:region` (control marker), `s:slot`,
 * `u:index` (unrest space), `p:player:faction` (court counter).
 */
export function noteChanges(ui: UI, before: GameState, after: GameState, byHuman: boolean) {
  const now = performance.now();
  const add = (k: string) => ui.flash.set(k, now);
  before.regions.forEach((rb, r) => {
    const ra = after.regions[r];
    if (rb.marker !== ra.marker) {
      add(`m:${r}`);
      add(`r:${r}`);
      return;
    }
    if (byHuman) return;
    let changed = false;
    for (let f = 0; f < 3; f++) {
      if (rb.followers[f] === ra.followers[f]) continue;
      changed = true;
      if (ra.followers[f] > 0) add(`c:${r}:${f}`);
    }
    if (changed) add(`r:${r}`);
  });
  after.order.forEach((o, i) => {
    const b = before.order[i];
    if (o.resolved !== b.resolved || (!byHuman && (o.region !== b.region || o.sealed !== b.sealed))) add(`s:${i}`);
  });
  for (let u = before.unrest; u < after.unrest; u++) add(`u:${u}`);
  for (let f = 0; f < 3; f++) if (after.supply[f] !== before.supply[f]) add(`sup:${f}`);
  if (!byHuman) {
    after.players.forEach((p, i) => p.court.forEach((n, f) => n !== before.players[i].court[f] && add(`p:${i}:${f}`)));
  }
}

/** Milliseconds since `key` changed, or null if it isn't highlighted. */
function flashAge(ui: UI, key: string): number | null {
  const t = ui.flash.get(key);
  return t === undefined ? null : Math.round(performance.now() - t);
}

/**
 * Class and style for a highlighted element. The negative animation delay keeps the
 * animation in step across re-renders instead of restarting it.
 */
export function flashAttrs(ui: UI, key: string): { cls: string; style: string } {
  const age = flashAge(ui, key);
  return age === null ? { cls: '', style: '' } : { cls: 'flash', style: `--fd:-${age}ms;` };
}
