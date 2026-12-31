import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { FINANCIAL_TITLE_STATUSES } from "../financial-titles/financial-title.types.js";
import {
  compileLegacyM04ColumnPlan,
  compileLegacyM04EntryPlan,
  legacyM04OriginActionId,
  legacyM04PairOrigin,
  legacyM04RowOrigin,
  type LegacyM04InventoryRow,
} from "./importers/m04.js";
import { isM03StatementCurrency } from "./m03-payment-statement.service.js";
import {
  LEGACY_RECONCILIATION_M04_VERSION,
  LEGACY_RECONCILIATION_M06_VERSION,
  LEGACY_RECONCILIATION_MONEY_FIELDS,
  type LegacyCarriedParts,
  type LegacyMoneyAmounts,
  type LegacyMoneyCell,
  type LegacyMoneyExplanation,
  type LegacyReconciliationBlocker,
  type LegacyReconciliationMoneyField,
  type LegacyReconciliationReport,
  type LegacyReconciliationSnapshot,
  type M03ReconciliationMoneyFact,
  type M03ReconciliationMoneyReport,
  type M03ReconciliationMoneySnapshot,
  type M04ReconciliationMoneyEffect,
} from "./reconciliation.types.js";

export class LegacyReconciliationError extends Error {
  constructor(readonly reason: "invalid_reconciliation_input" | "conflicting_duplicate_settlement", detail: string) {
    super(`${reason}: ${detail}`);
    this.name = "LegacyReconciliationError";
  }
}

export function reconcileLegacySnapshot(snapshot: LegacyReconciliationSnapshot): LegacyReconciliationReport {
  assertUuid(snapshot.batchId, "batch_id");
  const { reportVersion } = snapshot;
  if (reportVersion !== undefined) {
    if (reportVersion !== LEGACY_RECONCILIATION_M06_VERSION) invalid("report_version");
    if (snapshot.geography !== undefined || snapshot.geographicProjection !== undefined) invalid("m06_geography");
    if (snapshot.m03Money !== undefined) invalid("m06_m03_money");
  }
  const blockers: LegacyReconciliationBlocker[] = [];
  const { carried } = snapshot;
  const tableCounts = reconcileCounts(snapshot.tables, blockers);
  const counts = carried && Object.keys(carried).length ? { ...tableCounts, carried: checkedCarriedParts(carried) } : tableCounts;
  const money = reconcileMoney(snapshot.money, snapshot.moneyExplanations ?? [], blockers);
  const m03 = snapshot.m03Money && reconcileM03Money(snapshot.m03Money, blockers);
  const fiscal = reconcileFiscal(snapshot.fiscal, blockers);
  const media = reconcileMedia(snapshot.media, blockers);
  const parity = reconcileParity(snapshot.parity, blockers);
  const geographyRefs: Record<string, string[]> = {};
  const geography = snapshot.geography?.reduce<Record<string, number>>((counts, row) => {
    assertCode(row.sourceTable, "source_table");
    assertCode(row.field, "geography_field");
    if (!isDeepStrictEqual(row.sourceValue, row.targetValue)) {
      const dimension = `geography.${row.sourceTable}.${row.field}`;
      counts[dimension] = (counts[dimension] ?? 0) + 1;
      (geographyRefs[dimension] ??= []).push(row.sourceKey);
    }
    return counts;
  }, {});
  if (geography) {
    for (const [dimension, differenceCount] of Object.entries(geography).sort(([a], [b]) => a.localeCompare(b))) {
      const sourceRef = sha256(stableStringify([snapshot.batchId, dimension, geographyRefs[dimension]!.sort()]));
      blockers.push({ code: "GEOGRAPHY_FIELD_MISMATCH", dimension, differenceCount, sourceRef });
    }
  }
  const unsigned: Omit<LegacyReconciliationReport, "integritySha256"> = {
    version: reportVersion ?? (geography ? "legacy_reconciliation@2" : "legacy_reconciliation@1"),
    ...(geography ? { geography } : {}),
    batchId: snapshot.batchId,
    status: blockers.length === 0 ? "ready" : "blocked",
    counts,
    money: m03 ? { ...money, m03 } : money,
    fiscal,
    media,
    parity,
    blockers,
  };
  return { ...unsigned, integritySha256: legacyReconciliationIntegrity(unsigned) };
}

export function legacyReconciliationIntegrity(unsigned: unknown): string {
  return sha256(stableStringify(unsigned));
}

/** Compares independently read effects before aggregating, so offsetting errors cannot certify parity. */
export function reconcileM04Money(
  source: readonly M04ReconciliationMoneyEffect[],
  target: readonly M04ReconciliationMoneyEffect[],
) {
  const version = "m04_money_parity@1";
  const wanted = indexM04Effects(source);
  const actual = indexM04Effects(target, true);
  const groups = new Map<string, { source: bigint; target: bigint; sourceCount: number; targetCount: number }>();
  for (const [side, count, effects] of [["source", "sourceCount", wanted], ["target", "targetCount", actual]] as const) {
    for (const originEffects of effects.values()) {
      for (const effect of originEffects) {
        const amounts = groups.get(effect.group) ?? { source: 0n, target: 0n, sourceCount: 0, targetCount: 0 };
        amounts[side] += effect.cents;
        amounts[count]++;
        groups.set(effect.group, amounts);
      }
    }
  }
  const totals = [...groups.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([group, amounts]) => ({
    group, ...m04ComparedAmounts(amounts.source, amounts.target, amounts.sourceCount, amounts.targetCount),
  }));
  const originDifferences = [];
  for (const originRef of [...new Set([...wanted.keys(), ...actual.keys()])].sort()) {
    const left = wanted.get(originRef) ?? [];
    const right = actual.get(originRef) ?? [];
    if (isDeepStrictEqual(left, right)) continue;
    originDifferences.push({
      originRef,
      ...m04ComparedAmounts(left.reduce((sum, effect) => sum + effect.cents, 0n),
        right.reduce((sum, effect) => sum + effect.cents, 0n), left.length, right.length),
    });
  }
  const differences = originDifferences.length;
  const status = differences === 0 && wanted.size > 0 ? "ready" : "blocked";
  const blockers = status === "ready" ? [] : [wanted.size + actual.size === 0
    ? "M04_MONEY_NOT_COMPARED" : "M04_MONEY_UNEXPLAINED"];
  const report = { version, status, sourceEffects: source.length, targetEffects: target.length,
    totals, differences, originDifferences, blockers };
  // A ordem em que o banco devolve baixas da mesma origem não muda a evidência.
  const compared = [wanted, actual].map((effects) => [...effects.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0).map(([key, rows]) => [
      key, rows.map((effect) => stableStringify({ ...effect, cents: effect.cents.toString() })).sort(),
    ]));
  return { ...report, integritySha256: legacyReconciliationIntegrity([report, compared]) };
}

function m04ComparedAmounts(source: bigint, target: bigint, sourceCount: number, targetCount: number) {
  return { sourceCount, targetCount, sourceCents: source.toString(), targetCents: target.toString(),
    differenceCents: (target - source).toString() };
}

function indexM04Effects(rows: readonly M04ReconciliationMoneyEffect[], destination = false) {
  const effects = new Map<string, {
    group: string; cents: bigint; process: string | null; yard: string | null; branch: string | null; direction?: string;
  }[]>();
  const members = new Map<string, string>();
  for (const row of rows) {
    const cents = parseCents(row.cents, "unsigned");
    if ((row.effect !== "obligation" && row.effect !== "settlement")
      || !row.account.trim() || !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month)
      || !/^[A-Z]{3}$/.test(row.currency) || !FINANCIAL_TITLE_STATUSES.includes(row.status)
      || cents === undefined
      || (row.origin.members.length !== 1 && row.origin.members.length !== 2)) invalid("m04_money_effect");
    const [first, second] = row.origin.members;
    const firstOrigin = legacyM04RowOrigin(...first, row.origin.sourceSystem);
    let origin = firstOrigin;
    if (second) {
      if (first[0] !== "conta_corrente" || second[0] !== first[0]) invalid("m04_money_pair");
      origin = legacyM04PairOrigin(firstOrigin, legacyM04RowOrigin(...second, row.origin.sourceSystem));
    }
    const originKey = legacyM04OriginActionId(origin, row.effect);
    for (const member of origin.members) {
      const key = legacyM04OriginActionId(legacyM04RowOrigin(...member, origin.sourceSystem), row.effect);
      const previous = members.get(key);
      if (previous && !(destination && row.effect === "settlement" && previous === originKey)) {
        invalid("m04_money_duplicate_origin");
      }
      members.set(key, originKey);
    }
    const group = m04MoneyGroupKey(row.account, row.month, row.status, row.currency, row.effect);
    const originEffects = effects.get(originKey) ?? [];
    originEffects.push({
      group, cents, process: row.process ?? null, yard: row.yard ?? null, branch: row.branch ?? null,
      ...(row.direction === undefined ? {} : { direction: row.direction }),
    });
    effects.set(originKey, originEffects);
  }
  return effects;
}

function opaqueM04Ref(account: string): string {
  return sha256(JSON.stringify(["m04.account", account]));
}

/** Chave de grupo da régua monetária M04: conta opaca, mês, status, moeda e efeito.
 * Única fórmula, usada pela medição da carga e pela remedição da volta — nunca duplicada. */
export function m04MoneyGroupKey(account: string, month: string, status: string, currency: string, effect: string): string {
  return JSON.stringify([opaqueM04Ref(account), month, status, currency, effect]);
}

function reconcileCounts(
  tables: LegacyReconciliationSnapshot["tables"],
  blockers: LegacyReconciliationBlocker[],
): LegacyReconciliationReport["counts"] {
  const seenTables = new Set<string>();
  let missingKeys = 0;
  let unexpectedKeys = 0;
  const results = [...tables].sort((a, b) => a.sourceTable.localeCompare(b.sourceTable)).map((table) => {
    assertCode(table.sourceTable, "source_table");
    if (seenTables.has(table.sourceTable)) invalid(`duplicate_source_table:${table.sourceTable}`);
    seenTables.add(table.sourceTable);
    const source = unique(table.sourceKeys, `${table.sourceTable}:source`);
    const destinations = [
      ...table.preservedKeys.map((key) => [key, "preserved"] as const),
      ...table.heldKeys.map((key) => [key, "held"] as const),
      ...table.structureOnlyKeys.map((key) => [key, "structure_only"] as const),
    ];
    const accounted = new Map<string, string>();
    for (const [key, destination] of destinations) {
      if (accounted.has(key)) invalid(`key_in_multiple_destinations:${table.sourceTable}`);
      accounted.set(key, destination);
    }
    const missing = [...source].filter((key) => !accounted.has(key)).length;
    const unexpected = [...accounted.keys()].filter((key) => !source.has(key)).length;
    missingKeys += missing;
    unexpectedKeys += unexpected;
    if (missing !== 0 || unexpected !== 0) {
      blockers.push({ code: "COUNT_UNEXPLAINED", dimension: `counts.${table.sourceTable}`, differenceCount: missing - unexpected });
    }
    return {
      sourceTable: table.sourceTable,
      sourceCount: source.size,
      preservedCount: table.preservedKeys.length,
      heldCount: table.heldKeys.length,
      structureOnlyCount: table.structureOnlyKeys.length,
      missingCount: missing,
      unexpectedCount: unexpected,
      closed: missing === 0 && unexpected === 0,
    };
  });
  return {
    tables: results,
    closedTables: results.filter((table) => table.closed).length,
    missingKeys,
    unexpectedKeys,
  };
}

function checkedCarriedParts(carried: LegacyCarriedParts): LegacyCarriedParts {
  for (const part of Object.values(carried)) {
    for (const [name, value] of Object.entries(part)) {
      if (name === "sha256" ? !/^[0-9a-f]{64}$/.test(String(value)) : !Number.isSafeInteger(value) || Number(value) < 0) invalid("carried_parts");
    }
  }
  return carried;
}

/** Referência de uma célula do acervo. A chave da origem não aparece no relatório: a releitura refaz a mesma conta. */
export function legacyCellRef({ sourceTable, sourceColumn, sourceKey, negative }: LegacyMoneyCell): string {
  assertCode(sourceTable, "cell_table");
  assertCode(sourceColumn, "cell_column");
  return `${negative ? "-" : ""}${sourceTable}.${sourceColumn}:${sha256(JSON.stringify([sourceTable, sourceKey])).slice(0, 32)}`;
}

/** Só há composição quando todo valor do lado do ERP diz de onde saiu; pela metade, ela não provaria o grupo. */
function m03Composition(facts: ReadonlyMap<string, M03MoneyFact>): M03ReconciliationMoneyReport["composition"] {
  const groups = new Map<string, Record<LegacyReconciliationMoneyField, string[]>>();
  for (const { group, cells } of facts.values()) {
    if (!cells) return undefined;
    const merged = groups.get(group) ?? { calculated: [], charged: [], paid: [], refunded: [], net: [], balance: [] };
    for (const field of LEGACY_RECONCILIATION_MONEY_FIELDS) merged[field].push(...cells[field].map(legacyCellRef));
    groups.set(group, merged);
  }
  return [...groups].sort(([a], [b]) => a < b ? -1 : 1).flatMap(([groupRef, fields]) =>
    LEGACY_RECONCILIATION_MONEY_FIELDS.map((field) => ({ groupRef, field, cells: fields[field].sort() })));
}

function reconcileM03Money(
  snapshot: M03ReconciliationMoneySnapshot,
  blockers: LegacyReconciliationBlocker[],
): M03ReconciliationMoneyReport {
  const source = indexM03Money(snapshot.source);
  const target = indexM03Money(snapshot.target);
  const groups = new Map<string, M03MoneyGroup>();
  const currencies = new Map<string, M03MoneyGroup>();
  for (const [side, facts] of [["source", source.facts], ["target", target.facts]] as const) {
    for (const fact of facts.values()) {
      accumulateM03Money(groups, fact.group, side, fact);
      accumulateM03Money(currencies, fact.currency, side, fact);
    }
  }
  let mismatchedSettlements = 0;
  for (const key of new Set([...source.facts.keys(), ...target.facts.keys()])) {
    if (!isDeepStrictEqual(comparableM03Fact(source.facts.get(key)), comparableM03Fact(target.facts.get(key)))) mismatchedSettlements++;
  }
  const incompleteFacts = source.incomplete + target.incomplete;
  if (incompleteFacts > 0 || source.facts.size + target.facts.size === 0) {
    blockers.push({ code: "MONEY_UNEXPLAINED", dimension: "money.m03.incomplete", differenceCount: incompleteFacts });
  }
  if (mismatchedSettlements > 0) {
    blockers.push({ code: "MONEY_UNEXPLAINED", dimension: "money.m03.settlements", differenceCount: mismatchedSettlements });
  }
  const composition = m03Composition(target.facts);
  return {
    currencies: [...currencies.keys()].sort().map((currency) => ({
      currency, totals: m03MoneyTotals(currencies.get(currency)!, `money.m03.currency.${currency}`, blockers),
    })),
    groups: [...groups.keys()].sort().map((groupRef) => {
      const amounts = groups.get(groupRef)!;
      return { groupRef, currency: amounts.currency, totals: m03MoneyTotals(amounts, "money.m03.group", blockers) };
    }),
    incompleteFacts,
    mismatchedSettlements,
    duplicateSettlementsIgnored: source.duplicates + target.duplicates,
    ...(composition?.length ? { composition } : {}),
  };
}

type M03MoneyFact = { currency: string; group: string; amounts: LegacyMoneyAmounts; cells?: M03ReconciliationMoneyFact["cells"] };
type M03MoneyGroup = {
  currency: string;
  source: Record<LegacyReconciliationMoneyField, bigint>;
  target: Record<LegacyReconciliationMoneyField, bigint>;
};

/** A composição diz onde reler; não faz parte do fato comparado. */
const comparableM03Fact = (fact: M03MoneyFact | undefined) => fact && { currency: fact.currency, group: fact.group, amounts: fact.amounts };

function indexM03Money(rows: readonly M03ReconciliationMoneyFact[]) {
  const facts = new Map<string, M03MoneyFact>();
  let duplicates = 0;
  let incomplete = 0;
  for (const row of rows) {
    if (!isM03StatementCurrency(row.currency) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month)
      || ![row.obligationKey, row.settlementKey, row.process, row.account, row.beneficiary, row.state]
        .every((part) => typeof part === "string" && part.trim())) {
      incomplete++;
      continue;
    }
    const amounts = normalizeMoneyAmounts(row.amounts);
    if (!amounts) {
      incomplete++;
      continue;
    }
    const key = stableStringify([row.obligationKey, row.settlementKey, row.currency]);
    const group = sha256(stableStringify([row.currency, row.process, row.obligationKey, row.account, row.month, row.beneficiary, row.state]));
    const fact: M03MoneyFact = { currency: row.currency, group, amounts, ...(row.cells ? { cells: row.cells } : {}) };
    const previous = facts.get(key);
    if (previous) {
      if (!isDeepStrictEqual(comparableM03Fact(previous), comparableM03Fact(fact))) {
        throw new LegacyReconciliationError("conflicting_duplicate_settlement", opaqueRef(key));
      }
      duplicates++;
    } else {
      facts.set(key, fact);
    }
  }
  return { facts, duplicates, incomplete };
}

function accumulateM03Money(
  buckets: Map<string, M03MoneyGroup>, key: string, side: "source" | "target", fact: M03MoneyFact,
) {
  let group = buckets.get(key);
  if (!group) {
    const zeroes = { calculated: 0n, charged: 0n, paid: 0n, refunded: 0n, net: 0n, balance: 0n };
    group = { currency: fact.currency, source: { ...zeroes }, target: { ...zeroes } };
    buckets.set(key, group);
  }
  for (const field of LEGACY_RECONCILIATION_MONEY_FIELDS) {
    group[side][field] += BigInt(readMoney(fact.amounts, field));
  }
}

function m03MoneyTotals(amounts: M03MoneyGroup, dimension: string, blockers: LegacyReconciliationBlocker[]) {
  return Object.fromEntries(LEGACY_RECONCILIATION_MONEY_FIELDS.map((field) => {
    const source = amounts.source[field];
    const target = amounts.target[field];
    const differenceCents = (source - target).toString();
    if (differenceCents !== "0") {
      blockers.push({ code: "MONEY_UNEXPLAINED", dimension: `${dimension}.${field}`, differenceCents });
    }
    return [field, { sourceCents: source.toString(), targetCents: target.toString(), differenceCents }];
  })) as M03ReconciliationMoneyReport["currencies"][number]["totals"];
}

function reconcileMoney(
  rows: LegacyReconciliationSnapshot["money"],
  explanationRows: readonly LegacyMoneyExplanation[],
  blockers: LegacyReconciliationBlocker[],
): LegacyReconciliationReport["money"] {
  const uniqueRows = new Map<string, LegacyReconciliationSnapshot["money"][number]>();
  let duplicateSettlementsIgnored = 0;
  for (const row of rows) {
    if (!row.settlementKey) invalid("settlement_key_required");
    const source = normalizeMoneyAmounts(row.source);
    const target = normalizeMoneyAmounts(row.target);
    if (!source || !target) invalid("money_must_be_integer_cents");
    const normalized = { ...row, source, target };
    const previous = uniqueRows.get(row.settlementKey);
    if (previous) {
      if (!isDeepStrictEqual(previous, normalized)) {
        throw new LegacyReconciliationError("conflicting_duplicate_settlement", opaqueRef(row.settlementKey));
      }
      duplicateSettlementsIgnored += 1;
      continue;
    }
    uniqueRows.set(row.settlementKey, normalized);
  }

  const included = [...uniqueRows.values()].filter((row) => row.recordClass !== "test");
  const excludedTestRows = uniqueRows.size - included.length;
  const totals = Object.fromEntries(LEGACY_RECONCILIATION_MONEY_FIELDS.map((field) => {
    const source = sum(included.map((row) => BigInt(readMoney(row.source, field))));
    const target = sum(included.map((row) => BigInt(readMoney(row.target, field))));
    const difference = source - target;
    return [field, { sourceCents: source.toString(), targetCents: target.toString(), differenceCents: difference.toString() }];
  })) as LegacyReconciliationReport["money"]["totals"];

  const groups = new Map<string, { source: bigint; target: bigint; row: LegacyReconciliationSnapshot["money"][number] }>();
  for (const row of included) {
    const key = stableStringify(row.group);
    const current = groups.get(key) ?? { source: 0n, target: 0n, row };
    current.source += BigInt(row.source.paidCents);
    current.target += BigInt(row.target.paidCents);
    groups.set(key, current);
  }
  const grouped = [...groups.values()].map(({ source, target, row }) => ({
    processRef: opaqueRef(row.group.process),
    accountRef: opaqueRef(row.group.account),
    month: /^\d{4}-\d{2}$/.test(row.group.month) ? row.group.month : "invalid",
    beneficiaryRef: opaqueRef(row.group.beneficiary),
    differenceCents: (source - target).toString(),
  })).sort((a, b) => stableStringify(a).localeCompare(stableStringify(b)));
  const explanations = reconcileMoneyExplanations(explanationRows, totals);
  const explainedFields = new Set(explanations.map((explanation) => explanation.field));
  const unexplainedFields = LEGACY_RECONCILIATION_MONEY_FIELDS.filter(
    (field) => totals[field].differenceCents !== "0" && !explainedFields.has(field),
  );
  for (const field of unexplainedFields) {
    blockers.push({ code: "MONEY_UNEXPLAINED", dimension: `money.${field}`, differenceCents: totals[field].differenceCents });
  }
  const unexplained = sum(unexplainedFields.map((field) => abs(BigInt(totals[field].differenceCents))));
  return {
    totals,
    groups: grouped,
    explanations,
    unexplainedDifferenceCents: unexplained.toString(),
    uniqueSettlements: uniqueRows.size,
    duplicateSettlementsIgnored,
    excludedTestRows,
  };
}

function reconcileMoneyExplanations(
  rows: readonly LegacyMoneyExplanation[],
  totals: LegacyReconciliationReport["money"]["totals"],
): LegacyReconciliationReport["money"]["explanations"] {
  const seen = new Set<LegacyReconciliationMoneyField>();
  return rows.map((row) => {
    if (!LEGACY_RECONCILIATION_MONEY_FIELDS.includes(row.field)) invalid("explanation_field_invalid");
    if (seen.has(row.field)) invalid("duplicate_explanation_field");
    seen.add(row.field);
    const originalDifference = requireCents(row.originalDifferenceCents);
    const justification = typeof row.justification === "string" ? row.justification.trim() : "";
    if (!justification || justification.length > 500) invalid("explanation_justification_required");
    if (typeof row.acceptedBy !== "string" || !row.acceptedBy.trim() || row.acceptedBy.length > 200) invalid("explanation_acceptance_required");
    const difference = totals[row.field].differenceCents;
    if (difference === "0") invalid("explanation_without_difference");
    if (originalDifference !== BigInt(difference)) invalid("explanation_value_mismatch");
    return {
      field: row.field,
      differenceCents: difference,
      justification,
      acceptedByRef: opaqueRef(row.acceptedBy),
    };
  }).sort((a, b) => a.field.localeCompare(b.field));
}

function reconcileFiscal(
  rows: LegacyReconciliationSnapshot["fiscal"],
  blockers: LegacyReconciliationBlocker[],
): LegacyReconciliationReport["fiscal"] {
  const seen = new Set<string>();
  const groups = new Map<string, { type: string; series: string; status: string; sourceCount: number; targetCount: number }>();
  for (const row of rows) {
    if (seen.has(row.documentKey)) invalid("duplicate_fiscal_document");
    seen.add(row.documentKey);
    for (const value of [row.sourceCount, row.targetCount]) if (!Number.isSafeInteger(value) || value < 0) invalid("invalid_fiscal_count");
    for (const code of [row.type, row.series, row.status]) assertCode(code, "fiscal_group");
    const key = `${row.type}\u001f${row.series}\u001f${row.status}`;
    const group = groups.get(key) ?? { type: row.type, series: row.series, status: row.status, sourceCount: 0, targetCount: 0 };
    group.sourceCount += row.sourceCount;
    group.targetCount += row.targetCount;
    groups.set(key, group);
  }
  const result = [...groups.values()].map((group) => ({ ...group, differenceCount: group.sourceCount - group.targetCount }))
    .sort((a, b) => `${a.type}\u001f${a.series}\u001f${a.status}`.localeCompare(`${b.type}\u001f${b.series}\u001f${b.status}`));
  const differenceCount = result.reduce((total, group) => total + Math.abs(group.differenceCount), 0);
  if (differenceCount !== 0) blockers.push({ code: "FISCAL_UNEXPLAINED", dimension: "fiscal", differenceCount });
  return { groups: result, differenceCount };
}

function reconcileMedia(
  rows: LegacyReconciliationSnapshot["media"],
  blockers: LegacyReconciliationBlocker[],
): LegacyReconciliationReport["media"] {
  const references = unique(rows.map((row) => row.referenceKey), "media_reference");
  const objects = rows.filter((row) => row.objectPresent).length;
  const missing = rows.length - objects;
  const requiredMissing = rows.filter((row) => row.requiredForCutover && !row.objectPresent).length;
  if (requiredMissing !== 0) blockers.push({ code: "MEDIA_REQUIRED_MISSING", dimension: "media", differenceCount: requiredMissing });
  return { references: references.size, objects, missing, requiredMissing };
}

function reconcileParity(
  rows: LegacyReconciliationSnapshot["parity"],
  blockers: LegacyReconciliationBlocker[],
): LegacyReconciliationReport["parity"] {
  const seen = new Set<string>();
  return [...rows].sort((a, b) => a.reportCode.localeCompare(b.reportCode)).map(({ cells, ...row }) => {
    assertCode(row.reportCode, "report_code");
    if (seen.has(row.reportCode)) invalid("duplicate_report_code");
    seen.add(row.reportCode);
    const source = requireCents(row.sourceCents);
    const target = requireCents(row.targetCents);
    const difference = source - target;
    if (difference !== 0n) blockers.push({ code: "PARITY_UNEXPLAINED", dimension: `parity.${row.reportCode}`, differenceCents: difference.toString() });
    return {
      ...row, sourceCents: source.toString(), targetCents: target.toString(), differenceCents: difference.toString(),
      ...(cells ? { cells: cells.map(legacyCellRef).sort() } : {}),
    };
  });
}

function readMoney(amounts: LegacyMoneyAmounts, field: LegacyReconciliationMoneyField): string {
  return amounts[`${field}Cents` as keyof LegacyMoneyAmounts];
}

function normalizeMoneyAmounts(amounts: LegacyMoneyAmounts): LegacyMoneyAmounts | undefined {
  const normalized = { ...amounts };
  for (const field of LEGACY_RECONCILIATION_MONEY_FIELDS) {
    const key = `${field}Cents` as const;
    const cents = parseCents(normalized[key]);
    if (cents === undefined) return undefined;
    normalized[key] = cents.toString();
  }
  return normalized;
}

function parseCents(value: unknown, sign: "signed" | "unsigned" = "signed"): bigint | undefined {
  const pattern = sign === "signed" ? /^-?[0-9]+$/ : /^[0-9]+$/;
  if (typeof value !== "string" || !pattern.test(value)) return undefined;
  return BigInt(value);
}

function requireCents(value: unknown): bigint {
  const cents = parseCents(value);
  if (cents === undefined) invalid("money_must_be_integer_cents");
  return cents;
}

function assertUuid(value: string, field: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) invalid(`${field}_invalid`);
}

function assertCode(value: string, field: string): void {
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(value)) invalid(`${field}_invalid`);
}

function unique(values: readonly string[], field: string): Set<string> {
  const set = new Set(values);
  if (set.size !== values.length) invalid(`duplicate_${field}`);
  return set;
}

function invalid(detail: string): never {
  throw new LegacyReconciliationError("invalid_reconciliation_input", detail);
}

function opaqueRef(value: string): string {
  return `sha256:${sha256(value).slice(0, 24)}`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sum(values: readonly bigint[]): bigint {
  return values.reduce((total, value) => total + value, 0n);
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}


export type M04CensusObservation = {
  readonly sourceSystem: string;
  readonly sourceKey: string;
  readonly value: string | null;
  readonly destination: string;
};

export type M04CensusEvidence = {
  readonly itemId: string;
  readonly observations: readonly M04CensusObservation[];
};

export type M04CensusSnapshot = {
  readonly inventory: readonly LegacyM04InventoryRow[];
  readonly entries: Parameters<typeof compileLegacyM04EntryPlan>[0];
  readonly source: readonly M04CensusEvidence[];
  readonly target: readonly M04CensusEvidence[];
  readonly retentions?: readonly { readonly reason: string; readonly count: number }[];
  readonly archiveIntegritySha256?: string;
};

/** Reconcilia leituras independentes e retorna somente o inventário público e seus deltas. */
export function reconcileM04Fields(snapshot: M04CensusSnapshot) {
  const columnPlan = compileLegacyM04ColumnPlan(snapshot.inventory);
  const entryPlan = compileLegacyM04EntryPlan(snapshot.entries);
  const ids = new Set([...columnPlan.map(({ itemId }) => itemId), ...entryPlan.map(({ id }) => id)]);
  const source = indexM04Census(snapshot.source, ids);
  const target = indexM04Census(snapshot.target, ids);

  const compare = (itemId: string, destination: string) => {
    const left = source.get(itemId);
    const right = target.get(itemId);
    const origins = new Set([...(left?.keys() ?? []), ...(right?.keys() ?? [])]);
    let differences = 0;
    for (const origin of origins) {
      const expected = left?.get(origin);
      const actual = right?.get(origin);
      if (!expected || !actual || expected.value !== actual.value || expected.destination !== actual.destination) {
        differences++;
      }
    }
    const sourceCount = left?.size ?? 0;
    const targetCount = right?.size ?? 0;
    const result = {
      itemId, destination, sourceCount, targetCount, countDifference: targetCount - sourceCount,
      missingEvidence: !left || !right, differences,
    };
    return { ...result, integritySha256: legacyReconciliationIntegrity(result) };
  };

  const fields = columnPlan.map(({ itemId, targetModel }) => compare(itemId, targetModel));
  const entries = entryPlan.map(({ id, description }) => compare(id, description));
  const status = snapshot.retentions?.length || [...fields, ...entries].some(({ missingEvidence, differences }) => missingEvidence || differences > 0)
    ? "blocked" : "ready";
  const report = {
    version: "m04_census_parity@1", status, fields, entries,
    ...(snapshot.retentions?.length ? { retentions: snapshot.retentions.map(({ reason, count }) => ({ reason, count })) } : {}),
    ...(snapshot.archiveIntegritySha256 ? { archiveIntegritySha256: snapshot.archiveIntegritySha256 } : {}),
  };
  return { ...report, integritySha256: legacyReconciliationIntegrity(report) };
}

function indexM04Census(items: readonly M04CensusEvidence[], ids: ReadonlySet<string>) {
  const result = new Map<string, Map<string, M04CensusObservation>>();
  for (const { itemId, observations } of items) {
    if (!ids.has(itemId)) invalid("m04_census_unknown_item");
    if (result.has(itemId)) invalid("m04_census_duplicate_item");

    const indexed = new Map<string, M04CensusObservation>();
    for (const observation of observations) {
      const { sourceSystem, sourceKey, value, destination } = observation;
      if (typeof sourceSystem !== "string" || !sourceSystem.trim() || typeof sourceKey !== "string" ||
        !sourceKey.trim() || typeof destination !== "string" ||
        !destination.trim() || (value !== null && typeof value !== "string")) invalid("m04_census_invalid_observation");
      const identity = JSON.stringify([sourceSystem, sourceKey]);
      if (indexed.has(identity)) invalid("m04_census_duplicate_origin");
      indexed.set(identity, observation);
    }
    result.set(itemId, indexed);
  }
  return result;
}

export type M04ReconciliationSnapshot = M04CensusSnapshot & {
  readonly incompleteBatch?: boolean;
  readonly allocation?: ReturnType<typeof import("./importers/m04.import.js").reconcileM04MoneyAllocation>;
  readonly accounts?: import("./importers/m04.import.js").M04AccountDestinations;
  readonly money: {
    readonly source: readonly M04ReconciliationMoneyEffect[];
    readonly target: readonly M04ReconciliationMoneyEffect[];
  };
};

export function reconcileM04Report(snapshot: M04ReconciliationSnapshot) {
  const census = reconcileM04Fields(snapshot);
  const compared = reconcileM04Money(snapshot.money.source, snapshot.money.target);
  const allocation = snapshot.allocation;
  const allocated = allocation ? {
    ...compared, allocation,
    ...(allocation.unexplained ? {
      status: "blocked" as const, blockers: [...compared.blockers, "M04_MONEY_ALLOCATION_UNEXPLAINED"],
    } : {}),
    integritySha256: legacyReconciliationIntegrity([compared.integritySha256, allocation]),
  } : compared;
  const { accounts } = snapshot;
  const money = accounts ? {
    ...allocated, accounts,
    ...(accounts.balanced ? {} : {
      status: "blocked" as const, blockers: [...allocated.blockers, "M04_ACCOUNT_DESTINATION_UNBALANCED"],
    }),
    integritySha256: legacyReconciliationIntegrity([allocated.integritySha256, accounts]),
  } : allocated;
  const status = !snapshot.incompleteBatch && census.status === "ready" && money.status === "ready" ? "ready" : "blocked";
  const report = { version: LEGACY_RECONCILIATION_M04_VERSION, status, census, money } as const;
  return { ...report, integritySha256: legacyReconciliationIntegrity(report) };
}
