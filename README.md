# GreenWatch

**Offline-First Community Tree Plantation & Urban Green Cover Monitoring Platform**  
Geographic Scope: Bengaluru Urban, Karnataka, India

GreenWatch closes the post-plantation accountability gap across community, NGO, and institutional plantation drives. Instead of stopping at Day-1 photos, it combines offline GPS-verified mobile capture, automated computer vision forensics, multi-tenant roster management, anonymous tree-cutting alerts, Sentinel-2 NDVI satellite telemetry, and drone canopy auditing into a single hybrid platform.

---

## Architecture Overview

| Tier | Stack | Responsibility |
| :--- | :--- | :--- |
| **1. Client & Hybrid Mobile (`app/`)** | React 19, TypeScript, Vite 8 (`es2019`), Capacitor Android, Leaflet / OSM | Bilingual (English & Kannada) UI, offline IndexedDB outbox (`offlineSync.ts`), RAM-buffered camera handling (`fileMemory.ts`), native Android notifications (`appNotifications.ts`), PDF/CSV exports |
| **2. Data, Auth & Spatial (`Supabase`)** | PostgreSQL, PostGIS, Row-Level Security (RLS), Supabase Auth & Realtime | Multi-tenant isolation, geospatial geofencing, Google OAuth 2.0 + Android deep links, live WebSocket drive notifications, whistleblower privacy views |
| **3. AI, CV & Integration API (`image-service/`)** | Python, FastAPI, Uvicorn (Render) | Headless REST API running OpenCV forensics, pHash deduplication, Pl@ntNet + Gemini Vision species ID, Google Earth Engine Sentinel-2 NDVI, ORB drone canopy diffs, Nominatim geocoding (`/org/geocode`), and HMAC-SHA256 OTP auth |
| **4. Outbound Messaging & Alerts** | Google Apps Script HTTPS Relay (Port 443) + `@capacitor/local-notifications` | 4-tier HTTPS email cascade (Apps Script -> Brevo -> Resend -> SMTP) for registration OTPs and unregistered roster reminders; native Android heads-up banners for registered app users |

---

## Key Features

- **Offline-First Field Capture:** Logs sapling photos and GPS coordinates in weak-signal zones via IndexedDB (`offlineSync.ts`) and buffers transient Android `content://` camera URIs in RAM (`fileMemory.ts`) to prevent `NotReadableError` crashes on budget devices.
- **Automated Photo Forensics & Dual-AI Species ID (`cv_engine.py`):** Filters blurry uploads, low-foliage/wilted plants (ExG green-cover gate), and duplicate submissions (perceptual hashing), paired with Pl@ntNet + Gemini Vision consensus species verification.
- **Multi-Tenant Organizations & Roster Reconciliation (`org_engine.py`):** Organization-scoped dashboards with PostgreSQL RLS, CSV member roster uploads, unregistered volunteer reminders, and registration-only 6-digit HMAC-SHA256 OTP verification.
- **Geospatial Maps, Satellite NDVI & Drone Audits:** Interactive Leaflet + OpenStreetMap drive creation with server-proxied Nominatim geocoding, Google Earth Engine Sentinel-2 NDVI overlays (`gee_engine.py`), and ORB-aligned before/after drone vegetation change analysis (`drone_engine.py`).
- **Native Android Heads-Up Drive Alerts:** Subscribes to `public.drive_notifications` over Supabase Realtime with a 15-second fallback poll and `IMPORTANCE_HIGH` Android notifications.
- **Anonymous Cutting Alerts & Gamification:** No-login civic tree-cutting reporting protected by database-level privacy views, alongside milestone badges, leaderboards, and downloadable PDF certificates.

---

## Security & Hardening Status

- **Transport & Secret Custody:** All client/API/database traffic runs over HTTPS/TLS. Static APK inspection confirms zero embedded backend, AI, or `service_role` keys.
- **FastAPI Production Hardening:** Public `/docs`, `/redoc`, and `/openapi.json` routes are disabled (`HTTP 404`) and OWASP security headers (`HSTS`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`) are active.
- **Database Access Controls:** Public PII exposure on `users` / `volunteer_trust_scores` and anonymous RPC execution on `run_followup_reminder_job` are patched via `authenticated`-only RLS policies, `security_invoker = true`, and `REVOKE EXECUTE`.
- **In Progress:** Column-lock trigger and RPC-gated org onboarding, Bearer JWT enforcement on email dispatch, signed release APK (`debuggable=false`, `allowBackup=false`), and Storage/XSS hardening.

---

## Repository Structure

```text
GreenWatch/
|-- app/                      # React 19 + TypeScript + Vite 8 + Capacitor Android app
|   |-- src/
|   |   |-- pages/            # Auth, ProfileSetup, CreateDrive, AdminDashboard, MapView, Capture, CuttingAlert
|   |   |-- components/       # ErrorBoundary, GoogleOtpGate, VolunteerBadgesAndLeaderboard, SuperAdminOverlay
|   |   `-- lib/              # supabaseClient, offlineSync, fileMemory, appNotifications
|   `-- android/              # Native Capacitor Android Gradle project (JDK 21)
`-- image-service/            # Python FastAPI microservice (Render)
    |-- main.py               # ASGI entrypoint, routers & OWASP security headers
    |-- cv_engine.py          # OpenCV blur/ExG forensics, pHash, Pl@ntNet + Gemini Vision
    |-- gee_engine.py         # Google Earth Engine Sentinel-2 NDVI telemetry
    |-- drone_engine.py       # Aerial ExG/VARI & ORB before/after canopy diffing
    `-- org_engine.py         # Nominatim geocoding, HMAC-SHA256 OTP, 4-tier email relay
```

---

## Local Development & Build

### 1. Frontend (Web Preview)
```bash
cd app
npm install
npm run dev
```
Create `app/.env` with `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_BASE_URL`, and `VITE_IMAGE_API_URL`. Never place `service_role` or AI API keys in `app/.env`.

### 2. Android APK (Requires JDK 21)
```powershell
cd app
npm run build
npx cap sync android
cd android
.\gradlew.bat assembleDebug
```
Output APK: `app/android/app/build/outputs/apk/debug/app-debug.apk`. The Vite build targets `es2019` for compatibility with older Android System WebViews on budget devices.

### 3. FastAPI Compute Backend
```bash
cd image-service
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

---

## Roadmap

- Complete multi-tenant RLS column-lock triggers, RPC-gated onboarding, Bearer JWT email dispatch, and Storage/XSS hardening.
- Expand tree-cutting alerts with incident categorization, forensic evidence PDF export, and restoration drive workflows.
- Migrate backend, PostGIS, and Redis OTP state to a self-hosted Docker stack with direct SMTP.
- Ship signed release APKs, Firebase Cloud Messaging (FCM) push notifications, Vite bundle code-splitting, and scheduled Sentinel-2 canopy-change alerts.