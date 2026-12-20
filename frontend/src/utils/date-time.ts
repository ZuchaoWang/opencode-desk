import type { Language } from "../i18n";

// A moment of a conversation in the browser's time zone: "3 Dec 2026, 14:25"
// in English and "2026年12月3日 14:25" in Chinese.
const options: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
};

const formatters: Record<Language, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat("en-GB", options),
  zh: new Intl.DateTimeFormat("zh-CN", options),
};

export function formatDateTime(milliseconds: number, language: Language): string {
  return formatters[language].format(milliseconds);
}

// A schedule can contain both instants and local clock readings. Only the
// instants need to be converted to the schedule's zone.
export function scheduleClock(language: Language, timeZone: string) {
  const local = formatters[language];
  const locale = local.resolvedOptions().locale;
  let zoned: Intl.DateTimeFormat;
  try {
    zoned = new Intl.DateTimeFormat(locale, { ...options, timeZone });
  } catch {
    zoned = local;
  }
  const suffix =
    zoned.resolvedOptions().timeZone === local.resolvedOptions().timeZone ? "" : ` (${timeZone})`;
  return {
    suffix,
    format: (milliseconds: number) => zoned.format(milliseconds) + suffix,
    wallTime: (milliseconds: number) =>
      new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(milliseconds) +
      suffix,
  };
}
