import { Capacitor } from '@capacitor/core';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<(ready: boolean) => void>();

export function initWebPwa(): void {
  if (typeof window === 'undefined' || Capacitor.isNativePlatform()) return;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    promptListeners.forEach((fn) => fn(true));
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    promptListeners.forEach((fn) => fn(false));
  });

  if ('serviceWorker' in navigator && (window.isSecureContext || window.location.hostname === 'localhost')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

export function hasInstallPrompt(): boolean {
  return deferredPrompt !== null;
}

export function onInstallPromptChange(cb: (ready: boolean) => void): () => void {
  promptListeners.add(cb);
  cb(deferredPrompt !== null);
  return () => promptListeners.delete(cb);
}

export async function triggerPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable';
  await deferredPrompt.prompt();
  const choice = await deferredPrompt.userChoice;
  deferredPrompt = null;
  promptListeners.forEach((fn) => fn(false));
  return choice.outcome;
}

export async function getPrecacheKb(): Promise<number> {
  if (typeof caches === 'undefined') return 0;
  try {
    const names = await caches.keys();
    let bytes = 0;
    for (const name of names) {
      if (!name.startsWith('greenwatch-')) continue;
      const cache = await caches.open(name);
      const keys = await cache.keys();
      for (const req of keys) {
        const res = await cache.match(req);
        if (!res) continue;
        const cl = res.headers.get('content-length');
        if (cl && !Number.isNaN(Number(cl))) {
          bytes += Number(cl);
        } else {
          const buf = await res.clone().arrayBuffer().catch(() => null);
          if (buf) bytes += buf.byteLength;
        }
      }
    }
    return Math.round(bytes / 1024);
  } catch {
    return 0;
  }
}