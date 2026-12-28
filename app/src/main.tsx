import { ErrorBoundary } from './components/ErrorBoundary';
if (typeof window !== 'undefined') {
  const showBootCrash = (label: string, detail: unknown) => {
    const msg = detail instanceof Error ? `${detail.message}\n${detail.stack || ''}` : String(detail);
    let box = document.getElementById('gw-boot-crash');
    if (!box) {
      box = document.createElement('pre');
      box.id = 'gw-boot-crash';
      box.style.cssText = 'position:fixed;inset:12px;z-index:999999;background:#fef2f2;color:#991b1b;border:2px solid #dc2626;border-radius:10px;padding:12px;font-size:12px;white-space:pre-wrap;overflow:auto;';
      (document.body || document.documentElement).appendChild(box);
    }
    box.textContent = `${label}:\n${msg}`;
  };
  window.addEventListener('error', (e) => showBootCrash('Runtime Error', e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => showBootCrash('Unhandled Promise', e.reason));
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    if (!sessionStorage.getItem('gw_chunk_reloaded')) {
      sessionStorage.setItem('gw_chunk_reloaded', '1');
      window.location.reload();
    }
  });
}
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { Toaster } from 'sonner';
import './index.css';
import App from './App.tsx';
import { initTheme } from './lib/themeWipe';
import { initWebPwa } from './lib/pwa';

initTheme();
initWebPwa();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <ErrorBoundary resetKey="root">
        <App />
      </ErrorBoundary>
      <Toaster
        position="bottom-right"
        richColors
        closeButton
        toastOptions={{
          style: {
            fontFamily: "'Inter', system-ui, sans-serif",
            borderRadius: '14px',
          },
        }}
      />
    </MotionConfig>
  </StrictMode>,
);