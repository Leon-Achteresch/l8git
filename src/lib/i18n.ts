import i18n from "i18next";
import { useSyncExternalStore } from "react";
import { initReactI18next } from "react-i18next";

import {
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  isAppLocale,
  type AppLocale,
} from "@/lib/locales";
import { kvGet } from "@/lib/platform/kv";

type TranslationBundle = Record<string, unknown>;

const loaders: Record<AppLocale, () => Promise<{ default: TranslationBundle }>> = {
  de: () => import("@/locales/de.json"),
  en: () => import("@/locales/en.json"),
  es: () => import("@/locales/es.json"),
  fr: () => import("@/locales/fr.json"),
  pt: () => import("@/locales/pt.json"),
  zh: () => import("@/locales/zh.json"),
  ja: () => import("@/locales/ja.json"),
};

const loaded = new Set<AppLocale>();

function readInitialLng(): AppLocale {
  try {
    const raw = kvGet("l8git-locale");
    if (!raw) return DEFAULT_LOCALE;
    const parsed = JSON.parse(raw) as { state?: { locale?: unknown } };
    const locale = parsed.state?.locale;
    return isAppLocale(locale) ? locale : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

function applyDocumentLang(locale: AppLocale) {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

export async function loadLocaleResources(locale: AppLocale): Promise<void> {
  if (loaded.has(locale)) return;
  const mod = await loaders[locale]();
  i18n.addResourceBundle(locale, "translation", mod.default, true, true);
  loaded.add(locale);
}

export async function changeAppLanguage(locale: AppLocale): Promise<void> {
  await loadLocaleResources(locale);
  await i18n.changeLanguage(locale);
  applyDocumentLang(locale);
}

const initialLng = readInitialLng();
applyDocumentLang(initialLng);

const initialBundle = (await loaders[initialLng]()).default;
loaded.add(initialLng);

await i18n.use(initReactI18next).init({
  resources: { [initialLng]: { translation: initialBundle } },
  lng: initialLng,
  fallbackLng: FALLBACK_LOCALE,
  interpolation: { escapeValue: false },
});

const subscribeLanguage = (onChange: () => void) => {
  i18n.on("languageChanged", onChange);
  return () => i18n.off("languageChanged", onChange);
};
const getLanguage = () => i18n.language;

/**
 * Re-renders on language changes. For list rows that format text themselves: react-i18next's
 * useTranslation copies the i18n instance on every mount, which adds up in virtualized lists.
 */
export function useLanguage(): string {
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
}

const fixedTCache = new Map<string, typeof i18n.t>();

/** `t` for list rows, re-rendering on language changes without useTranslation's per-mount cost.
 * Returns a per-language function identity so memoized / compiled rows invalidate when the locale switches. */
export function useRowT() {
  const lng = useLanguage();
  let fixed = fixedTCache.get(lng);
  if (!fixed) {
    fixed = i18n.getFixedT(lng);
    fixedTCache.set(lng, fixed);
  }
  return fixed;
}

export default i18n;
