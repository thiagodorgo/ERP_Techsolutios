export interface BillingMoneyRow {
  amount: string;
  currency: string;
  processId: string;
}

export interface CanonicalMoneyTotal {
  total: string;
  currency: string | null;
  processCount: number;
  average: string;
}

export function parseCents(value: string): bigint {
  if (!/^-?(?:0|[1-9]\d*)\.\d{2}$/.test(value)) throw new Error("INVALID_MONEY");
  const negative = value.startsWith("-");
  const digits = negative ? value.slice(1) : value;
  const [whole, fraction] = digits.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction);
  return negative ? -cents : cents;
}

export function formatCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const magnitude = cents < 0n ? -cents : cents;
  return `${sign}${magnitude / 100n}.${(magnitude % 100n).toString().padStart(2, "0")}`;
}

export function sumCanonicalMoney(rows: readonly BillingMoneyRow[]): CanonicalMoneyTotal {
  let currency: string | null = null;
  let cents = 0n;
  const processes = new Set<string>();
  for (const row of rows) {
    if (!row.currency || !row.processId) throw new Error("INVALID_MONEY");
    if (currency !== null && currency !== row.currency) throw new Error("MIXED_CURRENCY");
    currency = row.currency;
    cents += parseCents(row.amount);
    processes.add(row.processId);
  }
  const count = BigInt(processes.size);
  const absolute = cents < 0n ? -cents : cents;
  const rounded = count === 0n ? 0n : (absolute + count / 2n) / count;
  return {
    total: formatCents(cents),
    currency,
    processCount: processes.size,
    average: formatCents(cents < 0n ? -rounded : rounded),
  };
}
