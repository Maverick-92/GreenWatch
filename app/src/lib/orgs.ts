import { API_BASE_URL } from './supabaseClient';

export interface Organization {
  id: string;
  name: string;
  org_type: 'nss' | 'ngo' | 'municipal';
  join_code: string | null;
}

export interface GeocodeResult {
  display_name: string;
  lat: number;
  lng: number;
}

export async function forwardGeocode(query: string): Promise<GeocodeResult[]> {
  const base = API_BASE_URL.replace(/\/+$/, '');
  const res = await fetch(`${base}/org/geocode?q=${encodeURIComponent(query)}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: GeocodeResult[] };
  return data.results || [];
}