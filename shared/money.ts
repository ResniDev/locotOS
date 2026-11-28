export const microPerBs = 1_000_000;

export function parseBs(decimal: string): number {
  if (!/^\d{1,8}(\.\d{1,6})?$/.test(decimal)) throw new RangeError("Invalid Bs amount");
  const [whole, fraction = ""] = decimal.split(".");
  return Number(whole) * microPerBs + Number(fraction.padEnd(6, "0"));
}

export function normalizeQuote(decimal: string, divisor: number): number {
  const amount = parseBs(decimal);
  if (amount <= 0 || !Number.isSafeInteger(divisor) || divisor <= 0 || amount % divisor !== 0) {
    throw new RangeError("Quote must be positive and exact in micro-bolivianos per base unit");
  }
  return amount / divisor;
}

// Bolivian market conventions in grams.
export const gramsPerArroba = 11_500;
export const gramsPerLibra = 460;
export const localQuoteGrams = { "Bs/arroba": gramsPerArroba, "Bs/libra": gramsPerLibra } as const;
export type LocalQuoteUnit = keyof typeof localQuoteGrams;

export function isLocalQuoteUnit(unit: string | null): unit is LocalQuoteUnit {
  return unit === "Bs/arroba" || unit === "Bs/libra";
}

export function normalizeLocalQuote(decimal: string, unit: LocalQuoteUnit): number {
  // Store the nearest micro-boliviano per gram, the precision of the quote ledger.
  const cost = Math.round(parseBs(decimal) / localQuoteGrams[unit]);
  if (cost <= 0) throw new RangeError("Quote must be positive in micro-bolivianos per gram");
  return cost;
}

export function formatBs(amount: number): string {
  const cents = Math.trunc(Math.abs(amount) / 10_000) + (Math.abs(amount) % 10_000 >= 5_000 ? 1 : 0);
  return `${amount < 0 && cents ? "-" : ""}${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}
