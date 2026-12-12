import { useEffect, useState } from 'react';

export type LangCode = 'en' | 'kn';

export const LANG_LABELS: Record<LangCode, string> = {
  en: 'EN',
  kn: 'ಕನ್ನಡ',
};

export const UI_STRINGS: Record<LangCode, Record<string, string>> = {
  en: {
    'tab.home': 'Overview',
    'tab.capture': 'Log Sapling',
    'tab.survival': 'Survival',
    'tab.drone': 'Drone Audit',
    'tab.map': 'Map',
    'tab.cutting': 'Report Cutting',
    'tab.admin': 'Admin',
    'title.home': 'Welcome to GreenWatch',
    'title.capture': 'Log New Sapling',
    'title.survival': 'Survival Follow-Ups',
    'title.drone': 'UAV Aerial Canopy Audit',
    'title.map': 'Interactive Greenery Map',
    'title.cutting': 'Identity-Protected Cutting Alert',
    'title.admin': 'Admin Verification & Exports',
    'cta.verify_log': 'Verify & Log Sapling',
    'cta.queue_offline': 'Queue Offline for Sync',
    'cta.certificate': 'Download Impact Certificate (PDF)',
    'cta.export_trees': 'Export Plantations CSV',
    'cta.export_survival': 'Export Survival CSV',
    'section.reminders': 'Follow-Up Reminders Due',
    'section.leaderboard': 'Top Volunteers & Areas',
    'section.species': 'Survival Rate by Species',
    'section.trust': 'Volunteer Trust Scores',
    'section.ndvi_check': 'Satellite vs. Reported Survival Cross-Check',
    'label.verified_saplings': 'Verified Saplings',
    'label.survival': 'Survival',
    'label.trust_score': 'Trust Score',
    'label.unrated': 'Unrated (log your first sapling)',
    'label.volunteers': 'VOLUNTEERS',
    'label.areas': 'AREAS / DRIVES',
    'label.online': 'Online',
    'label.offline': 'Offline',
    'label.outbox': 'Offline Outbox',
    'map.legend': 'Map Legend',
    'map.sentinel_toggle': 'Sentinel-2 Greenery Overlay',
    'map.sentinel_active': 'Sentinel-2 NDVI greenery layer active (10 m resolution).',
    'map.sentinel_unavailable': 'Sentinel-2 greenery overlay is currently unavailable. Showing base map.',
    'map.sentinel_tile_error': 'Some Sentinel-2 tiles failed to load. Try toggling the overlay again.',
    'map.loading_tiles': 'Loading Sentinel-2 NDVI tiles...',
    'map.verified': 'Verified Saplings',
    'map.pending': 'Pending / Offline',
    'map.cutting': 'Cutting Alerts',
    'cutting.heading': 'Report Illegal Tree Cutting (Anonymous)',
    'cutting.sub': 'No login required. Reporter identity is never stored or exposed publicly.',
    'cutting.photo': 'Evidence Photo',
    'cutting.remove_photo': 'Remove Photo',
    'cutting.desc': 'Location / Incident Description',
    'cutting.desc_placeholder': 'Landmark, road name, number of trees affected...',
    'cutting.gps': 'Use Current GPS',
    'cutting.gps_fetching': 'Fetching GPS coordinates...',
    'cutting.gps_accuracy': 'Accuracy',
    'cutting.gps_required': 'Please capture GPS location first.',
    'cutting.submit': 'Submit Anonymous Alert',
    'cutting.submitting': 'Submitting...',
    'cutting.success': 'Alert submitted anonymously. Thank you for protecting urban trees.',
    'admin.review_queue': 'Sapling Verification & Duplicate Review',
    'admin.filter_all': 'All',
    'admin.filter_pending': 'Pending Review',
    'admin.filter_flagged': 'Flagged Duplicates & Geofence',
    'admin.empty_filter': 'No saplings match this filter.',
    'admin.approve': 'Approve',
    'admin.revoke': 'Revoke',
    'admin.exports': 'Exports & Reports',
  },
  kn: {
    'tab.home': 'ಅವಲೋಕನ',
    'tab.capture': 'ಸಸಿ ದಾಖಲಿಸಿ',
    'tab.survival': 'ಉಳಿವು ಪರಿಶೀಲನೆ',
    'tab.drone': 'ಡ್ರೋನ್ ಆಡಿಟ್',
    'tab.map': 'ನಕ್ಷೆ',
    'tab.cutting': 'ಮರ ಕಡಿಯುವ ದೂರು',
    'tab.admin': 'ಆಡ್ಮಿನ್',
    'title.home': 'ಗ್ರೀನ್‌ವಾಚ್‌ಗೆ ಸ್ವಾಗತ',
    'title.capture': 'ಹೊಸ ಸಸಿ ದಾಖಲಿಸಿ',
    'title.survival': 'ಸಸಿ ಉಳಿವು ಪರಿಶೀಲನೆ',
    'title.drone': 'ಡ್ರೋನ್ ಹಸಿರು ಹೊದಿಕೆ ಆಡಿಟ್',
    'title.map': 'ಸಂವಾದಾತ್ಮಕ ಹಸಿರು ನಕ್ಷೆ',
    'title.cutting': 'ಗೌಪ್ಯ ಮರ ಕಡಿಯುವ ಎಚ್ಚರಿಕೆ',
    'title.admin': 'ಆಡ್ಮಿನ್ ಪರಿಶೀಲನೆ ಮತ್ತು ರಫ್ತು',
    'cta.verify_log': 'ಪರಿಶೀಲಿಸಿ ಮತ್ತು ದಾಖಲಿಸಿ',
    'cta.queue_offline': 'ಸಿಂಕ್‌ಗಾಗಿ ಆಫ್‌ಲೈನ್ ಉಳಿಸಿ',
    'cta.certificate': 'ಪ್ರಭಾವ ಪ್ರಮಾಣಪತ್ರ (PDF) ಡೌನ್‌ಲೋಡ್',
    'cta.export_trees': 'ಸಸಿಗಳ CSV ರಫ್ತು',
    'cta.export_survival': 'ಉಳಿವು ಡೇಟಾ CSV ರಫ್ತು',
    'section.reminders': 'ಬಾಕಿ ಇರುವ ಪರಿಶೀಲನಾ ಜ್ಞಾಪನೆಗಳು',
    'section.leaderboard': 'ಅಗ್ರ ಸ್ವಯಂಸೇವಕರು ಮತ್ತು ಪ್ರದೇಶಗಳು',
    'section.species': 'ಪ್ರಭೇದವಾರು ಉಳಿವು ದರ',
    'section.trust': 'ಸ್ವಯಂಸೇವಕರ ವಿಶ್ವಾಸಾರ್ಹತೆ ಅಂಕ',
    'section.ndvi_check': 'ಉಪಗ್ರಹ NDVI vs ವರದಿಯಾದ ಉಳಿವು ಪರಿಶೀಲನೆ',
    'label.verified_saplings': 'ಪರಿಶೀಲಿಸಿದ ಸಸಿಗಳು',
    'label.survival': 'ಉಳಿವು',
    'label.trust_score': 'ವಿಶ್ವಾಸಾರ್ಹತೆ ಅಂಕ',
    'label.unrated': 'ಇನ್ನೂ ಅಂಕವಿಲ್ಲ (ಮೊದಲ ಸಸಿ ದಾಖಲಿಸಿ)',
    'label.volunteers': 'ಸ್ವಯಂಸೇವಕರು',
    'label.areas': 'ಪ್ರದೇಶಗಳು / ಅಭಿಯಾನಗಳು',
    'label.online': 'ಆನ್‌ಲೈನ್',
    'label.offline': 'ಆಫ್‌ಲೈನ್',
    'label.outbox': 'ಆಫ್‌ಲೈನ್ ಔಟ್‌ಬಾಕ್ಸ್',
    'map.legend': 'ನಕ್ಷೆ ಸೂಚಿ',
    'map.sentinel_toggle': 'ಸೆಂಟಿನೆಲ್-2 ಹಸಿರು ಹೊದಿಕೆ ಪದರ',
    'map.sentinel_active': 'ಸೆಂಟಿನೆಲ್-2 NDVI ಹಸಿರು ಪದರ ಸಕ್ರಿಯವಾಗಿದೆ (10 ಮೀ ಸ್ಪಷ್ಟತೆ).',
    'map.sentinel_unavailable': 'ಸೆಂಟಿನೆಲ್-2 ಹಸಿರು ಪದರ ಪ್ರಸ್ತುತ ಲಭ್ಯವಿಲ್ಲ. ಮೂಲ ನಕ್ಷೆ ತೋರಿಸಲಾಗುತ್ತಿದೆ.',
    'map.sentinel_tile_error': 'ಕೆಲವು ಸೆಂಟಿನೆಲ್-2 ಟೈಲ್‌ಗಳು ಲೋಡ್ ಆಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
    'map.loading_tiles': 'ಉಪಗ್ರಹ NDVI ನಕ್ಷೆ ಲೋಡ್ ಆಗುತ್ತಿದೆ...',
    'map.verified': 'ಪರಿಶೀಲಿಸಿದ ಸಸಿಗಳು',
    'map.pending': 'ಬಾಕಿ / ಆಫ್‌ಲೈನ್',
    'map.cutting': 'ಮರ ಕಡಿಯುವ ದೂರುಗಳು',
    'cutting.heading': 'ಅಕ್ರಮ ಮರ ಕಡಿಯುವಿಕೆ ವರದಿ ಮಾಡಿ (ಗೌಪ್ಯ)',
    'cutting.sub': 'ಲಾಗಿನ್ ಅಗತ್ಯವಿಲ್ಲ. ದೂರುದಾರರ ಗುರುತನ್ನು ಎಂದಿಗೂ ಬಹಿರಂಗಪಡಿಸಲಾಗುವುದಿಲ್ಲ.',
    'cutting.photo': 'ಸಾಕ್ಷ್ಯ ಫೋಟೋ',
    'cutting.remove_photo': 'ಫೋಟೋ ತೆಗೆಯಿರಿ',
    'cutting.desc': 'ಸ್ಥಳ / ಘಟನೆಯ ವಿವರಣೆ',
    'cutting.desc_placeholder': 'ಗುರುತು, ರಸ್ತೆ ಹೆಸರು, ಕಡಿಯಲಾದ ಮರಗಳ ಸಂಖ್ಯೆ...',
    'cutting.gps': 'ಪ್ರಸ್ತುತ GPS ಪಡೆಯಿರಿ',
    'cutting.gps_fetching': 'GPS ಸ್ಥಳ ಪಡೆಯಲಾಗುತ್ತಿದೆ...',
    'cutting.gps_accuracy': 'ನಿಖರತೆ',
    'cutting.gps_required': 'ದಯವಿಟ್ಟು ಮೊದಲು GPS ಸ್ಥಳವನ್ನು ಪಡೆಯಿರಿ.',
    'cutting.submit': 'ಗೌಪ್ಯ ದೂರು ಸಲ್ಲಿಸಿ',
    'cutting.submitting': 'ಸಲ್ಲಿಸಲಾಗುತ್ತಿದೆ...',
    'cutting.success': 'ದೂರು ಗೌಪ್ಯವಾಗಿ ಸಲ್ಲಿಕೆಯಾಗಿದೆ. ನಗರ ಮರಗಳನ್ನು ರಕ್ಷಿಸಿದ್ದಕ್ಕಾಗಿ ಧನ್ಯವಾದಗಳು.',
    'admin.review_queue': 'ಸಸಿ ಪರಿಶೀಲನೆ ಮತ್ತು ನಕಲಿ ತಪಾಸಣೆ',
    'admin.filter_all': 'ಎಲ್ಲಾ',
    'admin.filter_pending': 'ಪರಿಶೀಲನೆಗೆ ಬಾಕಿ',
    'admin.filter_flagged': 'ನಕಲಿ ಮತ್ತು ಜಿಯೋಫೆನ್ಸ್ ಎಚ್ಚರಿಕೆ',
    'admin.empty_filter': 'ಈ ಫಿಲ್ಟರ್‌ಗೆ ಯಾವುದೇ ಸಸಿಗಳಿಲ್ಲ.',
    'admin.approve': 'ಅನುಮೋದಿಸಿ',
    'admin.revoke': 'ರದ್ದುಮಾಡಿ',
    'admin.exports': 'ರಫ್ತು ಮತ್ತು ವರದಿಗಳು',
  },
};

const STORAGE_KEY = 'greenwatch_lang_v1';

export function getSavedLang(): LangCode {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === 'kn' || val === 'en') return val;
  } catch {
    // ignore
  }
  return 'en';
}

export function saveLang(lang: LangCode): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
    window.dispatchEvent(new CustomEvent('gw-lang-change', { detail: lang }));
  } catch {
    // ignore
  }
}

export function subscribeLang(cb: (lang: LangCode) => void): () => void {
  const handler = (e: Event) => {
    const next = (e as CustomEvent<LangCode>).detail || getSavedLang();
    cb(next);
  };
  window.addEventListener('gw-lang-change', handler);
  return () => window.removeEventListener('gw-lang-change', handler);
}

export function useLang(): LangCode {
  const [lang, setLang] = useState<LangCode>(() => getSavedLang());
  useEffect(() => subscribeLang(setLang), []);
  return lang;
}

export function t(lang: LangCode, key: string, fallback?: string): string {
  return UI_STRINGS[lang]?.[key] || UI_STRINGS.en[key] || fallback || key;
}