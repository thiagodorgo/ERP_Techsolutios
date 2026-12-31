import { isDeepStrictEqual } from "node:util";

import {
  financialCutoverEvidenceSchema, type FinancialCutoverEvidence, type FinancialCutoverMoneyField,
} from "./financial-cutover.types.js";
import { remeasureLegacyM10, type LegacyM10Source, type LegacyM10SourceRow } from "./importers/m10.import.js";
import { isFinancialComplementsCode } from "../reports/financial-complements.code.js";
import { OperationalEvidenceError } from "./operational-evidence.js";
import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import { LEGACY_RECONCILIATION_MONEY_FIELDS } from "./reconciliation.types.js";
import type {
  LegacyMoneyAmounts, LegacyMoneyCell, LegacyReconciliationReport, LegacyReconciliationSnapshot,
} from "./reconciliation.types.js";

const PAYMENT_COLUMNS: Readonly<Record<FinancialCutoverMoneyField, string>> = {
  calculated: "pag_calculado", charged: "pag_cobrado", paid: "pag_pago",
  refunded: "pag_estornado", net: "pag_liquido", balance: "pag_saldo",
};
/** O acervo de pagamentos do legado só guarda reais. */
export const LEGACY_CURRENCY = "BRL";
/** O importador marca a origem da linha; o portão só conhece o destino dela, que é o histórico. Não entra no selo. */
const classForGate = (recordClass: string) => recordClass === "legacy_payment" ? "historical" : recordClass;

type MissingReason =
  | "cells_currency_unknown" | "cells_group_ambiguous" | "cells_row_missing" | "cells_rows_conflict"
  | "cells_row_not_loaded" | "cells_amount_mismatch" | "composition_missing";
/** Valor que ficou sem células. A referência é privada: não sai na tela. */
export type MissingCells = { readonly area: "statement" | "reports"; readonly reference: string; readonly reason: MissingReason };
export type LegacyMoneyRows = Pick<LegacyM10Source, "payments" | "stornos">;

type MoneyGroup = LegacyReconciliationSnapshot["money"][number]["group"];
type ArchivedMoney = { readonly key: string; readonly source: LegacyMoneyAmounts; readonly loaded: boolean };
type Found = readonly LegacyMoneyCell[] | MissingReason;

const groupKey = ({ process, account, month, beneficiary }: MoneyGroup) => JSON.stringify([process, account, month, beneficiary]);
const centsOf = (amounts: LegacyMoneyAmounts, field: FinancialCutoverMoneyField) => BigInt(amounts[`${field}Cents`]);

/** As linhas do legado por grupo, com os centavos da mesma conta da carga e a marca de que o lote as guardou. */
function indexRows(snapshot: LegacyReconciliationSnapshot, sourceTable: string, idColumn: string, rows: readonly LegacyM10SourceRow[]) {
  const table = snapshot.tables.find((candidate) => candidate.sourceTable === sourceTable);
  const loaded = new Set([...(table?.preservedKeys ?? []), ...(table?.heldKeys ?? [])]);
  const archived = rows.map((payload) => ({ source_key: String(payload[idColumn] ?? "").trim(), payload, integrity_sha256: null }));
  const byGroup = new Map<string, ArchivedMoney[]>();
  remeasureLegacyM10(sourceTable, archived).money.forEach(({ group, source }, index) => {
    const key = archived[index]!.source_key;
    const list = byGroup.get(groupKey(group)) ?? [];
    list.push({ key, source, loaded: loaded.has(key) });
    byGroup.set(groupKey(group), list);
  });
  return byGroup;
}

/** Procura, no grupo, as linhas que formam exatamente o valor. O pagamento vem antes do registro de estorno. */
function cellFinder(snapshot: LegacyReconciliationSnapshot, legacy: LegacyMoneyRows) {
  const payments = indexRows(snapshot, "m10_pagamentos", "pag_id", legacy.payments ?? []);
  const refunds = indexRows(snapshot, "m10_estornos", "est_id", legacy.stornos ?? []);
  return (group: MoneyGroup, field: FinancialCutoverMoneyField, cents: bigint): Found => {
    const candidates = [
      { sourceTable: "m10_pagamentos", sourceColumn: PAYMENT_COLUMNS[field], rows: payments.get(groupKey(group)) ?? [] },
      { sourceTable: "m10_estornos", sourceColumn: "est_valor", rows: refunds.get(groupKey(group)) ?? [] },
    ].filter(({ rows }) => rows.length > 0);
    if (!candidates.length) return "cells_row_missing";
    for (const { sourceTable, sourceColumn, rows: [first, ...others] } of candidates) {
      // O motor conta uma vez a linha repetida igual; a diferente não diz qual das duas vale.
      if (others.some(({ source }) => !isDeepStrictEqual(source, first!.source))) return "cells_rows_conflict";
      if (centsOf(first!.source, field) !== cents) continue;
      if (sourceTable === "m10_estornos" && field !== "refunded") return [];
      return first!.loaded ? [{ sourceTable, sourceColumn, sourceKey: first!.key }] : "cells_row_not_loaded";
    }
    return "cells_amount_mismatch";
  };
}

/**
 * Primeiro passo, antes de conciliar: diz de quais linhas do legado sai cada valor do extrato por grupo e dos
 * complementos. Só entra célula que fecha o centavo; o resto volta em `missing`, com o motivo. Nada é inventado.
 */
export function composeEvidenceSnapshot(
  loaded: LegacyReconciliationSnapshot,
  legacy: LegacyMoneyRows,
  parityCompositions: FinancialCutoverEvidence["parityCompositions"],
): { readonly snapshot: LegacyReconciliationSnapshot; readonly missing: readonly MissingCells[] } {
  const snapshot = { ...loaded, money: loaded.money.map((row) => ({ ...row, recordClass: classForGate(row.recordClass) })) };
  const find = cellFinder(snapshot, legacy);
  const missing: MissingCells[] = [];

  const target = snapshot.m03Money?.target ?? [];
  const owners = new Map<string, Set<string>>();
  for (const fact of target) {
    const owner = JSON.stringify([fact.obligationKey, fact.settlementKey, fact.currency]);
    owners.set(groupKey(fact), (owners.get(groupKey(fact)) ?? new Set()).add(owner));
  }
  const facts = target.map((fact) => {
    if (fact.cells) return fact;
    const cells: Partial<Record<FinancialCutoverMoneyField, readonly LegacyMoneyCell[]>> = {};
    let reason: MissingReason | undefined = fact.currency !== LEGACY_CURRENCY ? "cells_currency_unknown"
      : owners.get(groupKey(fact))!.size > 1 ? "cells_group_ambiguous" : undefined;
    for (const field of LEGACY_RECONCILIATION_MONEY_FIELDS) {
      if (reason) break;
      const found = find(fact, field, centsOf(fact.amounts, field));
      if (typeof found === "string") reason = found;
      else cells[field] = found;
    }
    if (!reason) return { ...fact, cells: cells as NonNullable<typeof fact.cells> };
    missing.push({ area: "statement", reference: `${fact.obligationKey} | ${fact.settlementKey}`, reason });
    return fact;
  });

  const groupTotals = targetTotals(snapshot);
  const contributions = new Map(parityCompositions.map((row) => [row.reportCode, row.contributions]));
  const complementCells = (reportCode: string, targetCents: string): Found => {
    const parts = contributions.get(reportCode);
    if (!parts) return "composition_missing";
    const cells: LegacyMoneyCell[] = [];
    let total = 0n;
    for (const { field, recordClass, process, account, month, beneficiaryRef, negative } of parts) {
      const group = { process, account, month, beneficiary: beneficiaryRef };
      const cents = groupTotals.get(`${recordClass}|${field}|${groupKey(group)}`);
      if (cents === undefined) return "cells_row_missing";
      const found = find(group, field, cents);
      if (typeof found === "string") return found;
      cells.push(...found.map((cell) => negative ? { ...cell, negative } : cell));
      total += negative ? -cents : cents;
    }
    return total === BigInt(targetCents) ? cells : "cells_amount_mismatch";
  };
  const parity = snapshot.parity.map((row) => {
    if (row.cells || !isFinancialComplementsCode(row.reportCode)) return row;
    const found = complementCells(row.reportCode, row.targetCents);
    if (typeof found !== "string") return { ...row, cells: found };
    missing.push({ area: "reports", reference: row.reportCode, reason: found });
    return row;
  });

  return {
    snapshot: { ...snapshot, parity, ...(snapshot.m03Money ? { m03Money: { ...snapshot.m03Money, target: facts } } : {}) },
    missing,
  };
}

/** Total do ERP por classe, campo e grupo. Assentamento repetido conta uma vez, como no motor. */
function targetTotals({ money }: LegacyReconciliationSnapshot): ReadonlyMap<string, bigint> {
  const totals = new Map<string, bigint>();
  for (const row of new Map(money.map((item) => [item.settlementKey, item])).values()) {
    for (const field of LEGACY_RECONCILIATION_MONEY_FIELDS) {
      const key = `${row.recordClass}|${field}|${groupKey(row.group)}`;
      totals.set(key, (totals.get(key) ?? 0n) + centsOf(row.target, field));
    }
  }
  return totals;
}

type Witness = FinancialCutoverEvidence["reconciliationWitness"];
/** O que pessoas e outros comandos informam. O lote, o selo e o resumo da carga saem do relatório gravado. */
export type FinancialEvidenceSections = Omit<FinancialCutoverEvidence, "snapshot" | "reconciliationWitness"> & {
  readonly reconciliationWitness: Omit<Witness, "batchId" | "integritySha256">;
};

/**
 * Segundo passo, depois de conciliar: junta o mesmo retrato e o relatório que a carga gravou. Copia `counts.carried`
 * e refaz o relatório inteiro; um centavo, uma célula ou um resumo diferente recusa a montagem.
 */
export function assembleFinancialEvidence(
  snapshot: LegacyReconciliationSnapshot,
  report: LegacyReconciliationReport,
  sections: FinancialEvidenceSections,
): FinancialCutoverEvidence {
  if (!report?.counts || typeof report.integritySha256 !== "string") throw new OperationalEvidenceError("evidence_report_invalid");
  // A comparação dos endereços é medida na carga; sem ela no retrato, o selo não teria como fechar.
  if (snapshot.geographicProjection && !snapshot.geography) throw new OperationalEvidenceError("evidence_geography_missing");
  const { carried: _given, ...plain } = snapshot;
  const { carried } = report.counts;
  const reconciled: LegacyReconciliationSnapshot = carried ? { ...plain, carried } : plain;
  if (!isDeepStrictEqual(remade(reconciled), report)) throw new OperationalEvidenceError("evidence_report_mismatch");
  const evidence = financialCutoverEvidenceSchema.safeParse({
    ...sections,
    snapshot: reconciled,
    reconciliationWitness: { ...sections.reconciliationWitness, batchId: report.batchId, integritySha256: report.integritySha256 },
  });
  if (!evidence.success) throw new OperationalEvidenceError("evidence_sections_invalid");
  return evidence.data;
}

/** O relatório refeito, na forma em que é gravado. */
function remade(snapshot: LegacyReconciliationSnapshot): unknown {
  try {
    return JSON.parse(JSON.stringify(reconcileLegacySnapshot(snapshot)));
  } catch {
    throw new OperationalEvidenceError("evidence_report_mismatch");
  }
}
