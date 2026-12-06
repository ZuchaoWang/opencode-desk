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
