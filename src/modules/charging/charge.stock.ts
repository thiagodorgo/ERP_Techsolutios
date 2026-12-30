// B-LEG-M13-03 F1 — leitor READ-ONLY do relatório de estoque em custódia (plano §3.1 + Emenda C747
// F2/F4). O relatório NUNCA reimplementa preço: o saldo integral é o MESMO publicDueCents que alimenta
// o `balance` da guia de débitos e o resumo público; o saldo até o teto é a mesma aritmética restrita
// às DAILY com period_seq <= capDays; os dias vêm do motor de diárias (summarizeAccrual.nDue no
// asOf = min(now, frozen_at), RN-DIA-04). Nada aqui escreve.
import type { DailyCap, DailyModel } from "../jurisdiction/jurisdiction.types.js";
import { buildAccrualParams, effectiveAsOf, summarizeAccrual, type AccrualSuspension } from "./charge.accrual.js";
import { dailyNetCents, isRemovalExitAdjustment } from "./charge.repository.js";
import { publicDueCents } from "./charge.service.js";
import type { ProcessCharge } from "./charge.types.js";

// Teto de diárias da coluna "Saldo até o teto" (relatório velho: 180 dias — decisão 5 = B, lado a
// lado com o saldo integral). Configurável por organização em tenant_settings; ausente/inválido ⇒ 180 (A5).
export const STOCK_CAP_DAYS_SETTING_KEY = "reports.stock_valuation_daily_cap_days";
export const STOCK_DAILY_CAP_DAYS_DEFAULT = 180;

// Leitura do parâmetro (Emenda C747 F4): inteiro ≥ 1; qualquer outro valor ⇒ padrão 180 (nunca 0,
// nunca negativo, nunca fração — dinheiro não inventa teto).
export function parseStockCapDays(value: string | null | undefined): number {
  if (typeof value !== "string") return STOCK_DAILY_CAP_DAYS_DEFAULT;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return STOCK_DAILY_CAP_DAYS_DEFAULT;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : STOCK_DAILY_CAP_DAYS_DEFAULT;
}

// Contexto do motor por processo (Q1 do repositório já resolve tudo: retrato do regime, fuso do pátio
// e suspensões). Estruturalmente compatível com AccrualParamsSource + frozen_at.
export type StockDaysContext = {
  readonly enteredAt?: Date | null;
  readonly frozenAt?: Date | null;
  readonly timezone: string;
  readonly dailyModel: DailyModel;
  readonly dailyCap: DailyCap;
  readonly suspensions: readonly AccrualSuspension[];
  readonly dailyDateMidnightRule?: boolean;
  readonly dailyDateOvernightRule?: boolean;
  readonly dailyFreeAllowance?: number | null;
  readonly dailyItemCap?: number | null;
};

// Dias do relatório = nDue do motor no asOf = min(now, frozen_at) (Emenda C747 F2). NÃO é a contagem
// de linhas do ledger: o ledger (runDailyAccrualScan, intervalo de 1 h) pode estar atrás do relógio;
// o dia de entrada conta (CALENDAR, inclusiva), no fuso do pátio.
export function stockDays(ctx: StockDaysContext, now: Date): number {
  if (!ctx.enteredAt) return 0;
  const asOf = effectiveAsOf(ctx.frozenAt, now);
  return summarizeAccrual(buildAccrualParams({
    enteredAt: ctx.enteredAt,
    timezone: ctx.timezone,
    model: ctx.dailyModel,
    cap: ctx.dailyCap,
    suspensions: ctx.suspensions,
    dailyDateMidnightRule: ctx.dailyDateMidnightRule === true,
    dailyDateOvernightRule: ctx.dailyDateOvernightRule === true,
    dailyFreeAllowance: ctx.dailyFreeAllowance,
    dailyItemCap: ctx.dailyItemCap,
  }, asOf)).nDue;
}

// Saldo integral por processo (o que a guia de débitos cobra): o MESMO número do `balance` do
// statement e do getPublicSummary (T-cruzado trava a igualdade byte a byte).
export function stockIntegralDueCents(lines: readonly ProcessCharge[]): number {
  return publicDueCents(lines);
}

// Saldo até o teto (coluna do relatório velho): o MESMO laço do publicDueCents, pulando as DAILY com
// period_seq > capDays. O ADJUSTMENT que aponta uma DAILY excluída cai junto — o netting é por linha
// (dailyNetCents) e o ajuste só entra pelo líquido da linha que aponta. Clamp global em 0, como no motor.
export function stockCappedDueCents(lines: readonly ProcessCharge[], capDays: number): number {
  let cents = 0;
  for (const line of lines) {
    if (line.kind === "ADJUSTMENT" && !isRemovalExitAdjustment(line)) continue;
    if (line.settledAt) continue;
    if (line.kind === "DAILY" && (line.periodSeq ?? 0) > capDays) continue;
    cents += dailyNetCents(line.id, lines);
  }
  return Math.max(0, cents);
}

// Termos congelados do retrato do processo: DECIMAL(20,6) chega como Decimal/string/number conforme o
// driver (mesma leitura do toTermNumber de charge-prisma.repository). NULL ⇒ sem termo.
export function stockTermNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const asNumber = Number(String(value));
  return Number.isFinite(asNumber) ? asNumber : null;
}

// Suspensões agregadas por LATERAL na Q1 do estoque: JSONB com epoch-ms (independente de driver e de
// fuso) → AccrualSuspension do motor. Entrada malformada é ignorada (defensivo; a Q1 só agrega do banco).
export function parseStockSuspensions(value: unknown): readonly AccrualSuspension[] {
  if (!Array.isArray(value)) return [];
  const suspensions: AccrualSuspension[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as { from?: unknown; to?: unknown; restartOnReturn?: unknown };
    const from = Number(row.from);
    if (!Number.isFinite(from)) continue;
    const toMs = row.to == null ? undefined : Number(row.to);
    suspensions.push({
      from: new Date(from),
      ...(toMs !== undefined && Number.isFinite(toMs) ? { to: new Date(toMs) } : {}),
      ...(row.restartOnReturn === true ? { restartOnReturn: true } : {}),
    });
  }
  return suspensions;
}
