import { isDeepStrictEqual } from "node:util";

import { evaluateFinancialCutover } from "./financial-cutover-gate.js";
import {
  FINANCIAL_CUTOVER_MONEY_FIELDS, financialCutoverEvidenceSchema,
  type FinancialCutoverContext, type FinancialCutoverEvidence, type FinancialCutoverPublicReport,
} from "./financial-cutover.types.js";
import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";
import { blocksOpening, unreadableAfterOpening, unreadableReason } from "./rollback-readability.js";

export type ConferenceArea =
  | "evidence" | "records" | "money" | "statement" | "fiscal" | "media" | "reports" | "geography" | "charges" | "return" | "gate";

/** Uma diferença por linha. Valores em centavos ou contagem, sempre como texto exato. */
export type ConferenceLine = {
  readonly area: ConferenceArea;
  /** Referência privada: nunca sai na tela, só no relatório gravado fora do repositório. */
  readonly reference: string;
  readonly field?: string;
  readonly source?: string;
  readonly target?: string;
  readonly difference?: string;
  readonly reason: string;
  /** Falso enquanto ninguém respondeu pela diferença. */
  readonly explained: boolean;
};

type Snapshot = FinancialCutoverEvidence["snapshot"];
const difference = (source: string | number, target: string | number) => String(BigInt(source) - BigInt(target));
const join = (...parts: readonly string[]) => parts.join(" | ");

const repeated = (same: boolean) => same
  ? { explained: true, reason: "Mesmo pagamento repetido; contado uma vez só." }
  : { explained: false, reason: "O mesmo pagamento aparece duas vezes com dados diferentes." };

function recordLines({ snapshot, holds }: FinancialCutoverEvidence): ConferenceLine[] {
  const waiting = new Map(holds.map((hold) => [join(hold.sourceTable, hold.sourceKey), hold]));
  return snapshot.tables.flatMap((table): ConferenceLine[] => {
    const source = new Set(table.sourceKeys);
    const placed = new Set([...table.preservedKeys, ...table.heldKeys, ...table.structureOnlyKeys]);
    const line = (key: string, sides: readonly [string, string], reason: string, explained = false): ConferenceLine => ({
      area: "records", reference: join(table.sourceTable, key), source: sides[0], target: sides[1],
      difference: difference(...sides), reason, explained,
    });
    return [
      ...[...source].filter((key) => !placed.has(key)).map((key) => line(key, ["1", "0"], "Registro do sistema antigo sem destino no ERP.")),
      ...[...placed].filter((key) => !source.has(key)).map((key) => line(key, ["0", "1"], "Registro no ERP que não veio do sistema antigo.")),
      ...table.heldKeys.map((key) => {
        const hold = waiting.get(join(table.sourceTable, key));
        return line(key, ["1", "0"], hold ? `Em espera: ${hold.reasonCode}.` : "Em espera, sem motivo registrado.", !!hold && !hold.blocksCutover);
      }),
      ...table.structureOnlyKeys.map((key) => line(key, ["1", "0"], "Só a estrutura foi preservada, conforme o inventário aprovado.", true)),
    ];
  });
}

/** Soma por grupo, e não pelo total: uma sobra num grupo não pode esconder a falta em outro. */
function moneyLines({ snapshot, moneyAcceptances }: FinancialCutoverEvidence): ConferenceLine[] {
  const groups = new Map<string, { row: Snapshot["money"][number]; source: bigint[]; target: bigint[] }>();
  const settled = new Map<string, Snapshot["money"][number]>();
  const lines: ConferenceLine[] = [];
  for (const row of snapshot.money) {
    const first = settled.get(row.settlementKey);
    if (first) {
      lines.push({ area: "money", reference: row.settlementKey, ...repeated(isDeepStrictEqual(first, row)) });
      continue;
    }
    settled.set(row.settlementKey, row);
    if (row.recordClass === "test") {
      lines.push({ area: "money", reference: row.settlementKey, explained: true, reason: "Registro de teste do sistema antigo, fora da soma." });
      continue;
    }
    const { process, account, month, beneficiary } = row.group;
    const key = JSON.stringify([row.recordClass, process, account, month, beneficiary]);
    const group = groups.get(key) ?? { row, source: FINANCIAL_CUTOVER_MONEY_FIELDS.map(() => 0n), target: FINANCIAL_CUTOVER_MONEY_FIELDS.map(() => 0n) };
    for (const [index, field] of FINANCIAL_CUTOVER_MONEY_FIELDS.entries()) {
      group.source[index]! += BigInt(row.source[`${field}Cents`]);
      group.target[index]! += BigInt(row.target[`${field}Cents`]);
    }
    groups.set(key, group);
  }
  for (const { row, source, target } of groups.values()) {
    const { process, account, month, beneficiary } = row.group;
    for (const [index, field] of FINANCIAL_CUTOVER_MONEY_FIELDS.entries()) {
      const differenceCents = String(source[index]! - target[index]!);
      if (differenceCents === "0") continue;
      const accepted = moneyAcceptances.find((item) =>
        item.field === field && item.recordClass === row.recordClass && item.process === process && item.account === account &&
        item.month === month && item.beneficiaryRef === beneficiary && item.differenceCents === differenceCents);
      lines.push({
        area: "money", reference: join(row.recordClass, process, account, month, beneficiary), field,
        source: String(source[index]), target: String(target[index]), difference: differenceCents,
        reason: accepted?.justification ?? "Diferença sem aceite do financeiro.", explained: !!accepted,
      });
    }
  }
  return lines;
}

function statementLines({ snapshot: { m03Money } }: FinancialCutoverEvidence): ConferenceLine[] {
  if (!m03Money) return [];
  type Fact = (typeof m03Money.source)[number];
  const keyOf = (fact: Fact) => join(fact.obligationKey, fact.settlementKey, fact.currency);
  const duplicates: ConferenceLine[] = [];
  const index = (facts: readonly Fact[]) => {
    const byKey = new Map<string, Fact>();
    for (const fact of facts) {
      const reference = keyOf(fact);
      const first = byKey.get(reference);
      if (first) duplicates.push({ area: "statement", reference, ...repeated(isDeepStrictEqual(first, fact)) });
      else byKey.set(reference, fact);
    }
    return byKey;
  };
  const source = index(m03Money.source);
  const target = index(m03Money.target);
  const labels = ["process", "account", "month", "beneficiary", "state"] as const;
  const lines = [...new Set([...source.keys(), ...target.keys()])].flatMap((reference): ConferenceLine[] => {
    const from = source.get(reference);
    const to = target.get(reference);
    const cents = (fact: Fact | undefined, field: (typeof FINANCIAL_CUTOVER_MONEY_FIELDS)[number]) => fact?.amounts[`${field}Cents`] ?? "0";
    const reason = !to ? "Pagamento do extrato antigo que não está no ERP."
      : !from ? "Pagamento no ERP que não está no extrato antigo." : "Pagamento com valor diferente nos dois lados.";
    const amounts = FINANCIAL_CUTOVER_MONEY_FIELDS.filter((field) => cents(from, field) !== cents(to, field)).map((field): ConferenceLine => ({
      area: "statement", reference, field, source: cents(from, field), target: cents(to, field),
      difference: difference(cents(from, field), cents(to, field)), reason, explained: false,
    }));
    if (amounts.length) return amounts;
    const changed = from && to ? labels.filter((label) => from[label] !== to[label]) : labels;
    return changed.length === 0 ? [] : [{
      area: "statement", reference, source: cents(from, "paid"), target: cents(to, "paid"), explained: false,
      reason: from && to ? `Mesmo valor, com identificação diferente: ${changed.join(", ")}.` : reason,
    }];
  });
  return [...duplicates, ...lines];
}

function otherLines({ snapshot, mediaRequests, openChargesAtCutover }: FinancialCutoverEvidence): ConferenceLine[] {
  const requested = new Set(mediaRequests.map((request) => request.referenceKey));
  return [
    ...snapshot.fiscal.filter((row) => row.sourceCount !== row.targetCount).map((row): ConferenceLine => ({
      area: "fiscal", reference: join(row.documentKey, row.type, row.series, row.status),
      source: String(row.sourceCount), target: String(row.targetCount), difference: difference(row.sourceCount, row.targetCount),
      reason: "Quantidade de documento fiscal diferente nos dois lados.", explained: false,
    })),
    ...snapshot.media.filter((row) => !row.objectPresent).map((row): ConferenceLine => ({
      area: "media", reference: row.referenceKey, source: "1", target: "0", difference: "1",
      reason: `Arquivo citado no sistema antigo e não encontrado${requested.has(row.referenceKey) ? "; pedido aberto" : ", sem pedido aberto"}.`,
      explained: !row.requiredForCutover && requested.has(row.referenceKey),
    })),
    ...snapshot.parity.filter((row) => row.sourceCents !== row.targetCents).map((row): ConferenceLine => ({
      area: "reports", reference: row.reportCode, source: row.sourceCents, target: row.targetCents,
      difference: difference(row.sourceCents, row.targetCents), reason: "Relatório com total diferente nos dois sistemas.", explained: false,
    })),
    ...(snapshot.geography ?? []).filter((row) => !isDeepStrictEqual(row.sourceValue, row.targetValue)).map((row): ConferenceLine => ({
      area: "geography", reference: join(row.sourceTable, row.sourceKey), field: row.field,
      reason: "Campo de endereço diferente nos dois lados.", explained: false,
    })),
    ...openChargesAtCutover.filter((charge) => charge.cancelOutcome !== "CONFIRMED").map((charge): ConferenceLine => ({
      area: "charges", reference: join(charge.obligationKey, charge.instrumentKey), field: charge.currency, source: charge.balanceCents,
      reason: charge.riskListed && charge.dailyStatementCovered
        ? "Cobrança antiga sem cancelamento confirmado; acompanhada no extrato diário."
        : "Cobrança antiga sem cancelamento confirmado e fora do acompanhamento diário.",
      explained: charge.riskListed && charge.dailyStatementCovered,
    })),
  ];
}

/** O que a volta depois de abrir não relê, com o motivo e o formato aceito. */
function returnLines({ snapshot }: FinancialCutoverEvidence): ConferenceLine[] {
  let report: LegacyReconciliationReport;
  try {
    report = reconcileLegacySnapshot(snapshot);
  } catch {
    return []; // Retrato que o motor recusa já bloqueia pelas condições do portão.
  }
  return unreadableAfterOpening(report).map((reference): ConferenceLine => ({
    area: "return", reference, reason: unreadableReason(reference), explained: !blocksOpening(reference),
  }));
}

/** Roda o portão financeiro e abre cada diferença numa linha. O parecer é o do portão; as linhas só o explicam. */
export function conferFinancialEvidence(input: unknown, context: FinancialCutoverContext): {
  readonly report: FinancialCutoverPublicReport; readonly lines: readonly ConferenceLine[];
} {
  const report = evaluateFinancialCutover(input, context);
  const parsed = financialCutoverEvidenceSchema.safeParse(input);
  const facts = parsed.success
    ? [...recordLines(parsed.data), ...moneyLines(parsed.data), ...statementLines(parsed.data), ...otherLines(parsed.data), ...returnLines(parsed.data)]
    : [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "raiz")))].map((reference): ConferenceLine => ({
        area: "evidence", reference, reason: "Seção ausente ou fora do formato; nada dela foi conferido.", explained: false,
      }));
  return {
    report,
    lines: [...facts, ...report.blockers.map((code): ConferenceLine => ({
      area: "gate", reference: code, reason: "Condição do portão financeiro ainda não provada.", explained: false,
    }))],
  };
}
