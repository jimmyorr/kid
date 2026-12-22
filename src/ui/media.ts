// Screen layouts, as live media queries.

function liveMediaQuery(query: string) {
  const list = matchMedia(query);
  return {
    // WebKit can leave a cached MediaQueryList.matches stale after rotating landscape -> portrait;
    // querying matchMedia(query).matches freshly always reflects the live viewport.
    get matches() {
      return matchMedia(query).matches;
    },
    addEventListener: list.addEventListener.bind(list),
  };
}

/** Wide screens: the log fills the bottom of the right column instead of sharing a strip under the board. */
export const WIDE = liveMediaQuery('(min-width: 901px) and (min-height: 501px)');

/** Phones held upright: the portrait layout, where maps with a `portraitTurn` turn a quarter turn so a long map runs top to bottom. */
export const PORTRAIT = liveMediaQuery('(max-width: 700px) and (orientation: portrait)');

/** Phones too small for the real map to stay legible: very narrow, or short (an SE-sized phone in Safari). */
export const SMALL_PHONE = liveMediaQuery('(orientation: portrait) and (max-width: 340px), (orientation: portrait) and (max-width: 700px) and (max-height: 620px)');

/** Sideways phones: mirrors CSS .rotate-notice media query so JS can pause auto-pass and mark the app inert. */
export const ROTATE_NOTICE = liveMediaQuery('(orientation: landscape) and (max-height: 500px) and (pointer: coarse)');
