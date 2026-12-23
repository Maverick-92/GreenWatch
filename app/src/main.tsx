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
}
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary resetKey="root"><App /></ErrorBoundary>
  </StrictMode>,
)
