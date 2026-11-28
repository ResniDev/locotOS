import { microPerBs } from "./money.js";

export const locales = { es: "es-BO", en: "en" } as const;
export type Language = keyof typeof locales;

function numberFormats(language: Language) {
  const locale = locales[language];
  const money = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const exactMoney = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  return {
    money(value: number, precision?: "exact") {
      const amount = (precision === "exact" ? exactMoney : money).format(value / microPerBs);
      return language === "es" ? `${amount} Bs` : `Bs ${amount}`;
    },
    quantity: new Intl.NumberFormat(locale, { maximumFractionDigits: 6, useGrouping: "always" }).format,
    percent: new Intl.NumberFormat(locale, { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }).format,
    usd: new Intl.NumberFormat(locale, { style: "currency", currency: "USD", currencyDisplay: "code", minimumFractionDigits: 4, maximumFractionDigits: 4 }).format,
  };
}

export const formatters = { es: numberFormats("es"), en: numberFormats("en") };
