// d15marg · etapa 5 · D-DONO-2912-TAXA-DA-PLATAFORMA-SO-PELO-STRIPE / D-DONO-2912-CONTABILIZAR-PAGO-FORA.
// Relatório SÓ DE LEITURA do que foi recebido POR FORA do Stripe (balcão/maquininha/Pix direto e dinheiro):
// quantidade e valor recebido por empresa–pátio–mês, com a margem ESTIMADA (percentual vigente na data do
// pagamento) marcada como NÃO COBRADA. Sem percentual vigente, a estimativa fica VAZIA — nunca inventa centavos.
// A margem aqui é informativa: a plataforma só COBRA pelo Stripe; nada aqui gera dívida nem cobrança por fora.

import { calculatePlatformMarginCents } from "../subscription-billing/providers/payment/split-payment-provider.port.js";

export type VehicleMarginReportRate = Readonly<{
  rateId: string | null;
  version: number | null;
  ratePercent: string | null;
}>;

export type VehicleMarginSettlementRow = Readonly<{
  paidAt: Date;
  amountCents: number;
  yardId: string | null;
  yardName?: string;
  paymentMethod: string;
}>;

export type VehicleMarginReportRow = Readonly<{
  /** "YYYY-MM" da competência do recebimento por fora (mês do paid_at). */
  month: string;
  yardId: string | null;
  yardName?: string;
  count: number;
  receivedCents: number;
  /** Margem estimada com o percentual vigente na data do pagamento; null = sem percentual (estimativa vazia). */
  estimatedMarginCents: number | null;
  rateId: string | null;
  rateVersion: number | null;
  /** Por fora NUNCA é cobrado pelo Stripe: a linha inteira é informativa. */
  charged: false;
}>;

export type VehicleDirectMarginReportRow = Readonly<{
  receiptRef: string;
  month: string;
  yardId: string;
  yardName: string;
  serviceCents: number;
  processingFeeCents: number | null;
  ratePercent: string;
  originalMarginCents: number;
  adjustmentCents: number;
  receivedMarginCents: number;
  state: "reconciling" | "received" | "disputed";
}>;

export type VehicleMarginReport = Readonly<{
  directRows?: readonly VehicleDirectMarginReportRow[];
  scopeTotals?: readonly VehicleMarginScopeTotal[];
  directScopeTotals?: readonly VehicleDirectScopeTotal[];
  emptyScopeTotal?: Readonly<{ receivedCents: number; estimatedMarginCents: number }>;
  rows: readonly VehicleMarginReportRow[];
  totalCount: number;
  totalReceivedCents: number;
  totalEstimatedMarginCents: number | null;
}>;

export type VehicleDirectScopeTotal = Readonly<{
  month: string | null;
  yardId: string | null;
  originalMarginCents: number;
  netMarginCents: number;
  receivedMarginCents: number;
  pendingMarginCents: number;
  disputedMarginCents: number;
}>;

/** Consolida só os recibos já autorizados, sem misturar margem Stripe com recebido por fora. */
export function withVehicleDirectMarginReport(report: VehicleMarginReport, directRows: readonly VehicleDirectMarginReportRow[]): VehicleMarginReport {
  if (!directRows.length) return report;
  type Total = { -readonly [K in keyof VehicleDirectScopeTotal]: VehicleDirectScopeTotal[K] };
  const totals = new Map<string, Total>();
  for (const row of directRows) {
    const dimensions = [[null, null], [row.month, null], [null, row.yardId], [row.month, row.yardId]] as const;
    for (const [month, yardId] of dimensions) {
      const key = JSON.stringify([month, yardId]);
      const total = totals.get(key) ?? { month, yardId, originalMarginCents: 0, netMarginCents: 0,
        receivedMarginCents: 0, pendingMarginCents: 0, disputedMarginCents: 0 };
      const net = row.originalMarginCents + row.adjustmentCents;
      total.originalMarginCents += row.originalMarginCents;
      total.netMarginCents += net;
      total.receivedMarginCents += row.receivedMarginCents;
      if (row.state === "reconciling") total.pendingMarginCents += net;
      if (row.state === "disputed") total.disputedMarginCents += net;
      totals.set(key, total);
    }
  }
  return { ...report, directRows, directScopeTotals: [...totals.values()] };
}

export type VehicleMarginScopeTotal = Readonly<{
  /** null seleciona todas as competências ou todos os pátios autorizados. */
  month: string | null;
  yardId: string | null;
  receivedCents: number;
  estimatedMarginCents: number | null;
}>;

// Os filtros da tela escolhem um total pronto. Dinheiro é somado somente no servidor,
// a partir das mesmas linhas autorizadas que compõem o relatório.
function buildScopeTotals(rows: readonly VehicleMarginReportRow[]): readonly VehicleMarginScopeTotal[] {
  type Total = { month: string | null; yardId: string | null; receivedCents: number; estimatedMarginCents: number | null };
  const totals = new Map<string, Total>();
  totals.set(JSON.stringify([null, null]), { month: null, yardId: null, receivedCents: 0, estimatedMarginCents: 0 });
  function add(month: string | null, yardId: string | null, row: VehicleMarginReportRow) {
    const key = JSON.stringify([month, yardId]);
    let total = totals.get(key);
    if (!total) {
      total = { month, yardId, receivedCents: 0, estimatedMarginCents: 0 };
      totals.set(key, total);
    }
    total.receivedCents += row.receivedCents;
    total.estimatedMarginCents = total.estimatedMarginCents === null || row.estimatedMarginCents === null
      ? null : total.estimatedMarginCents + row.estimatedMarginCents;
  }
  for (const row of rows) {
    add(null, null, row);
    add(row.month, null, row);
    if (row.yardId !== null) {
      add(null, row.yardId, row);
      add(row.month, row.yardId, row);
    }
  }
  return [...totals.values()];
}

function monthOf(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** Agrega os recebimentos por fora por mês e pátio. Puro, sem I/O; o percentual vigente vem resolvido pelo servidor. */
export function buildVehicleMarginReport(
  rows: readonly VehicleMarginSettlementRow[],
  rateAt: (paidAt: Date) => VehicleMarginReportRate,
): VehicleMarginReport {
  const groups = new Map<string, { yardId: string | null; yardName?: string; count: number; receivedCents: number; estimatedMarginCents: number; uniqueRate?: VehicleMarginReportRate | null; hasRateForAll: boolean }>();
  for (const row of rows) {
    const month = monthOf(row.paidAt);
    const key = `${month}\u0000${row.yardId ?? ""}`;
    let group = groups.get(key);
    if (!group) {
      group = { yardId: row.yardId, ...(row.yardName ? { yardName: row.yardName } : {}), count: 0, receivedCents: 0, estimatedMarginCents: 0, hasRateForAll: true };
      groups.set(key, group);
    }
    group.count += 1;
    group.receivedCents += row.amountCents;
    const rate = rateAt(row.paidAt);
    if (rate.ratePercent === null) {
      group.hasRateForAll = false;
    } else {
      group.estimatedMarginCents += calculatePlatformMarginCents(row.amountCents, rate.ratePercent);
      if (group.uniqueRate === undefined) {
        group.uniqueRate = rate;
      } else if (group.uniqueRate?.rateId !== rate.rateId) {
        // O grupo com mais de uma taxa mantém a soma sem indicar uma versão única.
        group.uniqueRate = null;
      }
    }
  }
  const sorted = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  const reportRows: VehicleMarginReportRow[] = sorted.map(([key, group]) => {
    const month = key.slice(0, key.indexOf("\u0000"));
    // Sem percentual vigente em QUALQUER pagamento do grupo, a estimativa é vazia (—), coerente com
    // "sem percentual, estimativa vazia": nunca somamos centavos inventados.
    const estimatedMarginCents = group.hasRateForAll ? group.estimatedMarginCents : null;
    return {
      month,
      yardId: group.yardId,
      ...(group.yardName ? { yardName: group.yardName } : {}),
      count: group.count,
      receivedCents: group.receivedCents,
      estimatedMarginCents,
      rateId: estimatedMarginCents === null ? null : group.uniqueRate?.rateId ?? null,
      rateVersion: estimatedMarginCents === null ? null : group.uniqueRate?.version ?? null,
      charged: false,
    };
  });
  const totalCount = reportRows.reduce((sum, row) => sum + row.count, 0);
  const totalReceivedCents = reportRows.reduce((sum, row) => sum + row.receivedCents, 0);
  const everyRowHasRate = reportRows.every((row) => row.estimatedMarginCents !== null);
  const totalEstimatedMarginCents = everyRowHasRate
    ? reportRows.reduce((sum, row) => sum + (row.estimatedMarginCents ?? 0), 0)
    : null;
  return { rows: reportRows, totalCount, totalReceivedCents, totalEstimatedMarginCents, scopeTotals: buildScopeTotals(reportRows),
    emptyScopeTotal: { receivedCents: 0, estimatedMarginCents: 0 } };
}

// CA-5 (permissão, D-DONO-2912-TAXA-DA-PLATAFORMA-SO-PELO-STRIPE) — recorte de pátio da rota /me. Quem não enxerga a
// organização inteira só recebe as linhas dos pátios do seu alcance; linha sem pátio (yardId null) não entra no recorte
// (canAccessRequiredYard exige pátio nominal). Os totais são recalculados para valerem sobre o recorte, nunca sobre o todo.
export function restrictVehicleMarginReportToYards(
  report: VehicleMarginReport,
  allowedYardIds: ReadonlySet<string>,
): VehicleMarginReport {
  const rows = report.rows.filter((row) => row.yardId !== null && allowedYardIds.has(row.yardId));
  const totalCount = rows.reduce((sum, row) => sum + row.count, 0);
  const totalReceivedCents = rows.reduce((sum, row) => sum + row.receivedCents, 0);
  const everyRowHasRate = rows.every((row) => row.estimatedMarginCents !== null);
  const totalEstimatedMarginCents = everyRowHasRate
    ? rows.reduce((sum, row) => sum + (row.estimatedMarginCents ?? 0), 0)
    : null;
  return withVehicleDirectMarginReport({
    rows, totalCount, totalReceivedCents, totalEstimatedMarginCents, scopeTotals: buildScopeTotals(rows),
    emptyScopeTotal: { receivedCents: 0, estimatedMarginCents: 0 },
  }, report.directRows?.filter(row => allowedYardIds.has(row.yardId)) ?? []);
}

// CA-5 — a organização inteira (todos os pátios) só para quem enxerga todos os pátios (`organizationWide`). Quem não vê
// VALORES (permissão `reports:money:read`) não recebe os campos de dinheiro — fica só quantidade e dimensões (mês/pátio).
export type VehicleMarginReportRowWithoutValues = Readonly<{
  month: string;
  yardId: string | null;
  yardName?: string;
  count: number;
  charged: false;
}>;

export type VehicleMarginReportWithoutValues = Readonly<{
  rows: readonly VehicleMarginReportRowWithoutValues[];
  totalCount: number;
}>;

export function redactVehicleMarginReportValues(report: VehicleMarginReport): VehicleMarginReportWithoutValues {
  return {
    totalCount: report.totalCount,
    rows: report.rows.map(({ month, yardId, yardName, count, charged }) => ({ month, yardId, ...(yardName ? { yardName } : {}), count, charged })),
  };
}