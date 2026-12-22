// Touch and hold a card to read it.

/**
 * Touch and hold a card to read its full text (a mouse gets the hover title). Releasing after the text shows
 * doesn't play the card.
 */
export function initLongPress(root: HTMLElement) {
  let timer = 0;
  let start: { x: number; y: number } | null = null;
  let shown = false;
  const hide = () => {
    clearTimeout(timer);
    start = null;
    root.querySelector('.card-tip')?.remove();
  };
  root.addEventListener('pointerdown', (e) => {
    const card = (e.target as Element).closest?.<HTMLElement>('.card[data-help]');
    if (!card || e.pointerType === 'mouse') return;
    hide();
    shown = false;
    start = { x: e.clientX, y: e.clientY };
    timer = window.setTimeout(() => {
      shown = true;
      const tip = document.createElement('div');
      tip.className = 'card-tip';
      tip.setAttribute('role', 'tooltip');
      tip.textContent = card.dataset.help ?? '';
      root.appendChild(tip);
      const r = card.getBoundingClientRect();
      const w = tip.offsetWidth;
      tip.style.left = `${Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8)}px`;
      tip.style.top = `${Math.max(8, r.top - tip.offsetHeight - 8)}px`;
    }, 450);
  });
  root.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) hide();
  });
  root.addEventListener('pointerup', hide);
  root.addEventListener('pointercancel', hide);
  root.addEventListener('contextmenu', (e) => {
    if ((e.target as Element).closest?.('.card')) e.preventDefault();
  });
  root.addEventListener(
    'click',
    (e) => {
      if (shown && (e.target as Element).closest?.('.card')) {
        e.stopPropagation();
        e.preventDefault();
      }
      shown = false;
    },
    true,
  );
}
