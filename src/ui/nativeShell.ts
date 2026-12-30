// Capacitor plugin calls, loaded only inside the iOS app (see native.ts).

import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { FirebaseAnalytics } from '@capacitor-firebase/analytics';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { Keyboard } from '@capacitor/keyboard';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';
import type { SoundCue } from './sound';

export async function ready() {
  // The ‹ › Done bar above the keyboard belongs to web forms.
  await Keyboard.setAccessoryBarVisible({ isVisible: false }).catch(() => {});
  await SplashScreen.hide({ fadeOutDuration: 200 });
}

export const setStatusBar = (dark: boolean) =>
  SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light });

export const tap = () => Haptics.impact({ style: ImpactStyle.Light });

export async function cue(kind: SoundCue) {
  if (kind === 'control') await Haptics.impact({ style: ImpactStyle.Medium });
  if (kind === 'unrest') await Haptics.notification({ type: NotificationType.Warning });
  if (kind === 'win') await Haptics.notification({ type: NotificationType.Success });
  if (kind === 'loss') await Haptics.notification({ type: NotificationType.Error });
}

export const share = (content: { text?: string; url?: string }) => Share.share(content);

export const logEvent = (name: string, params: Record<string, string | number>) =>
  FirebaseAnalytics.logEvent({ name, params });
