// Pinch-to-zoom for the board. Zoom works by narrowing the SVG's viewBox, so the
// board stays sharp. Two fingers pinch (or a trackpad pinch, which arrives as
// ctrl+wheel); while zoomed, one finger or the mouse drags to pan, and a double
// tap or double click goes back to the whole board. A flick keeps gliding. The zoom survives re-renders
// and resets when the map or its orientation changes.

type Box = [number, number, number, number];
const MAX = 4;

let base: Box | null = null;
let baseKey = '';
let view: Box | null = null; // null = whole board
let suppressClick = false;

const svgOf = (root: HTMLElement) => root.querySelector<SVGSVGElement>('svg.map');

function clamp(v: Box): Box | null {
  if (!base) return null;
  const [bx, by, bw, bh] = base;
  let [x, y, w, h] = v;
  const s = Math.min(Math.max(bw / w, 1), MAX);
  if (s <= 1.02) return null;
  const cx = x + w / 2, cy = y + h / 2;
  w = bw / s; h = bh / s;
  x = Math.min(Math.max(cx - w / 2, bx), bx + bw - w);
  y = Math.min(Math.max(cy - h / 2, by), by + bh - h);
  return [x, y, w, h];
}

function apply(svg: SVGSVGElement) {
  const v = view ?? base!;
  svg.setAttribute('viewBox', v.join(' '));
  svg.classList.toggle('zoomed', !!view);
  // Names and pieces grow more slowly than the land, so zooming in shows more of the map.
  svg.style.setProperty('--zinv', String(Math.sqrt(v[2] / base![2])));
}

/** Call after every render: picks up the new board and re-applies the zoom. */
export function applyZoom(root: HTMLElement) {
  const svg = svgOf(root);
  if (!svg) return;
  const key = svg.getAttribute('aria-label') + '|' + svg.classList.contains('rot') + '|' + svg.classList.contains('schem');
  const b = svg.getAttribute('viewBox')!.split(/[\s,]+/).map(Number) as Box;
  if (key !== baseKey) view = null;
  base = b;
  baseKey = key;
  apply(svg);
}

/** Board coordinates of a screen point, using the current viewBox. */
function toBoard(svg: SVGSVGElement, cx: number, cy: number): [number, number] {
  const m = svg.getScreenCTM();
  if (!m) return [0, 0];
  const p = new DOMPoint(cx, cy).matrixTransform(m.inverse());
  return [p.x, p.y];
}

/** Zoom by `factor` keeping the board point under (cx, cy) fixed. */
function zoomAt(svg: SVGSVGElement, cx: number, cy: number, factor: number) {
  const v = view ?? base!;
  const [px, py] = toBoard(svg, cx, cy);
  const w = v[2] / factor, h = v[3] / factor;
  const nx = px - (px - v[0]) / factor, ny = py - (py - v[1]) / factor;
  view = clamp([nx, ny, w, h]);
  apply(svg);
}

function panBy(svg: SVGSVGElement, dxScreen: number, dyScreen: number) {
  if (!view) return;
  const m = svg.getScreenCTM();
  if (!m) return;
  view = clamp([view[0] - dxScreen / m.a, view[1] - dyScreen / m.d, view[2], view[3]]);
  apply(svg);
}

let glide = 0; // requestAnimationFrame id of a running glide

function stopGlide() {
  if (glide) cancelAnimationFrame(glide);
  glide = 0;
}

/** After a flick, keep panning and slow down, like a map app. vx, vy in px per ms. */
function startGlide(root: HTMLElement, vx: number, vy: number) {
  stopGlide();
  if (Math.hypot(vx, vy) < 0.15) return;
  let last = performance.now();
  const step = (now: number) => {
    const dt = Math.min(now - last, 32);
    last = now;
    const svg = svgOf(root);
    if (!svg || !view) return void (glide = 0);
    panBy(svg, vx * dt, vy * dt);
    const decay = Math.pow(0.995, dt); // about a third of a second to slow right down
    vx *= decay;
    vy *= decay;
    glide = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
  };
  glide = requestAnimationFrame(step);
}

export function initZoom(root: HTMLElement) {
  const pts = new Map<number, { x: number; y: number }>();
  let moved = 0;
  let lastTap = 0;
  // Recent single-finger moves, to measure how fast the board was flicked.
  let trail: { t: number; x: number; y: number }[] = [];

  root.addEventListener(
    'wheel',
    (e) => {
      const svg = (e.target as Element).closest?.('svg.map') as SVGSVGElement | null;
      if (!svg || !base) return;
      stopGlide();
      if (e.ctrlKey) {
        e.preventDefault();
        // Trackpad pinches send small deltas; a mouse wheel notch is ~100, so cap it.
        zoomAt(svg, e.clientX, e.clientY, Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) * 0.01));
      } else if (view) {
        e.preventDefault();
        panBy(svg, -e.deltaX, -e.deltaY);
      }
    },
    { passive: false },
  );

  // Safari on a Mac reports trackpad pinches as gesture events instead of ctrl+wheel.
  let gScale = 1;
  root.addEventListener('gesturestart', (e) => {
    if (pts.size || !(e.target as Element).closest?.('svg.map')) return;
    e.preventDefault();
    gScale = 1;
  });
  root.addEventListener('gesturechange', (e) => {
    const svg = (e.target as Element).closest?.('svg.map') as SVGSVGElement | null;
    if (pts.size || !svg || !base) return;
    e.preventDefault();
    const g = e as unknown as { scale: number; clientX: number; clientY: number };
    zoomAt(svg, g.clientX, g.clientY, g.scale / gScale);
    gScale = g.scale;
  });

  root.addEventListener('pointerdown', (e) => {
    const svg = (e.target as Element).closest?.('svg.map') as SVGSVGElement | null;
    if (!svg) return;
    stopGlide();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) moved = 0;
    trail = [];
  });

  root.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const svg = svgOf(root);
    if (!svg || !base) return;
    if (pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const before = Math.hypot(a.x - b.x, a.y - b.y);
      p.x = e.clientX; p.y = e.clientY;
      const [c, d] = [...pts.values()];
      const after = Math.hypot(c.x - d.x, c.y - d.y);
      if (before > 0) zoomAt(svg, (c.x + d.x) / 2, (c.y + d.y) / 2, after / before);
      moved += 100;
      return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (!view) return;
    moved += Math.abs(dx) + Math.abs(dy);
    if (moved > 6) panBy(svg, dx, dy);
    const now = performance.now();
    trail.push({ t: now, x: e.clientX, y: e.clientY });
    trail = trail.filter((q) => now - q.t < 100);
  });

  const end = (e: PointerEvent) => {
    const wasPan = pts.size === 1 && moved > 6;
    if (!pts.delete(e.pointerId)) return;
    if (wasPan && e.type === 'pointerup' && trail.length > 1 && performance.now() - trail[trail.length - 1].t < 60) {
      const a = trail[0], b = trail[trail.length - 1];
      const dt = Math.max(b.t - a.t, 1);
      startGlide(root, (b.x - a.x) / dt, (b.y - a.y) / dt);
    }
    if (pts.size === 1) trail = []; // lifting one finger of a pinch is not a flick
    if (moved > 6) {
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
    }
    if (pts.size === 0 && moved <= 6 && e.pointerType === 'touch') {
      const now = performance.now();
      if (now - lastTap < 300 && view) reset(root);
      lastTap = now;
    }
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);

  // A drag or pinch shouldn't also count as a tap on whatever was under the finger.
  root.addEventListener(
    'click',
    (e) => {
      if (suppressClick && (e.target as Element).closest?.('svg.map')) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );
  root.addEventListener('dblclick', (e) => {
    if (view && (e.target as Element).closest?.('svg.map')) reset(root);
  });
}

function reset(root: HTMLElement) {
  stopGlide();
  view = null;
  const svg = svgOf(root);
  if (svg) apply(svg);
}
