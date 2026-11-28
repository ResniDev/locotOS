import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { formatters, locales, type Language } from "../../../shared/display.js";
import { en, productGlosses, supplyGlosses } from "./en.js";
import { es } from "./es.js";

const dictionaries = { es, en };
export type { Language } from "../../../shared/display.js";
const storageKey = "locotos-language";

function readLanguage(): Language {
  try {
    return localStorage.getItem(storageKey) === "en" ? "en" : "es";
  } catch {
    return "es";
  }
}

const LanguageContext = createContext<{ language: Language; setLanguage: (language: Language) => void }>({
  language: "es",
  setLanguage: () => {},
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(readLanguage);
  useEffect(() => {
    document.documentElement.lang = language;
    try {
      localStorage.setItem(storageKey, language);
    } catch {
      // The current screen can still use the selected language when storage is blocked.
    }
  }, [language]);

  return <LanguageContext.Provider value={{ language, setLanguage }}>{children}</LanguageContext.Provider>;
}

export function useI18n() {
  const { language, setLanguage } = useContext(LanguageContext);
  const messages = dictionaries[language];
  const formats = formatters[language];
  const withGloss = (name: string, gloss: string | undefined) => language === "en" && gloss ? `${name} · ${gloss}` : name;
  return {
    language,
    locale: locales[language],
    setLanguage,
    messages,
    money(value: number | null, precision?: "exact") {
      if (value === null) return messages.common.noQuote;
      return formats.money(value,precision);
    },
    quantity: formats.quantity,
    percent: formats.percent,
    usd: formats.usd,
    productName: (id: string, name: string) => withGloss(name, productGlosses[id]),
    supplyName: (id: string, name: string) => withGloss(name, supplyGlosses[id]),
  };
}
