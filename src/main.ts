import { initI18n, t } from './i18n';
import { initAnalytics } from './ui/analytics';
import { startApp } from './ui/app';
import { takeMovedData } from './ui/moved';
import { appReady, isApp } from './ui/native';

takeMovedData();

void initI18n()
  .catch(() => 'en')
  .then(() => {
    startApp(document.getElementById('app')!);
    initAnalytics();
  })
  .finally(appReady);

function showUpdateToast(onReload: () => void) {
  if (document.querySelector('.pwa-update')) return;
  const bar = document.createElement('div');
  bar.className = 'pwa-update';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span>${t('Update ready')}</span><button type="button" class="primary">${t('Reload')}</button><button type="button" class="pwa-dismiss" aria-label="${t('Dismiss')}">✕</button>`;
  bar.querySelector('.primary')?.addEventListener('click', () => {
    const btn = bar.querySelector<HTMLButtonElement>('.primary');
    if (btn) btn.disabled = true;
    onReload();
  });
  bar.querySelector('.pwa-dismiss')?.addEventListener('click', () => bar.remove());
  document.body.appendChild(bar);
}

// The iOS app carries its own copy of the site, so it needs no offline cache.
if (import.meta.env.PROD && !isApp() && 'serviceWorker' in navigator) {
  let reloading = false;
  const triggerReload = () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  };

  navigator.serviceWorker
    .register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      let awaitingActivation = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (awaitingActivation) triggerReload();
      });

      const promptUpdate = () => {
        if (!reg.waiting) return;
        showUpdateToast(() => {
          if (reg.waiting) {
            awaitingActivation = true;
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            // Fallback in case controllerchange doesn't fire (e.g. SW already activated).
            window.setTimeout(triggerReload, 1500);
          } else {
            triggerReload();
          }
        });
      };

      if (reg.waiting && navigator.serviceWorker.controller) {
        promptUpdate();
      }

      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            promptUpdate();
          }
        });
      });

      let lastCheck = Date.now();
      const checkUpdate = (force = false) => {
        if (navigator.onLine === false) return;
        const now = Date.now();
        if (!force && now - lastCheck < 60_000) return;
        lastCheck = now;
        void reg.update().catch(() => {});
      };

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkUpdate(false);
      });
      window.addEventListener('online', () => checkUpdate(true));
    })
    .catch(() => {});
}
