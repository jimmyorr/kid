import { initI18n, t } from './i18n';
import { startApp } from './ui/app';

void initI18n().then(() => {
  startApp(document.getElementById('app')!);
});

function showUpdateToast() {
  if (document.querySelector('.pwa-update')) return;
  const bar = document.createElement('div');
  bar.className = 'pwa-update';
  bar.setAttribute('role', 'status');
  bar.innerHTML = `<span>${t('Update ready')}</span><button type="button" class="primary">${t('Reload')}</button><button type="button" class="pwa-dismiss" aria-label="${t('Dismiss')}">✕</button>`;
  bar.querySelector('.primary')?.addEventListener('click', () => location.reload());
  bar.querySelector('.pwa-dismiss')?.addEventListener('click', () => bar.remove());
  document.body.appendChild(bar);
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) showUpdateToast();
    });
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        let lastCheck = Date.now();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          const now = Date.now();
          if (now - lastCheck < 60_000) return;
          lastCheck = now;
          void reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  });
}
