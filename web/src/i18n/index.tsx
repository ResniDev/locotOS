import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { en, productGlosses, supplyGlosses } from "./en.js";
import { es } from "./es.js";

const dictionaries = { es, en };
export type Language = keyof typeof dictionaries;
const locales = { es: "es-BO", en: "en" } as const;
const storageKey = "locotos-language";

function readLanguage(): Language {
  try {
    return localStorage.getItem(storageKey) === "en" ? "en" : "es";
  } catch {
    return "es";
  }
}

function numberFormats(locale: string) {
  return {
    money: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    exactMoney: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 6 }),
    quantity: new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }),
  };
}

const formatters = { es: numberFormats(locales.es), en: numberFormats(locales.en) };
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
      const formatter = precision === "exact" ? formats.exactMoney : formats.money;
      const amount = formatter.format(value / 1_000_000);
      return language === "es" ? `${amount} Bs` : `Bs ${amount}`;
    },
    quantity: formats.quantity.format,
    productName: (id: string, name: string) => withGloss(name, productGlosses[id]),
    supplyName: (id: string, name: string) => withGloss(name, supplyGlosses[id]),
  };
}
