// What differs when the site runs inside the iOS app (Capacitor) instead of a browser.

/** Where the game lives on the web: links people share must point here, not at the app's own address. */
export const WEB_URL = 'https://kid.cowneck.com/';

/** True inside the iOS app: Capacitor adds `window.Capacitor` before the page loads. Browsers never have it. */
export function isApp(): boolean {
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return cap?.isNativePlatform?.() === true;
}

/** Matches the status bar text to the game's theme, which can differ from the phone's. */
export function syncStatusBar(dark: boolean): void {
  if (!isApp()) return;
  void import('@capacitor/core')
    .then(({ SystemBars, SystemBarsStyle }) => SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }))
    .catch(() => {});
}
