import i18n from "@/lib/i18n";

const MAX_CACHE_ENTRIES = 1024;
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const parsedDateCache = new Map<string, number>();
const absoluteDateCache = new Map<string, string>();
const olderRelativeCache = new Map<string, string>();
const initialsCache = new Map<string, string>();

const dateStyles = {
  absolute: { dateStyle: "short", timeStyle: "medium" },
  withinYear: { day: "numeric", month: "short" },
  withYear: { day: "numeric", month: "short", year: "numeric" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

function cacheSet<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function parseIsoMs(iso: string): number {
  const cached = parsedDateCache.get(iso);
  if (cached !== undefined) return cached;
  const ms = Date.parse(iso);
  cacheSet(parsedDateCache, iso, ms);
  return ms;
}

function getDateFormatter(style: keyof typeof dateStyles): Intl.DateTimeFormat {
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const key = `${locale}|${style}`;
  let fmt = dateFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, dateStyles[style]);
    dateFormatters.set(key, fmt);
  }
  return fmt;
}

export function initials(name: string): string {
  const cached = initialsCache.get(name);
  if (cached !== undefined) return cached;
  let result = "";
  let inWord = false;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    const space = c <= 32 || c === 160 || (c >= 128 && /\s/.test(name[i]));
    if (space) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      result += name[i].toUpperCase();
      if (result.length === 2) break;
    }
  }
  cacheSet(initialsCache, name, result);
  return result;
}

export function formatDate(iso: string): string {
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const cacheKey = `${locale}\0${iso}`;
  const cached = absoluteDateCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const ms = parseIsoMs(iso);
  if (Number.isNaN(ms)) return iso;
  const formatted = getDateFormatter("absolute").format(ms);
  cacheSet(absoluteDateCache, cacheKey, formatted);
  return formatted;
}

export function formatRelative(iso: string, now?: Date): string {
  const ms = parseIsoMs(iso);
  if (Number.isNaN(ms)) return iso;
  const nowMs = now ? now.getTime() : Date.now();
  const diffMs = nowMs - ms;
  const diffSec = Math.round(diffMs / 1000);
  if (diffSec < 45) return i18n.t("time.justNow");
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return i18n.t("time.minutesAgo", { count: diffMin });
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return i18n.t("time.hoursAgo", { count: diffHour });
  const diffDay = Math.round(diffHour / 24);
  if (diffDay < 7) return i18n.t("time.daysAgo", { count: diffDay });
  const nowYear = now ? now.getFullYear() : new Date(nowMs).getFullYear();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const cacheKey = `${locale}\0${nowYear}\0${iso}`;
  const cached = olderRelativeCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const sameYear = new Date(ms).getFullYear() === nowYear;
  const formatted = getDateFormatter(sameYear ? "withinYear" : "withYear").format(ms);
  cacheSet(olderRelativeCache, cacheKey, formatted);
  return formatted;
}
