import { Capacitor, registerPlugin } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

interface LocationHelperPlugin {
  ensureLocationReady(): Promise<{
    granted: boolean;
    enabled: boolean;
    openedSettings: boolean;
  }>;
}

const LocationHelper = registerPlugin<LocationHelperPlugin>('LocationHelper');

export interface GpsPosition {
  lat: number;
  lng: number;
  accuracy: number | null;
}

function getBrowserFix(highAccuracy: boolean, timeoutMs: number): Promise<GpsPosition> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('GPS is not supported on this device.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
        });
      },
      (err) => reject(new Error(err?.message || 'Unable to lock GPS location.')),
      { enableHighAccuracy: highAccuracy, timeout: timeoutMs, maximumAge: 8000 }
    );
  });
}

function waitForAppResume(timeoutMs = 60000): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let listenerHandle: { remove: () => Promise<void> } | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
      if (listenerHandle) void listenerHandle.remove();
      window.setTimeout(resolve, 700);
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') finish();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    document.addEventListener('visibilitychange', onVis);
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) finish();
    }).then((h) => {
      listenerHandle = h;
    });
  });
}

export async function acquireDeviceGps(
  onSettingsOpened?: () => void
): Promise<GpsPosition> {
  if (Capacitor.isNativePlatform()) {
    try {
      const status = await LocationHelper.ensureLocationReady();
      if (!status.granted) {
        throw new Error('Location permission was denied. Allow location access when prompted.');
      }
      if (!status.enabled) {
        if (status.openedSettings) {
          onSettingsOpened?.();
          await waitForAppResume();
        } else {
          throw new Error('Location is off. Tap Retry GPS to turn it on.');
        }
      }
    } catch (err) {
      // Rethrow user-facing denials; ignore if plugin unavailable on web
      if (err instanceof Error && /Location/.test(err.message)) throw err;
    }
  }

  try {
    return await getBrowserFix(true, 14000);
  } catch {
    return await getBrowserFix(false, 10000);
  }
}