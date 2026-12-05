// B-LEG-M03-03b — TERMOS DO ITEM DE ENCARGO: implementação ÚNICA de R-1 (franquia), R-2 (teto por item) e
// R-3 (unitário e total). PURA (zero I/O): testável por tabela de casos. O serviço e os repositórios
// chamam estas funções; ninguém refaz a conta.
import { ChargeError } from "./charge.types.js";

// ── Constante de política ─────────────────────────────────────────────────────────────────────────────
// P5: na ENTRADA, informada abaixo da franquia — recusar (A, legado) ou aceitar cobrando 0 (B).
// Trocar a variante é emendar esta constante; os testes T-26 e T-28 cobrem as duas.
export const ENTRY_BELOW_ALLOWANCE_POLICY: "A" | "B" = "A";

// ── Tipos ──────────────────────────────────────────────────────────────────────────────────────────────
export type BillingMode = "DAILY" | "DISTANCE" | "HOURLY" | "UNIT" | "AMOUNT";

export type ItemTermsInput = {
  readonly billingMode: BillingMode;
  readonly informedQuantity: number; // quantidade digitada pelo operador (centésimos)
  readonly franchise: number | null; // franquia do catálogo (parte inteira); null/0 = sem franquia
  readonly itemCap: number | null; // teto do catálogo (parte inteira); null/0 = sem teto
};

export type ItemTermsResult = {
  readonly chargedQuantity: number; // cobrada = depois da franquia e do teto (centésimos)
  readonly franchiseApplied: number; // desconto da franquia (>= 0)
  readonly capApplied: number; // desconto do teto (>= 0)
  readonly capReached: boolean;
};

// ── R-1 — Franquia ────────────────────────────────────────────────────────────────────────────────────
// Vale só para DAILY, DISTANCE e HOURLY. Em UNIT e AMOUNT a franquia cadastrada é ignorada.
// cobrada_1 = max(0, informada − franquia). Franquia NULL ou 0 = sem franquia. Nunca recusa.
export function applyFranchise(informedQuantity: number, franchise: number | null, billingMode: BillingMode): {
  readonly afterFranchise: number;
  readonly franchiseApplied: number;
} {
  if (billingMode === "UNIT" || billingMode === "AMOUNT") {
    return { afterFranchise: informedQuantity, franchiseApplied: 0 };
  }
  const f = integerTerm(franchise) * 100; // franquia em centésimos (unidades × 100)
  if (f <= 0) {
    return { afterFranchise: informedQuantity, franchiseApplied: 0 };
  }
  const after = Math.max(0, informedQuantity - f);
  const applied = informedQuantity - after;
  return { afterFranchise: after, franchiseApplied: applied };
}

// ── R-2 — Teto por item ───────────────────────────────────────────────────────────────────────────────
// Vale para toda modalidade. Teto NULL ou 0 = sem teto.
// Base = soma de quantity (cobrada) das linhas LANÇADAS do mesmo processo e service_catalog_id,
// com kind <> 'ADJUSTMENT', pagas ou não. A linha totalmente estornada (líquido zero) não conta.
// cobrada = min(cobrada_1, max(0, teto − base)).
// Ordem fixa: R-1, depois R-2.
export function applyItemCap(
  afterFranchise: number,
  itemCap: number | null,
  base: number,
): { readonly chargedQuantity: number; readonly capApplied: number; readonly capReached: boolean } {
  const c = integerTerm(itemCap) * 100; // teto em centésimos (unidades × 100)
  if (c <= 0) {
    return { chargedQuantity: afterFranchise, capApplied: 0, capReached: false };
  }
  const remaining = Math.max(0, c - base);
  const charged = Math.min(afterFranchise, remaining);
  const capApplied = afterFranchise - charged;
  const capReached = base + afterFranchise >= c;
  return { chargedQuantity: charged, capApplied, capReached };
}

// ── R-3 — Unitário e total ────────────────────────────────────────────────────────────────────────────
// Multiplicação de quantidade × unitário em aritmética de centavos, MEIO CENTAVO PARA CIMA.
// Substitui multiplyMoney (charge.validators.ts) para o caso com item do catálogo.
// quantidade em centésimos (ex.: 10.50 = 1050 centésimos), unitAmount em centavos ("10.50" = 1050 centavos).
// Retorna string canônica "0.00".
export function multiplyQuantityMoney(quantityHundredths: number, unitAmountCents: number): string {
  // (q_centesimos × u_centavos) / 100, arredondado para cima no meio centavo
  const product = Math.round(quantityHundredths * unitAmountCents / 100);
  const cents = product < 0 ? Math.ceil(product - 0.5) : Math.floor(product + 0.5);
  // Math.round já faz o arredondamento para o inteiro mais próximo; meio centavo vai para cima
  // porque o arredondamento de .5 em Math.round vai para cima (banker's não, mas Math.round é simétrico)
  // Na verdade Math.round(-0.5) = -0, Math.round(0.5) = 1, então meio centavo para cima está correto
  // para valores positivos. Para valores negativos (ajuste), Math.round já faz o certo.
  return `${(Math.round(product) / 100).toFixed(2)}`;
}

// ── applyItemTerms — orquestração completa de R-1 + R-2 ────────────────────────────────────────────────
export function applyItemTerms(input: ItemTermsInput, capBase: number): ItemTermsResult {
  const { afterFranchise, franchiseApplied } = applyFranchise(
    input.informedQuantity,
    input.franchise,
    input.billingMode,
  );
  const { chargedQuantity, capApplied, capReached } = applyItemCap(
    afterFranchise,
    input.itemCap,
    capBase,
  );
  return {
    chargedQuantity,
    franchiseApplied,
    capApplied,
    capReached,
  };
}

// ── Base do teto (R-2) ─────────────────────────────────────────────────────────────────────────────────
// Soma da quantidade cobrada das linhas já lançadas do mesmo processo e service_catalog_id.
export type CapBaseLine = {
  readonly kind: string;
  readonly quantity: string; // "0.00"
  readonly netQuantity: string; // líquido (quantity + ajustes); "0.00" = totalmente estornada
};

export function capBaseFor(lines: readonly CapBaseLine[], serviceCatalogId: string): number {
  // Linha com líquido zero (totalmente estornada) não conta.
  // kind ADJUSTMENT nunca conta.
  return lines
    .filter((line) => line.kind !== "ADJUSTMENT" && Math.round(Number(line.netQuantity) * 100) !== 0)
    .reduce((sum, line) => sum + Math.round(Number(line.quantity) * 100), 0);
}

// ── Helpers ────────────────────────────────────────────────────────────────────────────────────────────
function integerTerm(value: number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const asInteger = Math.trunc(Number(value));
  return Number.isFinite(asInteger) && asInteger > 0 ? asInteger : 0;
}

// Validação de entrada (R-4, 03c) — exportada daqui para a 03c usar.
export function validateEntryQuantity(
  informedQuantity: number,
  billingMode: BillingMode,
): string | undefined {
  if (billingMode === "DISTANCE" || billingMode === "HOURLY") {
    if (informedQuantity === 0) return "zero_quantity";
  }
  if (billingMode === "AMOUNT") {
    if (informedQuantity === 0) return "invalid_unit_amount";
  }
  if (billingMode === "UNIT") {
    if (!Number.isInteger(informedQuantity) || informedQuantity < 1) return "invalid_quantity";
  }
  return undefined;
}

export function validateEntryFranchise(
  informedQuantity: number,
  franchise: number | null,
  billingMode: BillingMode,
): string | undefined {
  if (billingMode === "UNIT" || billingMode === "AMOUNT") return undefined;
  const f = integerTerm(franchise) * 100; // franquia em centésimos
  if (f <= 0) return undefined;
  if (ENTRY_BELOW_ALLOWANCE_POLICY === "A") {
    // Variante A (legado): recusa informada abaixo da franquia; igual passa.
    if (informedQuantity < f) return "quantity_below_allowance";
  }
  // Variante B: aceita e cobra 0 (R-1 cuida).
  return undefined;
}