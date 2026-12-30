// The game moved from kid.cowneck.com to king.cowneck.com. Browsers keep saved data per address, so the old address
// (moved/index.js) sends a player's saved game and settings along in the link, once.

const OLD_ORIGIN = 'https://kid.cowneck.com';
const DONE_KEY = 'kid.moved.v1';

/** Call before anything reads saved data. Leaves the address as the player's original link had it. */
export function takeMovedData(): void {
  if (!location.hash.startsWith('#moved=')) return;
  let hash = '';
  try {
    const sent = JSON.parse(decodeURIComponent(location.hash.slice('#moved='.length))) as { hash?: unknown; data?: unknown };
    if (typeof sent.hash === 'string') hash = sent.hash;
    // Only the old site may fill in saved data: a link from anywhere else could plant someone else's.
    const fromOldSite = document.referrer !== '' && new URL(document.referrer).origin === OLD_ORIGIN;
    // Only once, so an old game can't come back after the player finishes it here.
    if (fromOldSite && localStorage.getItem(DONE_KEY) === null && sent.data && typeof sent.data === 'object') {
      for (const [key, value] of Object.entries(sent.data)) {
        if (key.startsWith('kid.') && typeof value === 'string' && localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }
      localStorage.setItem(DONE_KEY, '1');
    }
  } catch {
    /* unreadable link or storage unavailable: start fresh */
  }
  history.replaceState(null, '', location.pathname + location.search + hash);
}
