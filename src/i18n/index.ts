// Internationalization runtime modeled on jimmyorr/chill-flight.
// English is written directly in the code and serves as the lookup key:
// t('Settings') returns the active language's translation or falls back to English.
// Only the active language's chunk is loaded on demand.

export type LangCode =
  | 'en'
  | 'zh-CN'
  | 'zh-TW'
  | 'ja'
  | 'ko'
  | 'es'
  | 'pt-BR'
  | 'de'
  | 'fr'
  | 'it'
  | 'pl'
  | 'tr'
  | 'uk'
  | 'id';

export type LangChoice = 'auto' | LangCode;
export type TranslationTable = Record<string, string>;

const STORAGE_KEY = 'kid.lang.v1';

const TABLES: Record<Exclude<LangCode, 'en'>, () => Promise<{ default: TranslationTable }>> = {
  'zh-CN': () => import('./locales/zh-CN'),
  'zh-TW': () => import('./locales/zh-TW'),
  ja: () => import('./locales/ja'),
  ko: () => import('./locales/ko'),
  es: () => import('./locales/es'),
  'pt-BR': () => import('./locales/pt-BR'),
  de: () => import('./locales/de'),
  fr: () => import('./locales/fr'),
  it: () => import('./locales/it'),
  pl: () => import('./locales/pl'),
  tr: () => import('./locales/tr'),
  uk: () => import('./locales/uk'),
  id: () => import('./locales/id'),
};

export const LANGUAGES: LangCode[] = ['en', ...(Object.keys(TABLES) as Exclude<LangCode, 'en'>[])];

/** Language picker options using native endonyms (matching Chill Flight's 14 languages). */
export const LANGUAGE_OPTIONS: { id: LangChoice; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'en', label: 'English' },
  { id: 'zh-CN', label: '简体中文' },
  { id: 'zh-TW', label: '繁體中文' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
  { id: 'es', label: 'Español' },
  { id: 'pt-BR', label: 'Português (Brasil)' },
  { id: 'de', label: 'Deutsch' },
  { id: 'fr', label: 'Français' },
  { id: 'it', label: 'Italiano' },
  { id: 'pl', label: 'Polski' },
  { id: 'tr', label: 'Türkçe' },
  { id: 'uk', label: 'Українська' },
  { id: 'id', label: 'Bahasa Indonesia' },
];

/** Maps any browser or URL language tag to one of our supported LangCodes, or null. */
export function resolveLanguage(code: string | null | undefined): LangCode | null {
  if (!code) return null;
  const c = String(code).trim().toLowerCase().replace(/_/g, '-');
  if (!c) return null;
  const base = c.split('-')[0];
  if (base === 'zh') {
    return /-(tw|hk|mo|hant)\b/.test(c) ? 'zh-TW' : 'zh-CN';
  }
  if (base === 'pt') return 'pt-BR';
  if (base === 'ua') return 'uk';
  if (base === 'in') return 'id';
  if (['en', 'ja', 'ko', 'es', 'de', 'fr', 'it', 'pl', 'tr', 'uk', 'id'].includes(base)) {
    return base as LangCode;
  }
  return null;
}

export function browserLanguage(langs?: readonly string[]): LangCode {
  const list =
    langs ??
    (typeof navigator !== 'undefined'
      ? navigator.languages?.length
        ? navigator.languages
        : [navigator.language]
      : []);
  for (const code of list) {
    const resolved = resolveLanguage(code);
    if (resolved) return resolved;
  }
  return 'en';
}

export function savedLanguageChoice(): LangChoice {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw || raw === 'auto') return 'auto';
    return resolveLanguage(raw) ?? 'auto';
  } catch {
    return 'auto';
  }
}

let activeLang: LangCode = 'en';
let activeChoice: LangChoice = 'auto';
let activeTable: TranslationTable | null = null;

export function getLang(): LangCode {
  return activeLang;
}

export function getLangChoice(): LangChoice {
  return activeChoice;
}

export function isNoSpaceLang(lang: LangCode = activeLang): boolean {
  return lang === 'zh-CN' || lang === 'zh-TW' || lang === 'ja';
}

function applyDocLang(lang: LangCode) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang;
  }
}

async function loadLocale(lang: LangCode): Promise<TranslationTable | null> {
  if (lang === 'en') return null;
  try {
    const mod = await TABLES[lang]();
    return mod.default;
  } catch {
    return null;
  }
}

/** Loads the active language table (URL ?lang= > saved Settings choice > browser preference). */
export async function initI18n(): Promise<LangCode> {
  const param =
    typeof location !== 'undefined' ? new URLSearchParams(location.search).get('lang') : null;
  activeChoice = savedLanguageChoice();
  const target = resolveLanguage(param) ?? (activeChoice === 'auto' ? browserLanguage() : activeChoice);
  activeLang = target;
  activeTable = await loadLocale(target);
  applyDocLang(activeLang);
  return activeLang;
}

/** Switches language live from Settings, persists choice, and clears any overriding ?lang= query param. */
export async function setLanguageChoice(choice: LangChoice): Promise<LangCode> {
  activeChoice = choice;
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    /* storage disabled */
  }
  if (typeof location !== 'undefined' && typeof history !== 'undefined') {
    try {
      const url = new URL(location.href);
      if (url.searchParams.has('lang')) {
        url.searchParams.delete('lang');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch {
      /* history unavailable */
    }
  }
  const target = choice === 'auto' ? browserLanguage() : choice;
  activeLang = target;
  activeTable = await loadLocale(target);
  applyDocLang(activeLang);
  return activeLang;
}

/** Directly sets an already-loaded language table (used in tests). */
export function setTestLocale(lang: LangCode, table: TranslationTable | null) {
  activeLang = lang;
  activeChoice = lang;
  activeTable = table;
}

/** A placeholder preceded by a standalone "de " (French elision candidate), or a bare placeholder. */
const PLACEHOLDER = /((?<!\p{L})[Dd]e )?\{(\w+)\}/gu;
const FR_VOWEL_START = /^[aeiouyàâäæéèêëîïôöœùûü]/iu;

function fill(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  const elide = activeLang === 'fr';
  return text.replace(PLACEHOLDER, (m, de: string | undefined, k: string) => {
    if (!(k in vars)) return m;
    const v = String(vars[k]);
    // French elides "de" before a vowel: "Roi de {map}" with Irlande reads "Roi d’Irlande".
    if (de && elide && FR_VOWEL_START.test(v)) return `${de[0]}’${v}`;
    return (de ?? '') + v;
  });
}

/** Translates an English key into the active language, filling `{name}` placeholders. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const raw = activeTable && key in activeTable ? activeTable[key] : key;
  return fill(raw, vars);
}

/** Locale-aware list joining: "A, B and C" (or "A、B和C" in Chinese). */
export function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  const sep = t(', ');
  return t('{list} and {last}', {
    list: items.slice(0, -1).join(sep),
    last: items[items.length - 1],
  });
}
