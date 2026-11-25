# GreenWatch

Community Tree Plantation and Green Cover Monitoring Portal (1BCP308, Dept. of CSE AI&ML, RNSIT).

## Stack
- **Mobile App (APK):** React + TypeScript + Vite + Capacitor
- **Map:** Leaflet + Free True-Color RGB Satellite Basemap
- **Database & Auth:** Supabase (PostgreSQL + PostGIS)
- **Image Verification:** Python + OpenCV (blur check & 64-bit pHash/dHash)

## Structure
- `app/` — React + Capacitor Android app
- `image-service/` — Python + OpenCV photo verification service
- `supabase/` — SQL schema and PostGIS setup
