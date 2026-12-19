import React from 'react';
import { createRoot } from 'react-dom/client';
const App = React.lazy(() => import('./App.tsx'));
const Admin = React.lazy(() => import('./Admin.tsx'));
const Tracking = React.lazy(() => import('./Tracking.tsx'));
const Indicacao = React.lazy(() => import('./Indicacao.tsx'));
import { publicAssetUrl } from './pwa.ts';
import { applyPageMetadata } from './page-metadata.ts';
import { playMoneyDropSound, unlockMoneyDropSound } from './notifications.ts';
import './styles.css';
import './brand.css';
import './profile.css';
import './admin.css';
import './wolf.css';

function referralTokenFromHash(): string | null {
  const match = /^#\/indicacao\/([A-Za-z0-9_-]{8,160})\/?$/.exec(window.location.hash);
  return match ? match[1] : null;
}
function currentPage() {
  if (referralTokenFromHash()) return 'indicacao';
  if (window.location.hash === '#/rastreio' || /^\/rastreio\/?$/.test(window.location.pathname)) return 'tracking';
  if (window.location.hash === '#/admin' || (/\/admin\/?$/.test(window.location.pathname) && !window.location.hash)) return 'admin';
  return 'portal';
}

function Router() {
  const [page, setPage] = React.useState(currentPage);
  const [referralToken, setReferralToken] = React.useState(() => referralTokenFromHash());
  const admin = page === 'admin';
  const tracking = page === 'tracking';
  React.useEffect(() => {
    const unlock = () => unlockMoneyDropSound();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  }, []);
  React.useEffect(() => {
    if (!admin || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'lucro-certo-money-drop' && event.data.target === 'admin') playMoneyDropSound();
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [admin]);
  React.useEffect(() => {
    // Update an already-installed worker without asking permission or replacing its subscription.
    if (tracking || !('serviceWorker' in navigator)) return;
    let running = false;
    async function refreshWorker() {
      if (running || document.visibilityState === 'hidden' || !navigator.onLine) return;
      running = true;
      try { const registration = await navigator.serviceWorker.getRegistration(publicAssetUrl('notifications-worker.js')); await registration?.update(); }
      catch { /* Keep the installed worker usable when offline or during an update failure. */ }
      finally { running = false; }
    }
    void refreshWorker();
    const interval = window.setInterval(refreshWorker, 60 * 60 * 1000);
    window.addEventListener('pageshow', refreshWorker); window.addEventListener('online', refreshWorker); document.addEventListener('visibilitychange', refreshWorker);
    return () => { window.clearInterval(interval); window.removeEventListener('pageshow', refreshWorker); window.removeEventListener('online', refreshWorker); document.removeEventListener('visibilitychange', refreshWorker); };
  }, [tracking]);
  React.useEffect(() => { const change = () => { setPage(currentPage()); setReferralToken(referralTokenFromHash()); }; window.addEventListener('hashchange', change); window.addEventListener('popstate', change); return () => { window.removeEventListener('hashchange', change); window.removeEventListener('popstate', change); }; }, []);
  React.useEffect(() => {
    const theme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (theme) theme.content = tracking ? '#f1f4f8' : '#090c12';
    const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (manifest) manifest.href = publicAssetUrl(admin ? 'admin.webmanifest' : 'manifest.webmanifest');
    const appleName = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    if (appleName) appleName.content = 'Lucro Certo Pay';
    const appName = document.querySelector<HTMLMetaElement>('meta[name="application-name"]');
    if (appName) appName.content = 'Lucro Certo Pay';
    const appleIcon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (appleIcon) appleIcon.href = publicAssetUrl('lucro-certo-wolf-icon-192.png');
    // The authenticated portal owns its title; the router must not overwrite it.
    if (admin || tracking) applyPageMetadata(tracking ? 'tracking' : 'admin');
  }, [admin, tracking]);
  return page === 'indicacao' && referralToken ? <Indicacao token={referralToken} /> : tracking ? <Tracking /> : admin ? <Admin /> : <App />;
}
createRoot(document.getElementById('root')!).render(
  <React.StrictMode><React.Suspense fallback={<main className="portal-shell" role="status">Carregando Lucro Certo Pay…</main>}><Router /></React.Suspense></React.StrictMode>,
);
