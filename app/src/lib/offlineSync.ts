import { openDB } from 'idb';
import { API_BASE_URL, supabase } from './supabaseClient';
import { stripExifToJpeg } from './imageCompress';

export interface DriveRecord {
  id: number;
  title: string;
  lat: number | null;
  lng: number | null;
  geofence_radius_m: number;
  drive_date: string;
  status: string;
}

export interface TreeRecord {
  id: number;
  client_id: string;
  drive_id: number | null;
  drive_title: string | null;
  planted_by: string | null;
  volunteer_name: string | null;
  org_or_usn: string | null;
  species: string;
  lat: number;
  lng: number;
  location_source: 'exif' | 'live_gps' | 'manual';
  out_of_drive_zone: boolean;
  photo_url: string;
  blur_score: number | null;
  image_phash: string | null;
  duplicate_flag: boolean;
  admin_verified: boolean;
  planted_date: string;
  status: 'Alive' | 'Dead';
  created_at: string;
}

export interface PendingSapling {
  client_id: string;
  drive_id: number | null;
  drive_lat: number | null;
  drive_lng: number | null;
  geofence_radius_m: number;
  species: string;
  lat: number;
  lng: number;
  location_source: 'exif' | 'live_gps' | 'manual';
  photo_blob: Blob;
  photo_name: string;
  created_at: string;
}

export interface PendingSurvival {
  client_id: string;
  tree_id: number;
  tree_species: string;
  status: 'Alive' | 'Dead';
  photo_blob: Blob;
  photo_name: string;
  created_at: string;
}

interface StoredSapling extends Omit<PendingSapling, 'photo_blob'> {
  photo_blob?: Blob;
  photo_buffer?: ArrayBuffer;
  photo_type?: string;
}

interface StoredSurvival extends Omit<PendingSurvival, 'photo_blob'> {
  photo_blob?: Blob;
  photo_buffer?: ArrayBuffer;
  photo_type?: string;
}

export interface VerifyResult {
  verdict: 'PASS' | 'FLAG_DUPLICATE' | 'FLAG_GEOFENCE' | 'REJECT_BLUR' | 'REJECT_NO_PLANT';
  verification_status?: 'auto_verified' | 'needs_review' | 'rejected';
  rejection_reason?: string | null;
  image_phash: string;
  image_dhash: string;
  blur_score: number;
  is_blurry: boolean;
  foliage_pct?: number;
  is_plant?: boolean;
  species_common?: string | null;
  species_scientific?: string | null;
  species_confidence?: number;
  species_source?: string | null;
  is_duplicate: boolean;
  closest_bit_distance: number | null;
  exif_gps: { has_exif_gps: boolean; lat: number | null; lng: number | null; timestamp: string | null };
  distance_from_drive_m: number | null;
  out_of_drive_zone: boolean;
}

export interface UploadOutcome {
  ok: boolean;
  rejected: boolean;
  message: string;
  cv?: VerifyResult;
  distanceM?: number | null;
  outOfZone?: boolean;
  autoVerified?: boolean;
  detectedSpecies?: string;
}

export interface SyncSummary {
  synced: number;
  rejected: number;
  failed: number;
  details: string[];
}

const DB_NAME = 'greenwatch-offline';
const SAPLING_STORE = 'pending_saplings';
const SURVIVAL_STORE = 'pending_survivals';

async function getDb() {
  return openDB(DB_NAME, 2, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(SAPLING_STORE)) {
        db.createObjectStore(SAPLING_STORE, { keyPath: 'client_id' });
      }
      if (!db.objectStoreNames.contains(SURVIVAL_STORE)) {
        db.createObjectStore(SURVIVAL_STORE, { keyPath: 'client_id' });
      }
    },
  });
}

async function toArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return await blob.arrayBuffer();
  }
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error('Failed to read photo bytes'));
    reader.readAsArrayBuffer(blob);
  });
}

function hydrateSapling(row: StoredSapling): PendingSapling {
  const { photo_buffer, photo_type, photo_blob, ...rest } = row;
  const blob =
    photo_buffer instanceof ArrayBuffer
      ? new Blob([photo_buffer], { type: photo_type || 'image/jpeg' })
      : photo_blob instanceof Blob
        ? photo_blob
        : new Blob([], { type: photo_type || 'image/jpeg' });
  return { ...rest, photo_blob: blob };
}

function hydrateSurvival(row: StoredSurvival): PendingSurvival {
  const { photo_buffer, photo_type, photo_blob, ...rest } = row;
  const blob =
    photo_buffer instanceof ArrayBuffer
      ? new Blob([photo_buffer], { type: photo_type || 'image/jpeg' })
      : photo_blob instanceof Blob
        ? photo_blob
        : new Blob([], { type: photo_type || 'image/jpeg' });
  return { ...rest, photo_blob: blob };
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return Math.round(2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export async function queueOfflineSapling(
  item: Omit<PendingSapling, 'client_id' | 'created_at'>
): Promise<PendingSapling> {
  const db = await getDb();
  const { photo_blob, ...rest } = item;
  const photo_buffer = await toArrayBuffer(photo_blob);
  const photo_type = photo_blob.type || 'image/jpeg';
  const stored: StoredSapling = {
    ...rest,
    photo_buffer,
    photo_type,
    client_id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
  };
  await db.put(SAPLING_STORE, stored);
  return {
    ...rest,
    client_id: stored.client_id,
    created_at: stored.created_at,
    photo_blob: new Blob([photo_buffer], { type: photo_type }),
  };
}

export async function queueOfflineSurvival(
  item: Omit<PendingSurvival, 'client_id' | 'created_at'>
): Promise<PendingSurvival> {
  const db = await getDb();
  const { photo_blob, ...rest } = item;
  const photo_buffer = await toArrayBuffer(photo_blob);
  const photo_type = photo_blob.type || 'image/jpeg';
  const stored: StoredSurvival = {
    ...rest,
    photo_buffer,
    photo_type,
    client_id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
  };
  await db.put(SURVIVAL_STORE, stored);
  return {
    ...rest,
    client_id: stored.client_id,
    created_at: stored.created_at,
    photo_blob: new Blob([photo_buffer], { type: photo_type }),
  };
}

export async function getPendingSaplings(): Promise<PendingSapling[]> {
  const db = await getDb();
  const rows = (await db.getAll(SAPLING_STORE)) as StoredSapling[];
  return rows.map(hydrateSapling);
}

export async function getPendingSurvivals(): Promise<PendingSurvival[]> {
  const db = await getDb();
  const rows = (await db.getAll(SURVIVAL_STORE)) as StoredSurvival[];
  return rows.map(hydrateSurvival);
}

export async function getPendingTotalCount(): Promise<number> {
  const [saplings, survivals] = await Promise.all([getPendingSaplings(), getPendingSurvivals()]);
  return saplings.length + survivals.length;
}

export async function removePendingSapling(client_id: string): Promise<void> {
  const db = await getDb();
  await db.delete(SAPLING_STORE, client_id);
}

export async function removePendingSurvival(client_id: string): Promise<void> {
  const db = await getDb();
  await db.delete(SURVIVAL_STORE, client_id);
}

async function verifyPhotoWithApi(
  blob: Blob,
  fileName: string,
  existingHashes: string[],
  driveLat: number | null,
  driveLng: number | null,
  geofenceRadiusM: number
): Promise<VerifyResult> {
  const form = new FormData();
  form.append('file', blob, fileName || 'photo.jpg');
  form.append('existing_hashes', JSON.stringify(existingHashes));
  if (driveLat !== null && driveLng !== null) {
    form.append('drive_lat', String(driveLat));
    form.append('drive_lng', String(driveLng));
    form.append('geofence_radius_m', String(geofenceRadiusM));
  }

  const baseUrl = API_BASE_URL.replace(/\/+$/, '');
  const token = (await supabase.auth.getSession()).data.session?.access_token;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${baseUrl}/verify-photo`, { method: 'POST', headers, body: form });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Photo verification API error (${res.status})${detail ? `: ${detail.slice(0, 140)}` : ''}`);
  }
  return (await res.json()) as VerifyResult;
}

async function uploadPhotoToStorage(
  folder: 'trees' | 'survival',
  clientId: string,
  blob: Blob,
  _fileName: string
): Promise<string> {
  const cleanBlob = await stripExifToJpeg(blob);
  const path = `${folder}/${clientId}.jpg`;
  const { error } = await supabase.storage.from('sapling-photos').upload(path, cleanBlob, {
    upsert: true,
    contentType: 'image/jpeg',
  });
  if (error) throw new Error(`Storage upload failed: ${error.message}`);
  const { data } = supabase.storage.from('sapling-photos').getPublicUrl(path);
  return data.publicUrl;
}

export async function submitSaplingOnline(params: {
  clientId?: string;
  userId: string;
  driveId: number | null;
  driveLat: number | null;
  driveLng: number | null;
  geofenceRadiusM: number;
  species?: string;
  lat: number;
  lng: number;
  locationSource: 'exif' | 'live_gps' | 'manual';
  photoBlob: Blob;
  photoName: string;
}): Promise<UploadOutcome> {
  const clientId = params.clientId || crypto.randomUUID();
  const memBytes = await toArrayBuffer(params.photoBlob);
  const memBlob = new Blob([memBytes], { type: params.photoBlob.type || 'image/jpeg' });

  // 1. Fetch existing hashes for pHash duplicate screening
  const { data: hashRows } = await supabase
    .from('trees')
    .select('image_phash')
    .not('image_phash', 'is', null)
    .order('created_at', { ascending: false })
    .limit(500);

  const existingHashes = (hashRows || [])
    .map((r) => r.image_phash as string)
    .filter((h) => typeof h === 'string' && h.length === 16);

  // 2. Run FastAPI blur + ExG foliage + dual species ID + pHash + EXIF screening
  const cv = await verifyPhotoWithApi(
    memBlob,
    params.photoName,
    existingHashes,
    params.driveLat,
    params.driveLng,
    params.geofenceRadiusM
  );

  if (cv.is_blurry || cv.verdict === 'REJECT_BLUR') {
    return {
      ok: false,
      rejected: true,
      cv,
      message:
        cv.rejection_reason ||
        `Photo rejected as blurry (score ${cv.blur_score} < 50). Please retake a sharp photo.`,
    };
  }

  if (cv.is_plant === false || cv.verdict === 'REJECT_NO_PLANT') {
    return {
      ok: false,
      rejected: true,
      cv,
      message:
        cv.rejection_reason ||
        `No living plant detected (foliage ${cv.foliage_pct ?? 0}%). Point camera clearly at the sapling.`,
    };
  }

  // 3. Upload verified photo to Supabase Storage
  const photoUrl = await uploadPhotoToStorage('trees', clientId, memBlob, params.photoName);

  // 4. Compute geofence fallback if GPS came from live_gps rather than EXIF
  let distanceM = cv.distance_from_drive_m;
  if (distanceM === null && params.driveLat !== null && params.driveLng !== null) {
    distanceM = haversineMeters(params.lat, params.lng, params.driveLat, params.driveLng);
  }
  const outOfZone =
    cv.out_of_drive_zone || (distanceM !== null && distanceM > params.geofenceRadiusM);

  const detectedSpecies =
    cv.species_common?.trim() ||
    (params.species && params.species !== 'Auto-ID on sync' ? params.species.trim() : '') ||
    'Unidentified Sapling';

  const autoVerified =
    cv.verification_status === 'auto_verified' && !outOfZone && !cv.is_duplicate;

  // 5. Idempotent insert into PostGIS trees table
  const { error } = await supabase.from('trees').upsert(
    {
      client_id: clientId,
      drive_id: params.driveId,
      planted_by: params.userId,
      species: detectedSpecies,
      location_geom: `SRID=4326;POINT(${params.lng} ${params.lat})`,
      location_source: params.locationSource,
      out_of_drive_zone: outOfZone,
      photo_url: photoUrl,
      blur_score: cv.blur_score,
      image_phash: cv.image_phash,
      image_dhash: cv.image_dhash,
      duplicate_flag: cv.is_duplicate,
      admin_verified: autoVerified,
      status: 'Alive',
    },
    { onConflict: 'client_id', ignoreDuplicates: true }
  );

  if (error) throw new Error(`Database save failed: ${error.message}`);

  const warnParts: string[] = [];
  if (cv.is_duplicate) warnParts.push(`Duplicate match (distance ${cv.closest_bit_distance})`);
  if (outOfZone && distanceM !== null) warnParts.push(`Outside drive zone (${Math.round(distanceM)} m)`);
  if (!autoVerified && warnParts.length === 0) warnParts.push('Low species confidence');

  const confPct = cv.species_confidence ? `${Math.round(cv.species_confidence * 100)}%` : '';

  return {
    ok: true,
    rejected: false,
    cv,
    distanceM,
    outOfZone,
    autoVerified,
    detectedSpecies,
    message:
      warnParts.length > 0
        ? `Saved for Admin Review (${detectedSpecies}): ${warnParts.join(' | ')}`
        : `Auto-Verified! Identified as ${detectedSpecies}${confPct ? ` (${confPct})` : ''}.`,
  };
}

export async function submitSurvivalOnline(params: {
  clientId?: string;
  userId: string;
  treeId: number;
  status: 'Alive' | 'Dead';
  photoBlob: Blob;
  photoName: string;
}): Promise<UploadOutcome> {
  const clientId = params.clientId || crypto.randomUUID();
  const memBytes = await toArrayBuffer(params.photoBlob);
  const memBlob = new Blob([memBytes], { type: params.photoBlob.type || 'image/jpeg' });

  const [{ data: treeRow }, { data: survivalRows }] = await Promise.all([
    supabase.from('trees').select('image_phash').eq('id', params.treeId).maybeSingle(),
    supabase
      .from('survival_logs')
      .select('image_phash')
      .not('image_phash', 'is', null)
      .order('checked_at', { ascending: false })
      .limit(300),
  ]);

  const existingHashes: string[] = [];
  if (treeRow?.image_phash) existingHashes.push(treeRow.image_phash as string);
  for (const row of survivalRows || []) {
    if (typeof row.image_phash === 'string' && row.image_phash.length === 16) {
      existingHashes.push(row.image_phash);
    }
  }

  // Note: Only enforce blur on survival checks so 'Dead' brown saplings aren't rejected by ExG green check
  const cv = await verifyPhotoWithApi(memBlob, params.photoName, existingHashes, null, null, 500);
  if (cv.is_blurry) {
    return {
      ok: false,
      rejected: true,
      cv,
      message: `Survival photo rejected as blurry (score ${cv.blur_score} < 50). Retake clearly.`,
    };
  }

  const photoUrl = await uploadPhotoToStorage('survival', clientId, memBlob, params.photoName);

  const { error } = await supabase.from('survival_logs').upsert(
    {
      client_id: clientId,
      tree_id: params.treeId,
      checked_by: params.userId,
      status: params.status,
      photo_url: photoUrl,
      blur_score: cv.blur_score,
      image_phash: cv.image_phash,
      duplicate_flag: cv.is_duplicate,
    },
    { onConflict: 'client_id', ignoreDuplicates: true }
  );

  if (error) throw new Error(`Survival log save failed: ${error.message}`);

  return {
    ok: true,
    rejected: false,
    cv,
    message: cv.is_duplicate
      ? `Survival logged as ${params.status} (FLAGGED: photo resembles an earlier upload, distance ${cv.closest_bit_distance})`
      : `Survival check saved: Sapling #${params.treeId} marked ${params.status}!`,
  };
}

export async function syncAllPending(userId: string): Promise<SyncSummary> {
  const summary: SyncSummary = { synced: 0, rejected: 0, failed: 0, details: [] };
  if (!navigator.onLine) return summary;

  const saplings = await getPendingSaplings();
  for (const item of saplings) {
    try {
      const res = await submitSaplingOnline({
        clientId: item.client_id,
        userId,
        driveId: item.drive_id,
        driveLat: item.drive_lat,
        driveLng: item.drive_lng,
        geofenceRadiusM: item.geofence_radius_m,
        species: item.species,
        lat: item.lat,
        lng: item.lng,
        locationSource: item.location_source,
        photoBlob: item.photo_blob,
        photoName: item.photo_name,
      });
      if (res.ok) {
        await removePendingSapling(item.client_id);
        summary.synced += 1;
        summary.details.push(`Synced sapling (${res.detectedSpecies || item.species}): ${res.message}`);
      } else if (res.rejected) {
        await removePendingSapling(item.client_id);
        summary.rejected += 1;
        summary.details.push(`Rejected queued sapling: ${res.message}`);
      }
    } catch (err) {
      summary.failed += 1;
      summary.details.push(`Retry pending: ${(err as Error).message}`);
    }
  }

  const survivals = await getPendingSurvivals();
  for (const item of survivals) {
    try {
      const res = await submitSurvivalOnline({
        clientId: item.client_id,
        userId,
        treeId: item.tree_id,
        status: item.status,
        photoBlob: item.photo_blob,
        photoName: item.photo_name,
      });
      if (res.ok) {
        await removePendingSurvival(item.client_id);
        summary.synced += 1;
        summary.details.push(`Synced survival (#${item.tree_id} ${item.status})`);
      } else if (res.rejected) {
        await removePendingSurvival(item.client_id);
        summary.rejected += 1;
        summary.details.push(`Rejected queued survival (#${item.tree_id}): ${res.message}`);
      }
    } catch (err) {
      summary.failed += 1;
      summary.details.push(`Retry pending for survival #${item.tree_id}: ${(err as Error).message}`);
    }
  }

  return summary;
}