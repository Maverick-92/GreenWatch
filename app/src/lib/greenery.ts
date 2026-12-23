import { supabase } from "./supabaseClient";

export interface GreeneryTileResponse {
  tile_url: string | null;
  status: "ok" | "gee_not_configured" | "no_imagery";
  cached: boolean;
  ndvi_threshold: number;
  bbox: [number, number, number, number]; // [west, south, east, north]
  attribution: string;
  generated_at: number | null;
  expires_at: number | null;
  message: string | null;
}

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://127.0.0.1:8000";

export async function fetchGreeneryTiles(): Promise<GreeneryTileResponse> {
  const token = (await supabase.auth.getSession()).data.session?.access_token;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${API_BASE}/greenery-tiles`, { headers });
  if (!res.ok) throw new Error(`Greenery service error (${res.status})`);
  return (await res.json()) as GreeneryTileResponse;
}