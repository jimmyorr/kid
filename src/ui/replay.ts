import { utilities } from '../bots/eval';
import type { GameState } from '../engine/types';
import { t } from '../i18n';
import { displayName } from '../i18n/format';

export interface ReplaySeries {
  /** Estimated win chance per player at each timeline index. */
  probs: number[][];
  /** Timeline indices where a showdown occurred. */
  showdownSteps: number[];
}

const LINE_COLORS = ['#0b6e8a', '#d95f02', '#7570b3'];

/** Computes per-turn win probability curves and showdown markers for a game timeline. */
export function buildReplaySeries(timeline: GameState[]): ReplaySeries {
  const probs = timeline.map((s) => utilities(s));
  const showdownSteps: number[] = [];
  for (let i = 1; i < timeline.length; i++) {
    if (timeline[i].showdowns.length > timeline[i - 1].showdowns.length) showdownSteps.push(i);
  }
  return { probs, showdownSteps };
}

export interface WinGraphParts {
  turnLabel: string;
  svg: string;
  legend: string;
}

/** Builds the dynamic pieces of the win-probability chart so scrubbing can patch them in place. */
export function renderWinGraphParts(timeline: GameState[], cursor: number, esc: (s: string) => string): WinGraphParts | null {
  if (timeline.length < 2) return null;
  const { probs, showdownSteps } = buildReplaySeries(timeline);
  const n = timeline.length;
  const players = timeline[0].players;
  const W = 280;
  const H = 64;
  const padX = 6;
  const padY = 6;
  const xOf = (i: number) => padX + (i / (n - 1)) * (W - 2 * padX);
  const yOf = (p: number) => padY + (1 - p) * (H - 2 * padY);

  const grid = `<line x1="${padX}" y1="${yOf(0.5).toFixed(1)}" x2="${W - padX}" y2="${yOf(0.5).toFixed(1)}" class="wg-mid"/>`;
  const sds = showdownSteps
    .map((i) => `<line x1="${xOf(i).toFixed(1)}" y1="${padY}" x2="${xOf(i).toFixed(1)}" y2="${H - padY}" class="wg-sd"/>`)
    .join('');

  const paths = players
    .map((_, pi) => {
      const d = probs
        .map((row, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(row[pi] ?? 0).toFixed(1)}`)
        .join(' ');
      return `<path d="${d}" fill="none" stroke="${LINE_COLORS[pi % LINE_COLORS.length]}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
    })
    .join('');

  const cx = xOf(cursor).toFixed(1);
  const dots = players
    .map((_, pi) => {
      const cy = yOf(probs[cursor]?.[pi] ?? 0).toFixed(1);
      // The chart stretches to its box, so a circle would turn into an oval; a zero-length round-capped line stays round.
      const c = LINE_COLORS[pi % LINE_COLORS.length];
      return `<path d="M${cx},${cy}h0" stroke="var(--panel)" stroke-width="9" stroke-linecap="round" vector-effect="non-scaling-stroke"/><path d="M${cx},${cy}h0" stroke="${c}" stroke-width="6.4" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
    })
    .join('');

  const legend = players
    .map((p, pi) => {
      const pct = Math.round((probs[cursor]?.[pi] ?? 0) * 100);
      return `<span class="wg-key"><i style="background:${LINE_COLORS[pi % LINE_COLORS.length]}"></i>${esc(displayName(p.name))} ${pct}%</span>`;
    })
    .join('');

  return {
    turnLabel: t('Turn {n}/{total}', { n: cursor, total: n - 1 }),
    svg: `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="wg-svg" aria-label="${esc(t('Win probability over time'))}">${grid}${sds}${paths}<line x1="${cx}" y1="${padY}" x2="${cx}" y2="${H - padY}" class="wg-cur"/>${dots}</svg>`,
    legend,
  };
}

/** Renders a compact SVG win-probability sparkline with showdown markers and active step cursor. */
export function renderWinGraph(timeline: GameState[], cursor: number, esc: (s: string) => string): string {
  const parts = renderWinGraphParts(timeline, cursor, esc);
  if (!parts) return '';
  const n = timeline.length;
  return `<div class="replay-box">
    <div class="wg-head"><span class="st-label">${esc(t('Win chance & replay'))}</span><span class="muted wg-turn">${esc(parts.turnLabel)}</span></div>
    ${parts.svg}
    <div class="wg-legend">${parts.legend}</div>
    <div class="replay-ctrl">
      <button data-act="replay-step" data-n="-1" class="ghost" ${cursor <= 0 ? 'disabled' : ''} aria-label="${esc(t('Previous move'))}">◀</button>
      <input type="range" name="replay-step" min="0" max="${n - 1}" value="${cursor}" aria-label="${esc(t('Scrub game timeline'))}">
      <button data-act="replay-step" data-n="1" class="ghost" ${cursor >= n - 1 ? 'disabled' : ''} aria-label="${esc(t('Next move'))}">▶</button>
    </div>
  </div>`;
}
