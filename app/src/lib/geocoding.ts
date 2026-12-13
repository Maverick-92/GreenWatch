import { API_BASE_URL } from './supabaseClient';

const geoCache = new Map<string, string>();

export async function reverseGeocode(lat: number, lng: number): Promise<string> {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = geoCache.get(key);
  if (cached) return cached;

  const fallback = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  try {
    const base = API_BASE_URL.replace(/\/+$/, '');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6500);
    const res = await fetch(`${base}/reverse-geocode?lat=${lat}&lng=${lng}`, {
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) return fallback;
    const data = (await res.json()) as { place_name?: string };
    const label = data.place_name?.trim() || fallback;
    geoCache.set(key, label);
    return label;
  } catch {
    return fallback;
  }
}