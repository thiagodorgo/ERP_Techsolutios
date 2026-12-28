import type { Prisma } from "@prisma/client";

import { resolveLegacyWallClock } from "../legacy-import/legacy-wall-clock.js";
import {
  projectHistoricalBillingRecord,
  type HistoricalBillingRecord,
} from "./billing/billing-history.adapter.js";
import { parseCents } from "./billing/billing.money.js";
import type { MonthlyCustodyWindow } from "./monthly-authority.custody.types.js";
import {
  matchesPreviousAgreement,
  type MonthlyAuthorityHistoricalRecord,
} from "./monthly-authority.history.js";
import {
  calculateMonthlyReceipts,
  type MonthlyCounterSettlement,
  type MonthlyOnlineReceipt,
  type MonthlyOnlineUnlink,
  type MonthlyReceiptEvent,
} from "./monthly-authority.receipts.js";
import type { MonthlyAuthorityFilters } from "./monthly-authority.validators.js";

/**
 * d2 · leitura do dinheiro da prestação mensal (E-M13-05b §4/G1 com a Emenda 28/12 E2 e ORQ 28/12).
 * A regra de saldo por recibo é a função pura de `monthly-authority.receipts.ts`; este arquivo é o
 * LEITOR real: seleciona os fatos financeiros pelo escopo autorizado (organização, unidade, pátio do
 * fato, dimensões), reconstrói as histórias completas dos recibos, reconcilia o acervo documental com
 * o livro vivo e expõe linha canônica × competência para f compor com custódia, histórico e projeção.
 * Só leitura: nenhum lançamento é gerado, nenhuma tarifa/repasse é recalculada, mês fechado não é tocado.
 */

export type MonthlyMoneyReadRequest = {
  readonly tenantId: string;
  readonly window: MonthlyCustodyWindow;
  readonly timeZone: string;
  /** Pátios autorizados do ator cruzados com o filtro explícito (resolvidos pelo repositório canônico). */
  readonly allowedYardIds: readonly string[];
  readonly unitIds: readonly string[] | undefined;
  readonly filters: Pick<
    MonthlyAuthorityFilters,
    "branchId" | "vehicleTypeId" | "origin" | "transferredFromPreviousAgreement"
  >;
};

export type MonthlyMoneyContribution = {
  /** Processo vivo ou ficha histórica canônica (chave da linha da planilha). */
  readonly key: string;
  readonly yardId: string;
  readonly at: Date;
  readonly amountCents: bigint;
};

export type MonthlyAuthorityMoneyLine = {
  readonly key: string;
  /** Presente quando a linha é uma ficha do acervo sem representante vivo. */
  readonly historicalRecordId?: string;
  readonly amountCents: bigint;
};

export type MonthlyAuthorityMoneyCoverage = {
  readonly partial: boolean;
  /** Recibos que não fecham, com ajuste pendente no mês ou ilegíveis: fora da soma, nunca somados calados. */
  readonly receipts: number;
  readonly counterSettlements: number;
  readonly receiptIssues?: readonly { receiptId: string; reason: "ordem_dos_fatos_indeterminada" }[];
  readonly archive: {
    /** Candidatos históricos omitidos por identidade ambígua com o livro vivo. */
    readonly ambiguous: number;
    /** Baixas históricas comprovadas e distintas contadas na competência. */
    readonly counted: number;
    /** Fichas/itens do acervo sem comprovação suficiente: célula vazia, nunca zero inferido. */
    readonly unproven: number;
  };
};

export type MonthlyAuthorityMoney = {
  readonly totalCents: bigint;
  readonly lines: readonly MonthlyAuthorityMoneyLine[];
  readonly contributions: readonly MonthlyMoneyContribution[];
  readonly coverage: MonthlyAuthorityMoneyCoverage;
};

const EMPTY: MonthlyAuthorityMoney = {
  totalCents: 0n,
  lines: [],
  contributions: [],
  coverage: {
    partial: false,
    receipts: 0,
    counterSettlements: 0,
    archive: { ambiguous: 0, counted: 0, unproven: 0 },
  },
};

/** Janela ampla para classificar o histórico completo: prova de linha e deduplicação não têm competência. */
const WIDE_WINDOW: MonthlyCustodyWindow = { from: new Date(0), toExclusive: new Date(8.64e15) };

type CounterRow = {
  id: string;
  process_id: string;
  paid_at: Date;
  amount: Prisma.Decimal;
  entry: { id: string; yard_id: string | null };
  reversal: { occurred_at: Date } | null;
};

type ReceiptRow = {
  id: string;
  applied_service_cents: bigint;
  is_duplicate: boolean;
  pending_code: string | null;
  intent: { tenant_id: string; process_id: string };
  events: {
    id: string;
    kind: string;
    occurred_at: Date;
    effective_at: Date | null;
    service_cents: bigint | null;
    dispute_debit_event_id: string | null;
    entry: { id: string; yard_id: string | null } | null;
  }[];
};

type ActRow = {
  id: string;
  receipt_id: string | null;
  act_n: number | null;
  client_action_id: string;
  paid_at: Date;
  created_at: Date;
  entry: { id: string; yard_id: string | null } | null;
  online_allocations: { money_event_id: string; service_cents: bigint }[];
};

type UnlinkRow = {
  receipt_id: string;
  settlement_id: string;
  occurred_at: Date;
  reason: string;
  trigger_money_event_id: string | null;
};

type ArchiveRow = {
  item_id: string;
  item_system: string;
  item_schema: string;
  item_class: string;
  item_period: string;
  item_payload: Prisma.JsonValue;
  vehicle_id: string;
  vehicle_schema: string;
  vehicle_class: string;
  vehicle_period: string;
  vehicle_payload: Prisma.JsonValue;
  mapped_ids: string[];
};

function mapEvent(row: ReceiptRow["events"][number]): MonthlyReceiptEvent | undefined {
  const base = {
    id: row.id,
    occurredAt: row.occurred_at,
    effectiveAt: row.effective_at,
    serviceCents: row.service_cents,
  };
  if (row.kind === "capture" || row.kind === "refund" || row.kind === "dispute_debit") {
    return { ...base, kind: row.kind };
  }
  if (row.kind === "dispute_credit" && row.dispute_debit_event_id !== null) {
    return { ...base, kind: row.kind, disputeDebitEventId: row.dispute_debit_event_id };
  }
  return undefined;
}

function mapReceipt(
  row: ReceiptRow,
  acts: readonly ActRow[],
  unlinks: readonly UnlinkRow[],
): MonthlyOnlineReceipt | undefined {
  const events: MonthlyReceiptEvent[] = [];
  for (const event of row.events) {
    const mapped = mapEvent(event);
    if (mapped === undefined) return undefined;
    events.push(mapped);
  }
  const mappedActs: MonthlyOnlineReceipt["acts"][number][] = [];
  for (const act of acts) {
    if (act.act_n === null) return undefined;
    mappedActs.push({
      id: act.id,
      actNumber: act.act_n,
      clientActionId: act.client_action_id,
      paidAt: act.paid_at,
      createdAt: act.created_at,
      yardId: act.entry?.yard_id ?? null,
      allocations: act.online_allocations.map((allocation) => ({
        moneyEventId: allocation.money_event_id,
        serviceCents: allocation.service_cents,
      })),
    });
  }
  const mappedUnlinks: MonthlyOnlineUnlink[] = [];
  for (const unlink of unlinks) {
    if (unlink.reason === "refund" && unlink.trigger_money_event_id !== null) {
      mappedUnlinks.push({
        settlementId: unlink.settlement_id,
        occurredAt: unlink.occurred_at,
        reason: "refund",
        triggerMoneyEventId: unlink.trigger_money_event_id,
      });
      continue;
    }
    if (unlink.reason === "dispute") {
      mappedUnlinks.push({ settlementId: unlink.settlement_id, occurredAt: unlink.occurred_at, reason: "dispute" });
      continue;
    }
    return undefined;
  }
  return {
    id: row.id,
    processId: row.intent.process_id,
    appliedServiceCents: row.applied_service_cents,
    isDuplicate: row.is_duplicate,
    pendingCode: row.pending_code,
    events,
    acts: mappedActs,
    unlinks: mappedUnlinks,
  };
}

function archiveInstant(paymentDate: string, timeZone: string): Date {
  const [year, month, day] = paymentDate.split("-").map(Number) as [number, number, number];
  return new Date(resolveLegacyWallClock(year, month, day, 0, 0, 0, timeZone).instantMs);
}

export async function readMonthlyAuthorityMoney(
  tx: Prisma.TransactionClient,
  request: MonthlyMoneyReadRequest,
  history: readonly MonthlyAuthorityHistoricalRecord[],
): Promise<MonthlyAuthorityMoney> {
  const { tenantId, window, timeZone, allowedYardIds, unitIds, filters } = request;
  if (allowedYardIds.length === 0 || unitIds?.length === 0) return EMPTY;
  // M-MO-08: o alcance financeiro é o pátio CARIMBADO no lançamento do fato, nunca o pátio atual do veículo.
  const inScopeYard = (yardId: string) => allowedYardIds.includes(yardId);

  const processScope: Prisma.ImpoundProcessWhereInput = {
    tenant_id: tenantId,
    branch_id: filters.branchId,
    vehicle_type_id: filters.vehicleTypeId,
    origin_authority: filters.origin,
    service_order:
      unitIds === undefined ? undefined : { tenant_id: tenantId, authority_unit_id: { in: [...unitIds] } },
  };

  const counterRows = await tx.impoundManualSettlement.findMany({
    where: { tenant_id: tenantId, origin: "counter", process: { is: processScope } },
    orderBy: [{ paid_at: "asc" }, { id: "asc" }],
    select: {
      id: true,
      process_id: true,
      // E2/R8: o par registrado é pago×emitido; a baixa data por paid_at, nunca por created_at.
      paid_at: true,
      created_at: true,
      amount: true,
      entry: { select: { id: true, yard_id: true } },
      reversal: { select: { occurred_at: true } },
    },
  });

  const receiptRows = await tx.impoundPaymentReceipt.findMany({
    where: { tenant_id: tenantId, intent: { is: { tenant_id: tenantId, process: { is: processScope } } } },
    orderBy: { id: "asc" },
    select: {
      id: true,
      applied_service_cents: true,
      is_duplicate: true,
      pending_code: true,
      intent: { select: { tenant_id: true, process_id: true } },
      events: {
        orderBy: [{ occurred_at: "asc" }, { id: "asc" }],
        select: {
          id: true,
          kind: true,
          occurred_at: true,
          effective_at: true,
          // E2/R5: o fato grava o par bruto×serviço; o replay consome SOMENTE service_cents.
          gross_cents: true,
          service_cents: true,
          dispute_debit_event_id: true,
          entry: { select: { id: true, yard_id: true } },
        },
      },
    },
  });

  const receiptIds = receiptRows.map(({ id }) => id);
  const actRows =
    receiptIds.length === 0
      ? []
      : await tx.impoundManualSettlement.findMany({
          where: { tenant_id: tenantId, receipt_id: { in: receiptIds } },
          orderBy: [{ act_n: "asc" }, { id: "asc" }],
          select: {
            id: true,
            receipt_id: true,
            act_n: true,
            client_action_id: true,
            paid_at: true,
            created_at: true,
            entry: { select: { id: true, yard_id: true } },
            online_allocations: { select: { money_event_id: true, service_cents: true } },
          },
        });
  const unlinkRows =
    receiptIds.length === 0
      ? []
      : await tx.impoundOnlineSettlementUnlink.findMany({
          where: { tenant_id: tenantId, receipt_id: { in: receiptIds } },
          orderBy: [{ occurred_at: "asc" }, { settlement_id: "asc" }],
          select: {
            receipt_id: true,
            settlement_id: true,
            occurred_at: true,
            reason: true,
            trigger_money_event_id: true,
          },
        });

  const actsByReceipt = new Map<string, ActRow[]>();
  for (const act of actRows) {
    if (act.receipt_id === null) continue;
    actsByReceipt.set(act.receipt_id, [...(actsByReceipt.get(act.receipt_id) ?? []), act]);
  }
  const unlinksByReceipt = new Map<string, UnlinkRow[]>();
  for (const unlink of unlinkRows) {
    unlinksByReceipt.set(unlink.receipt_id, [...(unlinksByReceipt.get(unlink.receipt_id) ?? []), unlink]);
  }

  const onlineReceipts: MonthlyOnlineReceipt[] = [];
  let unreadableReceipts = 0;
  for (const row of receiptRows) {
    const mapped = mapReceipt(row, actsByReceipt.get(row.id) ?? [], unlinksByReceipt.get(row.id) ?? []);
    if (mapped === undefined) unreadableReceipts += 1;
    else onlineReceipts.push(mapped);
  }

  const counterSettlements: MonthlyCounterSettlement[] = counterRows.map((row) => ({
    id: row.id,
    processId: row.process_id,
    yardId: row.entry.yard_id,
    paidAt: row.paid_at,
    amount: row.amount.toFixed(2),
    ...(row.reversal === null ? {} : { reversal: { occurredAt: row.reversal.occurred_at } }),
  }));

  const live = calculateMonthlyReceipts({ onlineReceipts, counterSettlements }, window);

  // Prova de linha: história completa do recibo (janela ampla), nunca só a competência consultada.
  const provenKeys = new Set<string>();
  const closedReceiptIds = new Set<string>();
  for (const row of receiptRows) {
    const receipt = onlineReceipts.find((candidate) => candidate.id === row.id);
    if (receipt === undefined) continue;
    const wide = calculateMonthlyReceipts({ onlineReceipts: [receipt] }, WIDE_WINDOW);
    const closed = wide.coverage.receiptCount === 0 || wide.contributions.length > 0;
    if (!closed) continue;
    closedReceiptIds.add(receipt.id);
    const scoped = wide.contributions.filter((contribution) => inScopeYard(contribution.yardId));
    if (scoped.length > 0) {
      provenKeys.add(receipt.processId);
      continue;
    }
    // Recibo fechado sem contribuição (ex.: ingresso só retido): zero comprovado quando o fato é do alcance.
    const acts = actsByReceipt.get(row.id) ?? [];
    const scopedFact =
      acts.some((act) => act.entry !== null && act.entry.yard_id !== null && inScopeYard(act.entry.yard_id)) ||
      row.events.some((event) => event.entry !== null && event.entry.yard_id !== null && inScopeYard(event.entry.yard_id));
    if (scopedFact) provenKeys.add(receipt.processId);
  }
  // G1: o de-para explícito nomeia ato OU lançamento (:435); a provenança cobre os dois IDs — o do
  // fato (baixa/ato) e o do FinancialEntry lançado pela baixa e pelos eventos de recibo fechado.
  const liveProvenFactIds = new Set<string>();
  for (const act of actRows) {
    if (act.receipt_id === null || !closedReceiptIds.has(act.receipt_id)) continue;
    liveProvenFactIds.add(act.id);
    if (act.entry !== null) liveProvenFactIds.add(act.entry.id);
  }
  for (const row of receiptRows) {
    if (!closedReceiptIds.has(row.id)) continue;
    for (const event of row.events) {
      if (event.entry !== null) liveProvenFactIds.add(event.entry.id);
    }
  }
  for (const row of counterRows) {
    const yardId = row.entry.yard_id;
    if (yardId === null) continue;
    // A provenança para deduplicação é do livro inteiro; a linha existe só para o pátio do fato.
    liveProvenFactIds.add(row.id);
    liveProvenFactIds.add(row.entry.id);
    if (inScopeYard(yardId)) provenKeys.add(row.process_id);
  }

  const promotedByProcess = new Map<string, MonthlyAuthorityHistoricalRecord>();
  const recordById = new Map<string, MonthlyAuthorityHistoricalRecord>();
  for (const record of history) {
    recordById.set(record.identity.recordId, record);
    if (record.promotedProcessId !== null) promotedByProcess.set(record.promotedProcessId, record);
  }
  const markerOf = (key: string): boolean | null =>
    (promotedByProcess.get(key) ?? recordById.get(key))?.transferredFromPreviousAgreement ?? null;
  const lineAllowed = (key: string) =>
    matchesPreviousAgreement({ transferredFromPreviousAgreement: markerOf(key) }, filters.transferredFromPreviousAgreement);

  const liveScoped = live.contributions.filter(
    (contribution) => inScopeYard(contribution.yardId) && lineAllowed(contribution.processId),
  );
  const liveMonthByKey = new Map<string, { readonly positives: Set<bigint>; readonly total: bigint }>();
  for (const contribution of liveScoped) {
    const current = liveMonthByKey.get(contribution.processId) ?? { positives: new Set<bigint>(), total: 0n };
    if (contribution.amountCents > 0n) current.positives.add(contribution.amountCents);
    liveMonthByKey.set(contribution.processId, {
      positives: current.positives,
      total: current.total + contribution.amountCents,
    });
  }

  // Acervo: baixa documental projetada pelo contrato de recebimentos históricos (billing-history.adapter).
  const recordIds = history.map((record) => record.identity.recordId);
  const archiveRows =
    recordIds.length === 0
      ? []
      : await tx.$queryRaw<ArchiveRow[]>`
    SELECT i.id AS item_id, i.source_system AS item_system, i.payload_schema_version AS item_schema,
      i.record_class AS item_class, i.period_state AS item_period, i.payload AS item_payload,
      v.id AS vehicle_id, v.payload_schema_version AS vehicle_schema, v.record_class AS vehicle_class,
      v.period_state AS vehicle_period, v.payload AS vehicle_payload,
      COALESCE(m.mapped_ids, ARRAY[]::uuid[]) AS mapped_ids
    FROM historical_records i
    JOIN historical_records v ON v.tenant_id = i.tenant_id AND v.source_table = 'veiculos'
      AND v.source_system = i.source_system AND v.id = ANY(${recordIds}::uuid[])
      AND NULLIF(ltrim(btrim(i.payload->>'vei_id_veic'), '0'), '') = NULLIF(ltrim(btrim(v.source_key), '0'), '')
    LEFT JOIN LATERAL (
      SELECT array_agg(DISTINCT mm.target_id) AS mapped_ids
      FROM legacy_record_maps mm
      WHERE mm.tenant_id = i.tenant_id AND mm.source_system = i.source_system
        AND mm.source_table = 'veiculos_itens' AND mm.source_key = i.source_key
        AND mm.target_model IN ('ImpoundManualSettlement', 'FinancialEntry')
    ) m ON TRUE
    WHERE i.tenant_id = ${tenantId}::uuid AND i.source_table = 'veiculos_itens'
      AND i.record_class IN ('work', 'historical', 'both')
    ORDER BY i.id
  `;

  let ambiguous = 0;
  let counted = 0;
  let unproven = 0;
  const archiveContributions: MonthlyMoneyContribution[] = [];
  const standaloneKeys = new Set<string>();
  for (const row of archiveRows) {
    const vehicle = recordById.get(row.vehicle_id);
    if (vehicle === undefined) continue;
    const item: HistoricalBillingRecord = {
      sourceSystem: row.item_system,
      sourceTable: "veiculos_itens",
      schemaVersion: row.item_schema,
      payload: row.item_payload,
      recordClass: row.item_class,
      periodState: row.item_period,
    };
    const car: HistoricalBillingRecord = {
      sourceSystem: row.item_system,
      sourceTable: "veiculos",
      schemaVersion: row.vehicle_schema,
      payload: row.vehicle_payload,
      recordClass: row.vehicle_class,
      periodState: row.vehicle_period,
    };
    const projection = projectHistoricalBillingRecord(item, car);
    if (projection.kind === "excluded") continue;
    if (projection.kind !== "included" || !projection.selected) {
      // Data/valor avulsos, identidade instável ou item não cobrado: nenhuma soma é inferida.
      unproven += 1;
      continue;
    }
    const key = vehicle.promotedProcessId ?? vehicle.identity.recordId;
    if (!inScopeYard(vehicle.identity.yardId) || !lineAllowed(key)) continue;
    // M-MO-04/G1 (deduplicação): a mesma parcela comprovada conta uma vez; o de-para explícito
    // com ato OU lançamento vivo (baixa, recibo on-line) prefere o fato vivo.
    const deduplicated = row.mapped_ids.some((id) => liveProvenFactIds.has(id));
    if (deduplicated) continue;
    const amountCents = parseCents(projection.amount);
    const liveMonth = liveMonthByKey.get(key);
    const ambiguousIdentity =
      liveMonth !== undefined && (liveMonth.positives.has(amountCents) || liveMonth.total === amountCents);
    if (ambiguousIdentity) {
      ambiguous += 1;
      continue;
    }
    counted += 1;
    if (vehicle.promotedProcessId === null) standaloneKeys.add(key);
    const at = archiveInstant(projection.paymentDate, timeZone);
    if (at >= window.from && at < window.toExclusive) {
      archiveContributions.push({ key, yardId: vehicle.identity.yardId, at, amountCents });
    }
    // A baixa comprovada prova a linha mesmo fora da competência: zero, nunca célula vazia.
    provenKeys.add(key);
  }

  const contributions: MonthlyMoneyContribution[] = [
    ...liveScoped.map((contribution) => ({
      key: contribution.processId,
      yardId: contribution.yardId,
      at: contribution.at,
      amountCents: contribution.amountCents,
    })),
    ...archiveContributions.sort((left, right) => left.at.getTime() - right.at.getTime() || left.key.localeCompare(right.key)),
  ];

  const amountByKey = new Map<string, bigint>();
  for (const contribution of contributions) {
    amountByKey.set(contribution.key, (amountByKey.get(contribution.key) ?? 0n) + contribution.amountCents);
  }
  const lines: MonthlyAuthorityMoneyLine[] = [];
  let totalCents = 0n;
  for (const key of [...provenKeys].filter(lineAllowed).sort()) {
    const amountCents = amountByKey.get(key) ?? 0n;
    totalCents += amountCents;
    lines.push({
      key,
      ...(standaloneKeys.has(key) ? { historicalRecordId: key } : {}),
      amountCents,
    });
  }

  const receipts = live.coverage.receiptCount + unreadableReceipts;
  const counterCoverage = live.coverage.counterSettlementCount;
  return {
    totalCents,
    lines,
    contributions,
    coverage: {
      partial: receipts > 0 || counterCoverage > 0 || ambiguous > 0,
      receipts,
      counterSettlements: counterCoverage,
      ...(live.coverage.receiptIssues === undefined ? {} : { receiptIssues: live.coverage.receiptIssues }),
      archive: { ambiguous, counted, unproven },
    },
  };
}
