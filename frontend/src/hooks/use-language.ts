import { useCallback } from "react";
import { type Language, type MessageKey, translate } from "../i18n";
import { useAppSelector } from "../store";
import { selectLanguage } from "../store/ui-slice";

export function useLanguage(): Language {
  return useAppSelector(selectLanguage);
}

// The label function for the current language. Components re-render when the
// language changes because the language itself is selected from the store.
export function useTranslation(): {
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  language: Language;
} {
  const language = useLanguage();
  const t = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => translate(language, key, params),
    [language],
  );
  return { t, language };
}
