import { en, type MessageKey } from "./en";
import { zh } from "./zh";

export type { MessageKey } from "./en";
export type Language = "en" | "zh";

export const languages: readonly Language[] = ["en", "zh"];

const messages: Record<Language, Record<MessageKey, string>> = { en, zh };

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "zh";
}

// Returns the label for `key` in `language`, replacing `{name}` placeholders.
// Labels are interface text only; user content never goes through here.
export function translate(
  language: Language,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const template = messages[language][key];
  if (params === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params[name];
    return value === undefined ? placeholder : String(value);
  });
}
