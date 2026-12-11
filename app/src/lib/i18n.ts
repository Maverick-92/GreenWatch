export type LangCode = 'en' | 'kn' | 'hi';

export const LANG_LABELS: Record<LangCode, string> = {
  en: 'EN',
  kn: 'ಕನ್ನಡ',
  hi: 'हिन्दी',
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
    'cta.certificate': 'Download Impact Certificate (PDF)',
    'cta.export_trees': 'Export Plantations CSV',
    'cta.export_survival': 'Export Survival CSV',
    'section.reminders': 'Follow-Up Reminders Due',
    'section.leaderboard': 'Top Volunteers & Areas',
    'section.species': 'Survival Rate by Species',
    'section.trust': 'Volunteer Trust Scores',
    'section.ndvi_check': 'Satellite vs. Reported Survival Cross-Check',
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
    'cta.certificate': 'ಪ್ರಭಾವ ಪ್ರಮಾಣಪತ್ರ (PDF) ಡೌನ್‌ಲೋಡ್',
    'cta.export_trees': 'ಸಸಿಗಳ CSV ರಫ್ತು',
    'cta.export_survival': 'ಉಳಿವು ಡೇಟಾ CSV ರಫ್ತು',
    'section.reminders': 'ಬಾಕಿ ಇರುವ ಪರಿಶೀಲನಾ ಜ್ಞಾಪನೆಗಳು',
    'section.leaderboard': 'ಅಗ್ರ ಸ್ವಯಂಸೇವಕರು ಮತ್ತು ಪ್ರದೇಶಗಳು',
    'section.species': 'ಪ್ರಭೇದವಾರು ಉಳಿವು ದರ',
    'section.trust': 'ಸ್ವಯಂಸೇವಕರ ವಿಶ್ವಾಸಾರ್ಹತೆ ಅಂಕ',
    'section.ndvi_check': 'ಉಪಗ್ರಹ NDVI vs ವರದಿಯಾದ ಉಳಿವು ಪರಿಶೀಲನೆ',
  },
  hi: {
    'tab.home': 'सारांश',
    'tab.capture': 'पौधा दर्ज करें',
    'tab.survival': 'जीवित स्थिति',
    'tab.drone': 'ड्रोन ऑडिट',
    'tab.map': 'मानचित्र',
    'tab.cutting': 'कटाई रिपोर्ट',
    'tab.admin': 'एडमिन',
    'title.home': 'ग्रीनवॉच में आपका स्वागत है',
    'title.capture': 'नया पौधा दर्ज करें',
    'title.survival': 'पौधे की जीवित स्थिति जाँच',
    'title.drone': 'ड्रोन हवाई हरियाली ऑडिट',
    'title.map': 'इंटरैक्टिव हरियाली मानचित्र',
    'title.cutting': 'गोपनीय वृक्ष कटाई अलर्ट',
    'title.admin': 'एडमिन सत्यापन एवं निर्यात',
    'cta.verify_log': 'सत्यापित करें और दर्ज करें',
    'cta.certificate': 'प्रभाव प्रमाणपत्र (PDF) डाउनलोड करें',
    'cta.export_trees': 'पौधारोपण CSV निर्यात करें',
    'cta.export_survival': 'जीवित स्थिति CSV निर्यात करें',
    'section.reminders': 'लंबित फॉलो-अप अनुस्मारक',
    'section.leaderboard': 'शीर्ष स्वयंसेवक और क्षेत्र',
    'section.species': 'प्रजाति के अनुसार जीवित रहने की दर',
    'section.trust': 'स्वयंसेवक विश्वास स्कोर',
    'section.ndvi_check': 'सैटेलाइट NDVI बनाम रिपोर्ट स्थिति क्रॉस-चेक',
  },
};

const STORAGE_KEY = 'greenwatch_lang_v1';

export function getSavedLang(): LangCode {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === 'kn' || val === 'hi' || val === 'en') return val;
  } catch {
    // ignore storage errors
  }
  return 'en';
}

export function saveLang(lang: LangCode): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
    window.dispatchEvent(new CustomEvent('gw-lang-change', { detail: lang }));
  } catch {
    // ignore storage errors
  }
}

export function t(lang: LangCode, key: string, fallback?: string): string {
  return UI_STRINGS[lang]?.[key] || UI_STRINGS.en[key] || fallback || key;
}

export function subscribeLang(cb: (lang: LangCode) => void): () => void {
  const handler = (e: Event) => {
    const next = (e as CustomEvent<LangCode>).detail || getSavedLang();
    cb(next);
  };
  window.addEventListener('gw-lang-change', handler);
  return () => window.removeEventListener('gw-lang-change', handler);
}