# GreenWatch — Community Tree Plantation & Urban Green Cover Monitoring Portal

> **Course Project (`1BCP308`)** · Department of CSE (AI & ML), RNS Institute of Technology, Bengaluru
> **Project Guide:** Ms. Ganga M S · **Build:** Web Portal + Native Android APK (`com.rnsit.greenwatch`)

GreenWatch is an offline-first, AI-verified urban forestry and plantation accountability platform. Instead of relying on manual admin approvals or unverified photo uploads, GreenWatch combines **on-device offline capture**, **OpenCV forensic & foliage filtering**, **parallel Pl@ntNet + Gemini Vision species identification**, **UAV drone canopy auditing**, and **Sentinel-2 satellite NDVI mapping**.

---

## System Architecture

~~~text
+-------------------------------------------------------------------+
|  1. CLIENT LAYER (React + TypeScript + Vite + Capacitor Android)  |
|  - Google OAuth (Web + Android Custom Tab Deep Link)              |
|  - Role-Based Access: Public Citizen / Volunteer / NGO Admin      |
|  - IndexedDB Offline Photo & GPS Queue (auto-sync on reconnect)   |
+---------------------------------+---------------------------------+
                 |                                 |
                 v                                 v
+---------------------------------+ +-------------------------------+
|  2. SUPABASE (PostGIS + Auth)   | |  3. FASTAPI CV ENGINE (Render)|
|  - PostgreSQL + PostGIS 4326    | |  - Gate 1: OpenCV Blur, ExG   |
|  - Row Level Security (RLS)     | |    Foliage & pHash Duplicates |
|  - Identity-Protected Views     | |  - Gate 2: Parallel Pl@ntNet  |
|  - Sapling Photo Storage Bucket | |    + Gemini 3.8 Flash ID      |
+---------------------------------+ |  - Drone ExG/VARI + ORB/RANSAC|
                                    |  - Sentinel-2 NDVI Tiles (GEE)|
                                    +-------------------------------+
~~~

---

## Core Technical Highlights

### 1. Three-Stage Automated Sapling Verification (`image-service/cv_engine.py` & `species_engine.py`)
* **Stage 1 — Local OpenCV Forensics:**
  * **Sharpness Gate:** Center-ROI Laplacian variance rejects motion-blurred photos (`< 100.0`) on the spot.
  * **RGB Foliage Gate (`ExG` + `VARI`):** Computes Excess Green (`2G - R - B`) and Visible Atmospherically Resistant Index to block non-plant uploads (shoes, walls, keyboards) before calling external APIs.
  * **Perceptual Duplicate Screen (`pHash` & `dHash`):** 64-bit 2D DCT perceptual hashing flags re-uploaded or WhatsApp-compressed duplicate photos within an 8-bit Hamming distance.
  * **EXIF GPS & Geofencing:** Parses camera DMS GPS headers and computes spherical Haversine distance against the plantation drive's radius.
* **Stage 2 — Parallel Dual-Engine Species Identification:**
  * Queries **Pl@ntNet v2** (botanical classifier) and **Gemini 3.8 Flash** (vision classifier) concurrently via `ThreadPoolExecutor`.
  * Cross-checks genus consensus, catches fake green objects (e.g., green bottles/cloth), and handles young nursery saplings in grow bags.
* **Stage 3 — Management-by-Exception Workflow:**
  * Clean, sharp, unique, in-geofence saplings receive **`auto_verified`** status immediately—eliminating repetitive manual approval for NGO/NSS coordinators.
  * Only statistical anomalies (duplicate hashes, out-of-zone pins, or low-confidence species matches) are routed to **`needs_review`**.

### 2. Offline-First Field Capture & Mobile Android APK
* Built with **React + TypeScript** and packaged into a native Android APK (`com.rnsit.greenwatch`) via **Capacitor**.
* Photos, GPS coordinates, and timestamps are persisted locally in **IndexedDB** (`offlineSync.ts`) when field connectivity drops and synchronized automatically once online.
* Native Google Sign-In uses `@capacitor/browser` + Android `intent-filter` deep links (`com.rnsit.greenwatch://login-callback`).

### 3. Multi-Scale Aerial & Satellite Analytics
* **UAV Drone Canopy Audit (`drone_engine.py`):** Computes RGB canopy coverage percentage, contour tree-crown counts, vegetation heatmaps, and before/after orthomosaic alignment using **ORB feature matching + RANSAC homography**.
* **City-Wide Satellite Layer (`gee_engine.py`):** Serves cached **Sentinel-2 NDVI (`> 0.4`)** greenery tiles via Google Earth Engine.

---

## Repository Structure

~~~text
GreenWatch/
├── app/                          # Frontend (React + TypeScript + Capacitor)
│   ├── android/                  # Native Android Gradle & Manifest project
│   └── src/
│       ├── lib/
│       │   ├── supabaseClient.ts # Supabase Auth & PostGIS client
│       │   └── offlineSync.ts    # IndexedDB queue & CV verification bridge
│       └── pages/
│           ├── Auth.tsx          # Email/Password + Google OAuth login
│           ├── ProfileSetup.tsx  # One-time Role & USN/Org onboarding
│           ├── Capture.tsx       # Sapling evidence capture & telemetry
│           ├── Survival.tsx      # Longitudinal sapling follow-ups
│           ├── DroneAudit.tsx    # Aerial canopy & before/after audit
│           └── PublicHome.tsx    # Public citizen portal
├── image-service/                # Backend Microservice (Python FastAPI on Render)
│   ├── main.py                   # FastAPI entrypoint, CORS & /health check
│   ├── cv_engine.py              # Blur, ExG foliage gate, pHash, EXIF & Haversine
│   ├── species_engine.py         # Parallel Pl@ntNet v2 + Gemini 3.8 Flash engine
│   ├── drone_engine.py           # UAV ExG/VARI canopy & ORB+RANSAC comparison
│   ├── gee_engine.py             # Sentinel-2 NDVI tile service
│   └── requirements.txt          # Python dependencies
└── supabase/                     # PostgreSQL + PostGIS schema, triggers & RLS policies
~~~

---

## Environment Configuration

### Frontend (`app/.env`)
~~~env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_anon_key
VITE_CV_API_URL=https://your-render-service.onrender.com
~~~

### Backend (`image-service/.env` & Render Environment Variables)
~~~env
PLANTNET_API_KEY=your_plantnet_api_key
GEMINI_API_KEY=your_gemini_api_key
~~~

---

## Local Development & Android APK Build

### 1. Run FastAPI CV Service Locally
~~~powershell
cd image-service
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
~~~

### 2. Run Web Frontend Locally
~~~powershell
cd app
npm install
npm run dev
~~~

### 3. Build & Install Android Debug APK via ADB
~~~powershell
cd app
npm run build
npx cap sync android
cd android
.\gradlew.bat assembleDebug
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r "app\build\outputs\apk\debug\app-debug.apk"
~~~
