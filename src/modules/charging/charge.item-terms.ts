// B-LEG-M03-03b — TERMOS DO ITEM DE ENCARGO: a implementação ÚNICA de R-1 (franquia), R-2 (teto por item) e
// R-3 (quantidade × unitário) do plano v3 do B-LEG-M03-03. PURA (zero I/O, zero import de módulo do domínio):
// o serviço e os DOIS repositórios (memória e Prisma) chamam estas funções; ninguém refaz a conta.
//
// Unidades internas, todas INTEIRAS (nunca ponto flutuante na conta):
//   quantidade → centésimos (10,50 km = 1050) · dinheiro → centavos (R$ 10,50 = 1050).
// Franquia e teto vêm do catálogo (service_catalog.free_allowance / quantity_cap, DECIMAL(20,6)); entram aqui
// arredondados a centésimos (a quantidade do ledger é DECIMAL(12,2)). NULL, 0 ou negativo = sem franquia/sem teto.

export type ItemBillingMode = "DAILY" | "DISTANCE" | "HOURLY" | "UNIT" | "AMOUNT";

// R-1: a franquia só vale nestas três modalidades. Em UNIT e AMOUNT a franquia cadastrada é ignorada.
export const FRANCHISE_BILLING_MODES: ReadonlySet<ItemBillingMode> = new Set<ItemBillingMode>(["DAILY", "DISTANCE", "HOURLY"]);

// ── Conversões exatas ─────────────────────────────────────────────────────────────────────────────────────
// Decimal (string canônica ou número) → centésimos inteiros. Arredonda o 3º decimal em diante (meio para cima).
export function toHundredths(value: string | number): number {
  const raw = typeof value === "number" ? value.toFixed(6) : value.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) {
    throw new RangeError(`not a decimal: ${String(value)}`);
  }
  const sign = match[1] === "-" ? -1 : 1;
  const integer = Number(match[2]);
  const fraction = (match[3] ?? "").padEnd(3, "0");
  const firstTwo = Number(fraction.slice(0, 2));
  const roundUp = Number(fraction[2]) >= 5 ? 1 : 0;
  return sign * (integer * 100 + firstTwo + roundUp);
}

// Termo do catálogo (franquia ou teto) → centésimos; NULL/ausente/não finito/≤0 → 0 (= não configurado).
export function termHundredths(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return toHundredths(value);
}

// Centésimos (ou centavos) inteiros → string canônica "0.00".
export function formatHundredths(units: number): string {
  if (!Number.isInteger(units)) {
    throw new RangeError(`not an integer amount: ${units}`);
  }
  const sign = units < 0 ? "-" : "";
  const absolute = Math.abs(units);
  const integer = Math.trunc(absolute / 100);
  const fraction = absolute % 100;
  return `${sign}${integer}.${String(fraction).padStart(2, "0")}`;
}

// ── R-1 — Franquia ────────────────────────────────────────────────────────────────────────────────────────
// cobrada_1 = max(0, informada − franquia). A franquia NUNCA recusa: o resultado zero vira linha lançada.
export function applyFranchise(
  informedHundredths: number,
  franchiseHundredths: number,
  billingMode: ItemBillingMode,
): { readonly afterFranchise: number; readonly franchiseApplied: number } {
  if (!FRANCHISE_BILLING_MODES.has(billingMode) || franchiseHundredths <= 0) {
    return { afterFranchise: informedHundredths, franchiseApplied: 0 };
  }
  const afterFranchise = Math.max(0, informedHundredths - franchiseHundredths);
  return { afterFranchise, franchiseApplied: informedHundredths - afterFranchise };
}

// ── R-2 — Teto por item ───────────────────────────────────────────────────────────────────────────────────
// cobrada = min(cobrada_1, max(0, teto − base)); capReached = teto > 0 e base + cobrada_1 >= teto. Teto 0 = sem teto.
export function applyItemCap(
  afterFranchise: number,
  capHundredths: number,
  capBase: number,
): { readonly chargedQuantity: number; readonly capApplied: number; readonly capReached: boolean } {
  if (capHundredths <= 0) {
    return { chargedQuantity: afterFranchise, capApplied: 0, capReached: false };
  }
  const remaining = Math.max(0, capHundredths - capBase);
  const chargedQuantity = Math.min(afterFranchise, remaining);
  return {
    chargedQuantity,
    capApplied: afterFranchise - chargedQuantity,
    capReached: capBase + afterFranchise >= capHundredths,
  };
}

// Base do teto ("já lançado", R-2): soma da quantidade COBRADA das linhas LANÇADAS do mesmo item no processo,
// pagas ou não, com kind <> ADJUSTMENT. Fica de fora só a linha TOTALMENTE ESTORNADA: tem ao menos um ajuste
// apontando para ela e o líquido (total da linha + Σ ajustes que a apontam) é zero. Devolve centésimos.
export type CapBaseLine = {
  readonly id: string;
  readonly kind: string;
  readonly quantity: string;
  readonly totalAmount: string;
  readonly serviceCatalogId?: string;
  readonly adjustmentOfChargeId?: string;
};

export function capBaseFor(lines: readonly CapBaseLine[], serviceCatalogId: string): number {
  let base = 0;
  for (const line of lines) {
    if (line.kind === "ADJUSTMENT" || line.serviceCatalogId !== serviceCatalogId) continue;
    const adjustments = lines.filter((other) => other.kind === "ADJUSTMENT" && other.adjustmentOfChargeId === line.id);
    const netCents = adjustments.reduce((sum, adjustment) => sum + toHundredths(adjustment.totalAmount), toHundredths(line.totalAmount));
    if (adjustments.length > 0 && netCents === 0) continue; // totalmente estornada: o estorno destrava e zera
    base += toHundredths(line.quantity);
  }
  return base;
}

// ── R-3 — quantidade × unitário, meio centavo para cima ───────────────────────────────────────────────────
// total_centavos = arredonda((q_centésimos × u_centavos) / 100), meio centavo para cima, em aritmética INTEIRA.
// É a implementação única: multiplyMoney (charge.validators.ts) passa a chamar esta.
export function multiplyQuantityMoney(quantityHundredths: number, unitCents: number): string {
  if (!Number.isSafeInteger(quantityHundredths) || !Number.isSafeInteger(unitCents)) {
    throw new RangeError("quantity and unit amount must be integer hundredths/cents");
  }
  const product = quantityHundredths * unitCents;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError("amount out of range");
  }
  const magnitude = Math.abs(product);
  const shifted = magnitude + 50;
  const cents = (shifted - (shifted % 100)) / 100;
  return formatHundredths(product < 0 ? -cents : cents);
}

// ── R-1 + R-2 + R-3 de uma vez (o que os repositórios gravam) ─────────────────────────────────────────────
export type ItemChargeTermsInput = {
  readonly billingMode: ItemBillingMode;
  readonly informedQuantity: string; // "0.00" — a quantidade digitada (AMOUNT: "1.00")
  readonly franchise: string | number | null | undefined; // service_catalog.free_allowance
  readonly itemCap: string | number | null | undefined; // service_catalog.quantity_cap
  readonly unitAmount: string; // "0.00" — tarifa resolvida no servidor (AMOUNT: o valor digitado)
  readonly capBase: number; // centésimos — capBaseFor(...) lido SOB a trava do processo
};

export type ItemChargeTerms = {
  readonly chargedQuantity: string;
  readonly franchiseApplied: string;
  readonly capApplied: string;
  readonly capBaseQuantity: string;
  readonly totalAmount: string;
  readonly capReached: boolean;
};

// Ordem fixa: R-1, depois R-2, depois R-3.
export function applyItemTerms(input: ItemChargeTermsInput): ItemChargeTerms {
  const informed = toHundredths(input.informedQuantity);
  const { afterFranchise, franchiseApplied } = applyFranchise(informed, termHundredths(input.franchise), input.billingMode);
  const { chargedQuantity, capApplied, capReached } = applyItemCap(afterFranchise, termHundredths(input.itemCap), input.capBase);
  return {
    chargedQuantity: formatHundredths(chargedQuantity),
    franchiseApplied: formatHundredths(franchiseApplied),
    capApplied: formatHundredths(capApplied),
    capBaseQuantity: formatHundredths(input.capBase),
    totalAmount: multiplyQuantityMoney(chargedQuantity, toHundredths(input.unitAmount)),
    capReached,
  };
}
