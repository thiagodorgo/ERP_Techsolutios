import { createHash } from "node:crypto";

import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import {
  FINANCIAL_CUTOVER_CONTRACT_VERSION,
  FINANCIAL_CUTOVER_EVIDENCE_SECTIONS,
  FINANCIAL_CUTOVER_MONEY_FIELDS,
  FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS,
  FINANCIAL_CUTOVER_REQUIRED_MODULES,
  FINANCIAL_CUTOVER_SIGNOFF_AREAS,
  FINANCIAL_CUTOVER_STATES,
  FINANCIAL_CUTOVER_UNPROVEN,
  financialCutoverContextSchema,
  financialCutoverEvidenceSchema,
  financialCutoverPublicReportSchema,
  type FinancialCutoverBlockerCode,
  type FinancialCutoverContext,
  type FinancialCutoverEvidence,
  type FinancialCutoverMoneyAcceptance,
  type FinancialCutoverMoneyField,
  type FinancialCutoverPublicReport,
  type FinancialCutoverState,
} from "./financial-cutover.types.js";
import type { LegacyReconciliationReport } from "./reconciliation.types.js";
import { blocksOpening, unreadableAfterOpening } from "./rollback-readability.js";

/** Meia-noite de 22/12/2026 em São Paulo. */
const FINAL_MEDIA_FLOOR_MS = Date.parse("2026-12-22T03:00:00.000Z");
/** Pico medido no piloto mais 50% (decisão do dono, ambiente dos ensaios). */
const MINIMUM_CAPACITY_PERCENT = 150;

type MoneyCoordinates = Pick<
  FinancialCutoverMoneyAcceptance,
  "field" | "recordClass" | "process" | "account" | "month" | "beneficiaryRef"
>;
type ComputedGroup = { readonly source: bigint; readonly target: bigint };

/**
 * Fatos lidos da entrada. Ler uma seção inválida, ou o relatório que o motor recusou, lança: a
 * condição que dependia dela fica sem prova. Nenhum valor padrão substitui o que faltou.
 */
export type FinancialCutoverFacts = {
  readonly evidence: FinancialCutoverEvidence;
  readonly context: FinancialCutoverContext;
  readonly report: LegacyReconciliationReport;
  /** Entrada inteira conferida: nenhuma seção falta, sobra ou está malformada. */
  readonly evidenceIsClosed: boolean;
};

type FinancialCutoverCondition = {
  readonly id: string;
  readonly code: FinancialCutoverBlockerCode;
  readonly state: FinancialCutoverState;
  readonly proves: (facts: FinancialCutoverFacts) => boolean;
};

const identity = (...parts: readonly string[]): string => JSON.stringify(parts);
const isUnique = (keys: readonly string[]): boolean => new Set(keys).size === keys.length;

/** Mesmo conjunto nos dois sentidos, sem repetição em nenhum dos lados. */
function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  const expected = new Set(right);
  return isUnique(left) && isUnique(right) && left.length === right.length && left.every((key) => expected.has(key));
}

const moneyKey = (at: MoneyCoordinates): string =>
  identity(at.field, at.recordClass, at.process, at.account, at.month, at.beneficiaryRef);

/** Assentamentos que entram nas somas do motor. */
function countedSettlements({ evidence }: FinancialCutoverFacts) {
  return evidence.snapshot.money.filter((row) => row.recordClass !== "test");
}

/** Os seis campos de cada grupo, somados direto do retrato. O total geral nunca compensa grupos. */
function computeMoneyGroups(facts: FinancialCutoverFacts): Map<string, ComputedGroup> {
  const groups = new Map<string, ComputedGroup>();
  for (const { group, recordClass, source, target } of facts.evidence.snapshot.money) {
    if (recordClass === "test") continue;
    for (const field of FINANCIAL_CUTOVER_MONEY_FIELDS) {
      const { beneficiary: beneficiaryRef, ...coordinates } = group;
      const key = moneyKey({ ...coordinates, beneficiaryRef, field, recordClass });
      const current = groups.get(key) ?? { source: 0n, target: 0n };
      groups.set(key, {
        source: current.source + centsOf(source, field),
        target: current.target + centsOf(target, field),
      });
    }
  }
  return groups;
}

function centsOf(amounts: FinancialCutoverEvidence["snapshot"]["money"][number]["source"], field: FinancialCutoverMoneyField): bigint {
  return BigInt(amounts[`${field}Cents`]);
}

/** Aceites cuja autoria vale: designado, habilitado, independente, do mesmo lote e anterior ao início. */
function verifiedMoneyAcceptances({ evidence }: FinancialCutoverFacts): Map<string, bigint> {
  const witness = evidence.reconciliationWitness;
  const attemptStartedAtMs = witness.attemptStartedAtMs;
  const groupRefs = new Map(evidence.moneyGroups.map((group) => [moneyKey(group), group.groupRef]));
  const verified = new Map<string, bigint>();
  for (const approval of evidence.moneyAcceptances) {
    const acceptedAtMs = approval.acceptedAtMs;
    const signerDesignated = witness.financeDesigneeId === approval.actorId;
    const signerPermitted = witness.canAcceptFinancialDifferenceAtAct;
    const signerEligible = signerDesignated && signerPermitted;
    const signerIsIndependent = approval.actorId !== witness.executorId;
    const signerIsAuthor = approval.acceptedByRef === approval.actorId;
    const acceptedBeforeStart = acceptedAtMs < attemptStartedAtMs;
    const sameAttempt = approval.batchId === witness.batchId && approval.head === evidence.approvedHead;
    const sameGroup = groupRefs.get(moneyKey(approval)) === approval.groupRef;
    if (signerEligible && signerIsIndependent && signerIsAuthor && acceptedBeforeStart && sameAttempt && sameGroup) {
      verified.set(moneyKey(approval), BigInt(approval.differenceCents));
    }
  }
  return verified;
}

/** Cada grupo com diferença tem exatamente um aceite, do mesmo valor com sinal; aceite sem diferença reprova. */
function everyDifferenceIsAccepted(facts: FinancialCutoverFacts): boolean {
  const accepted = verifiedMoneyAcceptances(facts);
  const differences = [...computeMoneyGroups(facts)].filter(([, group]) => group.source !== group.target);
  return (
    sameKeys(facts.evidence.moneyAcceptances.map(moneyKey), differences.map(([key]) => key)) &&
    differences.every(([key, group]) => accepted.get(key) === group.source - group.target)
  );
}

/** A apuração dos dois lados cobre todos os grupos do retrato e repete cada centavo deles. */
function groupsMatchSnapshot(facts: FinancialCutoverFacts): boolean {
  const computed = computeMoneyGroups(facts);
  const rows = facts.evidence.moneyGroups;
  const placeOf = (row: (typeof rows)[number]) =>
    identity(row.recordClass, row.process, row.account, row.month, row.beneficiaryRef);
  const places = new Set(rows.map(placeOf));
  const references = new Set(rows.map((row) => row.groupRef));
  const pairs = new Set(rows.map((row) => identity(row.groupRef, placeOf(row))));
  return (
    computed.size > 0 &&
    sameKeys(rows.map(moneyKey), [...computed.keys()]) &&
    places.size === pairs.size &&
    references.size === pairs.size &&
    rows.every((row) => {
      const group = computed.get(moneyKey(row));
      return (
        group !== undefined &&
        BigInt(row.sourceCents) === group.source &&
        BigInt(row.targetCents) === group.target &&
        BigInt(row.differenceCents) === group.source - group.target
      );
    })
  );
}

/** Refaz os dois totais do relatório pelos grupos que ele soma; diferença só passa com aceite do próprio grupo. */
function parityIsReproduced(facts: FinancialCutoverFacts): boolean {
  const { evidence, report } = facts;
  const computed = computeMoneyGroups(facts);
  const accepted = verifiedMoneyAcceptances(facts);
  const compositions = new Map(evidence.parityCompositions.map((row) => [row.reportCode, row.contributions]));
  if (!sameKeys(evidence.parityCompositions.map((row) => row.reportCode), report.parity.map((row) => row.reportCode))) return false;
  return report.parity.every((reportRow) => {
    const contributions = compositions.get(reportRow.reportCode)!;
    let source = 0n;
    let target = 0n;
    for (const row of contributions) {
      const group = computed.get(moneyKey(row));
      if (!group) return false;
      const contribution = { deltaCents: BigInt(row.differenceCents) };
      const signedMatch = contribution.deltaCents === group.source - group.target;
      const covered = contribution.deltaCents === 0n || accepted.get(moneyKey(row)) === contribution.deltaCents;
      if (!signedMatch || !covered) return false;
      source += row.negative ? -group.source : group.source;
      target += row.negative ? -group.target : group.target;
    }
    return (
      isUnique(contributions.map(moneyKey)) &&
      source === BigInt(reportRow.sourceCents) &&
      target === BigInt(reportRow.targetCents)
    );
  });
}

/** Cada chave do retrato está em exatamente um destino; o motor já provou que os três destinos dele fecham a origem. */
function partitionIsExact({ evidence, report }: FinancialCutoverFacts): boolean {
  const { tables } = evidence.destinations;
  const snapshotTables = new Map(evidence.snapshot.tables.map((table) => [table.sourceTable, table]));
  return (
    tables.length > 0 &&
    report.counts.missingKeys === 0 &&
    report.counts.unexpectedKeys === 0 &&
    sameKeys(tables.map((table) => table.sourceTable), evidence.approvedInventory.sourceTables) &&
    sameKeys(tables.map((table) => table.sourceTable), [...snapshotTables.keys()]) &&
    tables.every((table) => {
      const origin = snapshotTables.get(table.sourceTable)!;
      const destinations = [...table.workKeys, ...table.historyKeys, ...table.holdKeys, ...table.structureOnlyKeys];
      return (
        sameKeys(destinations, table.sourceKeys) &&
        sameKeys([...table.workKeys, ...table.historyKeys], origin.preservedKeys) &&
        sameKeys(table.holdKeys, origin.heldKeys) &&
        sameKeys(table.structureOnlyKeys, origin.structureOnlyKeys)
      );
    })
  );
}

const screenKey = (cell: { category: string; screen: string; action: string }): string =>
  identity(cell.category, cell.screen, cell.action);
const chargeKey = (charge: { obligationKey: string; instrumentKey: string }): string =>
  identity(charge.obligationKey, charge.instrumentKey);
const showsAppearance = (appearance: "A" | "B" | "C") => ({ evidence }: FinancialCutoverFacts): boolean =>
  evidence.screenMatrix.every((cell) => cell.appearances.filter((shown) => shown === appearance).length === 1);

const KNOWN_RAW_BLOCKERS: ReadonlySet<string> = new Set([
  "MONEY_UNEXPLAINED", "COUNT_UNEXPLAINED", "FISCAL_UNEXPLAINED", "PARITY_UNEXPLAINED", "MEDIA_REQUIRED_MISSING", "GEOGRAPHY_FIELD_MISMATCH",
]);
const hasNoRawBlocker = (code: LegacyReconciliationReport["blockers"][number]["code"]) => ({ report }: FinancialCutoverFacts): boolean =>
  report.blockers.every((blocker) => blocker.code !== code);

/**
 * Lista fechada do que precisa estar provado. `ready` exige todas; o que não se prova bloqueia com o
 * código da própria condição. Uma regra nova entra aqui, nunca como exceção no avaliador.
 */
export const FINANCIAL_CUTOVER_CONDITIONS = [
  // Execução e entrada
  { id: "run-context", code: "RUN_CONTEXT", state: "reconciliation",
    proves: ({ context }) => financialCutoverContextSchema.safeParse(context).success },
  { id: "evidence-closed", code: "EVIDENCE_SHAPE", state: "reconciliation",
    proves: ({ evidenceIsClosed }) => evidenceIsClosed },

  // Reconciliação do motor M14
  { id: "witness-matches", code: "RECONCILIATION_WITNESS", state: "reconciliation",
    proves: ({ evidence: { reconciliationWitness: witness }, report }) =>
      report.integritySha256 === witness.integritySha256 && report.batchId === witness.batchId },
  { id: "witness-fresh", code: "RECONCILIATION_STALE", state: "reconciliation",
    proves: ({ evidence: { reconciliationWitness: attempt } }) => {
      const { attemptStartedAtMs, generatedAtMs, readCompletedAtMs } = attempt;
      const resultIsFresh = generatedAtMs >= attemptStartedAtMs;
      const withinReadBound = generatedAtMs <= readCompletedAtMs;
      const preparationSucceeded = attempt.generateOutcome === "committed";
      return resultIsFresh && withinReadBound && preparationSucceeded;
    } },
  { id: "raw-blockers-known", code: "CUTOVER_RAW_UNKNOWN", state: "reconciliation",
    proves: ({ report }) => report.blockers.every((blocker) => KNOWN_RAW_BLOCKERS.has(blocker.code)) },
  { id: "counts-closed", code: "CUTOVER_COUNT", state: "reconciliation", proves: hasNoRawBlocker("COUNT_UNEXPLAINED") },
  { id: "geography-closed", code: "CUTOVER_GEOGRAPHY", state: "reconciliation", proves: hasNoRawBlocker("GEOGRAPHY_FIELD_MISMATCH") },
  { id: "fiscal-inventory", code: "FISCAL_INVENTORY", state: "reconciliation",
    proves: ({ evidence }) =>
      sameKeys(evidence.snapshot.fiscal.map((row) => row.documentKey), evidence.approvedInventory.fiscalDocuments) },
  { id: "fiscal-closed", code: "CUTOVER_FISCAL", state: "reconciliation",
    proves: ({ report }) => report.fiscal.differenceCount === 0 },
  { id: "parity-inventory", code: "PARITY_INVENTORY", state: "reconciliation",
    proves: ({ evidence }) =>
      evidence.snapshot.parity.length > 0 &&
      sameKeys(evidence.snapshot.parity.map((row) => row.reportCode), evidence.approvedInventory.parityReports) },
  { id: "parity-reproduced", code: "CUTOVER_PARITY", state: "reconciliation", proves: parityIsReproduced },
  // Aberta com algo que a volta não relê, a organização nasceria sem saída. A lista é a mesma que a volta usa.
  { id: "return-can-reread", code: "ROLLBACK_UNREADABLE", state: "reconciliation",
    proves: ({ report }) => !unreadableAfterOpening(report).some(blocksOpening) },
  { id: "media-inventory", code: "MEDIA_INVENTORY", state: "reconciliation",
    proves: ({ evidence }) =>
      sameKeys(evidence.snapshot.media.map((row) => row.referenceKey), evidence.approvedInventory.mediaReferences) },
  { id: "media-requested", code: "MEDIA_REQUEST", state: "reconciliation",
    proves: ({ evidence }) =>
      sameKeys(
        evidence.mediaRequests.map((row) => row.referenceKey),
        evidence.snapshot.media.filter((row) => !row.objectPresent).map((row) => row.referenceKey),
      ) },
  { id: "media-present", code: "CUTOVER_MEDIA", state: "reconciliation",
    proves: ({ evidence, report }) => report.media.requiredMissing === 0 || evidence.mode === "rehearsal1" },

  // Destinos e acervo
  { id: "partition-exact", code: "DESTINATION_PARTITION", state: "destinations", proves: partitionIsExact },
  { id: "archive-covered", code: "ARCHIVE_COVERAGE", state: "destinations",
    proves: ({ evidence }) => {
      const originals = evidence.snapshot.tables.flatMap((table) =>
        [...table.preservedKeys, ...table.heldKeys].map((key) => identity(table.sourceTable, key)));
      const { archive } = evidence.destinations;
      return (
        archive.length > 0 &&
        sameKeys(archive.map((entry) => identity(entry.sourceTable, entry.sourceKey)), originals) &&
        archive.every((entry) => entry.verified)
      );
    } },

  // Espera
  { id: "holds-accounted", code: "HOLD_ACCOUNTABILITY", state: "holds",
    proves: ({ evidence }) =>
      isUnique(evidence.holds.map((hold) => hold.reference)) &&
      sameKeys(
        evidence.holds.map((hold) => identity(hold.sourceTable, hold.sourceKey)),
        evidence.snapshot.tables.flatMap((table) => table.heldKeys.map((key) => identity(table.sourceTable, key))),
      ) },
  { id: "holds-do-not-block", code: "HOLD_BLOCKS_CUTOVER", state: "holds",
    proves: ({ evidence }) => evidence.holds.every((hold) => !hold.blocksCutover) },

  // Dinheiro
  { id: "money-groups-match", code: "GROUP_ATTRIBUTION", state: "money", proves: groupsMatchSnapshot },
  { id: "money-differences-accepted", code: "MONEY_ACCEPTANCE", state: "money", proves: everyDifferenceIsAccepted },
  { id: "money-explained-in-engine", code: "MONEY_ACCEPTANCE", state: "money", proves: hasNoRawBlocker("MONEY_UNEXPLAINED") },
  { id: "settlements-not-repeated", code: "SETTLEMENT_COLLISION", state: "money",
    proves: ({ report }) =>
      report.money.duplicateSettlementsIgnored === 0 && (report.money.m03?.duplicateSettlementsIgnored ?? 0) === 0 },
  { id: "effects-single", code: "MULTIPLE_EFFECTS", state: "money",
    proves: ({ evidence }) =>
      isUnique(evidence.financialEffects.map((effect) => effect.settlementKey)) &&
      evidence.financialEffects.every((effect) => effect.titleCount === 1 && effect.entryCount === 1) },
  { id: "effects-cover-paid", code: "EFFECT_INVENTORY", state: "money",
    proves: (facts) =>
      sameKeys(
        [...new Set(facts.evidence.financialEffects.map((effect) => effect.settlementKey))],
        countedSettlements(facts)
          .filter((row) => centsOf(row.source, "paid") !== 0n || centsOf(row.target, "paid") !== 0n)
          .map((row) => row.settlementKey),
      ) },
  { id: "payout-single", code: "DUPLICATE_PAYOUT", state: "money",
    proves: ({ evidence }) => evidence.financialEffects.every((pair) => pair.payoutSetCount === 1) },

  // Cobrança antiga (D11/Q16)
  { id: "charge-inventory", code: "CHARGE_INVENTORY", state: "money",
    proves: ({ evidence }) =>
      sameKeys(evidence.openChargesAtCutover.map(chargeKey), evidence.approvedInventory.openCharges.map(chargeKey)) },
  { id: "charge-risk-listed", code: "CUTOVER_CHARGE_RISK", state: "money",
    proves: ({ evidence }) =>
      evidence.openChargesAtCutover.every((charge) => charge.cancelOutcome === "CONFIRMED" || charge.riskListed) },
  { id: "charge-cancel-witnessed", code: "CUTOVER_CANCEL_EVIDENCE", state: "money",
    proves: ({ evidence }) => evidence.openChargesAtCutover.every((charge) => charge.cancelEvidenceRef.trim() !== "") },
  { id: "charge-reissued-once", code: "CUTOVER_REISSUE", state: "money",
    proves: ({ evidence }) =>
      evidence.openChargesAtCutover.every((charge) => {
        const balanceOpen = !charge.canceled && BigInt(charge.balanceCents) !== 0n;
        const cancelConfirmed = charge.cancelOutcome === "CONFIRMED";
        const requiresReissue = balanceOpen && cancelConfirmed;
        return !cancelConfirmed || charge.reissueLinked === requiresReissue;
      }) },
  { id: "charge-statement-covered", code: "CUTOVER_STATEMENT", state: "money",
    proves: ({ evidence }) =>
      evidence.openChargesAtCutover.every(
        (charge) => charge.canceled || BigInt(charge.balanceCents) === 0n || charge.dailyStatementCovered,
      ) },

  // Aceites dos módulos e das áreas
  { id: "acceptance-inventory", code: "ACCEPTANCE_INVENTORY", state: "acceptances",
    proves: ({ evidence: { acceptances, approvedInventory } }) => {
      const capability = (row: { module: string; capabilityId: string }) => identity(row.module, row.capabilityId);
      const modules = new Set(acceptances.map((row) => row.module));
      return (
        isUnique(acceptances.map((row) => row.id)) &&
        sameKeys(acceptances.map(capability), approvedInventory.acceptances.map(capability)) &&
        FINANCIAL_CUTOVER_REQUIRED_MODULES.every((required) => modules.has(required))
      );
    } },
  { id: "acceptances-at-head", code: "ACCEPTANCE_HEAD", state: "acceptances",
    proves: ({ evidence }) =>
      evidence.acceptances.length > 0 &&
      evidence.acceptances.every(
        (acceptance) => acceptance.status === "passed" && acceptance.head === evidence.approvedHead,
      ) },
  { id: "areas-signed", code: "AREA_SIGNOFF", state: "acceptances",
    proves: ({ evidence, context }) => {
      // O ensaio 1 não habilita abertura; as assinaturas são do pacote final.
      if (evidence.mode === "rehearsal1") return true;
      const { areaSignoffs, reconciliationWitness: witness } = evidence;
      const lastRehearsalEnd = Math.max(...evidence.rehearsals.map((rehearsal) => Date.parse(rehearsal.endedAt)));
      const consolidation = areaSignoffs.find((row) => row.area === "group_admin");
      const areas = areaSignoffs.filter((row) => row !== consolidation);
      return (
        consolidation !== undefined &&
        sameKeys(areaSignoffs.map((row) => row.area), FINANCIAL_CUTOVER_SIGNOFF_AREAS) &&
        areaSignoffs.every(
          (row) =>
            row.ownerRef !== witness.executorId &&
            Date.parse(row.acceptedAt) >= lastRehearsalEnd &&
            Date.parse(row.acceptedAt) <= Date.parse(context.utcAt),
        ) &&
        areas.every(
          (row) =>
            row.ownerRef !== consolidation.ownerRef &&
            Date.parse(row.acceptedAt) <= Date.parse(consolidation.acceptedAt) &&
            (row.area !== "finance" || row.ownerRef === witness.financeDesigneeId),
        )
      );
    } },

  // Gateway antigo e rotas de escrita financeira
  { id: "gateway-credential-removed", code: "OLD_GATEWAY_ACTIVE", state: "gateway",
    proves: ({ evidence }) => evidence.gatewayProbe.credentialRemoved },
  { id: "gateway-not-called", code: "IMPORTER_GATEWAY_CALL", state: "gateway",
    proves: ({ evidence }) => evidence.gatewayProbe.importerOldGatewayCalls === 0 },
  { id: "route-inventory", code: "ROUTE_INVENTORY", state: "money",
    proves: ({ evidence }) =>
      evidence.routeAtomicity.length > 0 &&
      sameKeys(evidence.routeAtomicity.map((row) => row.route), evidence.approvedInventory.routes) },
  { id: "routes-atomic", code: "ROUTE_ATOMICITY", state: "money",
    proves: ({ evidence }) => evidence.routeAtomicity.every((route) => route.beforeSha256 === route.afterSha256) },

  // Telas e impressos
  { id: "screen-inventory", code: "SCREEN_INVENTORY", state: "screens",
    proves: ({ evidence }) =>
      evidence.screenMatrix.length > 0 &&
      sameKeys(evidence.screenMatrix.map(screenKey), evidence.approvedInventory.screens.map(screenKey)) },
  { id: "screens-proved", code: "SCREEN_EVIDENCE", state: "screens",
    proves: ({ evidence }) =>
      evidence.screenMatrix.every((cell) => cell.serverProved && cell.uiProved && cell.respectsActorAccessUnit) },
  { id: "appearance-a", code: "APPEARANCE_A", state: "screens", proves: showsAppearance("A") },
  { id: "appearance-b", code: "APPEARANCE_B", state: "screens", proves: showsAppearance("B") },
  { id: "appearance-c", code: "APPEARANCE_C", state: "screens", proves: showsAppearance("C") },
  { id: "print-inventory", code: "PRINT_INVENTORY", state: "prints",
    proves: ({ evidence }) =>
      evidence.printParity.length > 0 &&
      sameKeys(evidence.printParity.map((print) => print.document), evidence.approvedInventory.prints) },
  { id: "prints-match", code: "PRINT_ORDER", state: "prints",
    proves: ({ evidence }) =>
      evidence.printParity.every(
        (print) =>
          identity(...print.fields) === identity(...print.legacyFields) && print.titlesAndFixedTextsMatch && print.layoutMatch,
      ) },

  // Ensaios
  { id: "rehearsal-count", code: "REHEARSAL_COUNT", state: "rehearsals",
    proves: ({ evidence: { mode, rehearsals } }) => (mode === "final" ? rehearsals.length >= 2 : rehearsals.length === 1) },
  { id: "rehearsals-distinct", code: "REHEARSAL_DISTINCT", state: "rehearsals",
    proves: ({ evidence: { rehearsals } }) =>
      isUnique(rehearsals.map((rehearsal) => rehearsal.id)) && isUnique(rehearsals.map((rehearsal) => rehearsal.environment)) },
  { id: "rehearsals-ordered", code: "REHEARSAL_ORDER", state: "rehearsals",
    proves: ({ evidence: { rehearsals } }) =>
      rehearsals.every(
        (rehearsal, index) =>
          Date.parse(rehearsal.startedAt) < Date.parse(rehearsal.endedAt) &&
          (index === 0 || Date.parse(rehearsals[index - 1]!.endedAt) <= Date.parse(rehearsal.startedAt)),
      ) },
  { id: "rehearsals-timed", code: "REHEARSAL_TIMING", state: "rehearsals",
    proves: ({ evidence: { rehearsals }, context }) =>
      rehearsals.every(
        (rehearsal, index) =>
          (index === 0 || Date.parse(rehearsal.startedAt) >= FINAL_MEDIA_FLOOR_MS) &&
          Date.parse(rehearsal.endedAt) <= Date.parse(context.utcAt),
      ) },
  { id: "rehearsal-capacity", code: "REHEARSAL_CAPACITY", state: "rehearsals",
    proves: ({ evidence }) => evidence.rehearsals.every((rehearsal) => rehearsal.capacityPercent >= MINIMUM_CAPACITY_PERCENT) },
  { id: "rehearsal-frozen", code: "FREEZE_UNCONFIRMED", state: "rehearsals",
    proves: ({ evidence }) => evidence.rehearsals.every((rehearsal) => rehearsal.freezeConfirmed) },
  { id: "restore-measured", code: "RESTORE_TIME", state: "rehearsals",
    proves: ({ evidence }) =>
      evidence.rehearsals.every((rehearsal) => rehearsal.restoreSeconds > 0 && rehearsal.postOpenSeconds > 0) },
  { id: "restore-faithful", code: "RESTORE_HASH", state: "rehearsals",
    proves: ({ evidence }) => evidence.rehearsals.every((rehearsal) => rehearsal.rollbackSha256 === rehearsal.snapshotSha256) },
  { id: "post-open-recovered", code: "POST_OPEN_DELTA", state: "rehearsals",
    proves: ({ evidence }) => evidence.rehearsals.every((rehearsal) => rehearsal.postOpenFactsRecoveredOnce) },
  { id: "cloud-key-rotated", code: "ROTATION_PROOF", state: "rehearsals",
    proves: ({ evidence: { legacyCloudKeyRotated: rotation, rehearsals, approvedInventory } }) =>
      rotation.confirmed &&
      rotation.emittedByRef === approvedInventory.legacyTechnicalOwnerRef &&
      Date.parse(rotation.effectiveAt) < Date.parse(rehearsals[0]!.startedAt) },
] as const satisfies readonly FinancialCutoverCondition[];

export type FinancialCutoverConditionId = (typeof FINANCIAL_CUTOVER_CONDITIONS)[number]["id"];

/** Condição que lança não está provada: a entrada não trouxe o que ela lê. */
function isProven(condition: FinancialCutoverCondition, facts: FinancialCutoverFacts): boolean {
  try {
    return condition.proves(facts) === true;
  } catch {
    return false;
  }
}

export function unprovenFinancialCutoverConditions(facts: FinancialCutoverFacts): readonly FinancialCutoverCondition[] {
  return FINANCIAL_CUTOVER_CONDITIONS.filter((condition) => !isProven(condition, facts));
}

/** Confere cada seção pelo próprio esquema. A seção inválida só existe como erro de leitura. */
export function readFinancialCutoverFacts(input: unknown, context: FinancialCutoverContext): FinancialCutoverFacts {
  const raw = (input !== null && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const evidence = {};
  for (const [section, schema] of Object.entries(FINANCIAL_CUTOVER_EVIDENCE_SECTIONS)) {
    const parsed = schema.safeParse(raw[section]);
    Object.defineProperty(evidence, section, {
      enumerable: true,
      get() {
        if (!parsed.success) throw new Error(`financial_cutover_section_unproven:${section}`);
        return parsed.data;
      },
    });
  }
  const sections = evidence as FinancialCutoverEvidence;
  let report: LegacyReconciliationReport | undefined;
  try {
    report = reconcileLegacySnapshot(sections.snapshot);
  } catch {
    // Retrato inválido ou assentamento em conflito: sem relatório, nada que dependa dele se prova.
  }
  return {
    evidence: sections,
    context,
    evidenceIsClosed: financialCutoverEvidenceSchema.safeParse(input).success,
    get report() {
      if (!report) throw new Error("financial_cutover_reconciliation_unproven");
      return report;
    },
  };
}

export function publicKeySetMatches(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
  const keys = Object.keys(candidate).sort();
  const expected = [...FINANCIAL_CUTOVER_PUBLIC_REPORT_KEYS].sort();
  if (keys.length !== expected.length) return false;
  if (Object.hasOwn(candidate, "tenantId")) return false;
  return keys.every((key, index) => key === expected[index]);
}

/** Chaves, tipos e valores em toda a profundidade; `ready` nunca convive com bloqueio ou dado sem prova. */
export function isValidFinancialCutoverPublicReport(candidate: unknown): boolean {
  if (!publicKeySetMatches(candidate)) return false;
  const parsed = financialCutoverPublicReportSchema.safeParse(candidate);
  if (!parsed.success) return false;
  const { blockers, counts, credentialRemoved, head, manifestSha256, mode, oldGatewayCalls, overall, sourceSnapshotSha256, states, utcAt } = parsed.data;
  if (overall === "blocked") return blockers.length > 0;
  return (
    blockers.length === 0 &&
    Object.values(states).every((state) => state === "ready") &&
    [head, manifestSha256, mode, sourceSnapshotSha256, utcAt].every((value) => value !== FINANCIAL_CUTOVER_UNPROVEN) &&
    Object.values(counts).every((items) => items > 0) &&
    oldGatewayCalls === 0 &&
    credentialRemoved
  );
}

/** Aplica a lista fechada sobre a reconciliação M14 e as evidências dos módulos. Pura: zero banco, zero rede. */
export function evaluateFinancialCutover(input: unknown, context: FinancialCutoverContext): FinancialCutoverPublicReport {
  const facts = readFinancialCutoverFacts(input, context);
  return publishFinancialCutoverReport(facts, unprovenFinancialCutoverConditions(facts));
}

function publishFinancialCutoverReport(
  facts: FinancialCutoverFacts,
  unproven: readonly FinancialCutoverCondition[],
): FinancialCutoverPublicReport {
  const { evidence } = facts;
  /** Publica o que foi provado; a seção inválida sai com o marcador, nunca com o valor recebido. */
  const published = <Value, Missing>(read: () => Value, missing: Missing): Value | Missing => {
    try {
      return read();
    } catch {
      return missing;
    }
  };
  const context = financialCutoverContextSchema.safeParse(facts.context);
  const states = Object.fromEntries(
    FINANCIAL_CUTOVER_STATES.map((state) => [state, unproven.some((condition) => condition.state === state) ? "blocked" : "ready"]),
  ) as FinancialCutoverPublicReport["states"];

  const candidate: FinancialCutoverPublicReport = {
    version: FINANCIAL_CUTOVER_CONTRACT_VERSION,
    head: published(() => evidence.approvedHead, FINANCIAL_CUTOVER_UNPROVEN),
    sourceSnapshotSha256: published(() => evidence.sourceSnapshotSha256, FINANCIAL_CUTOVER_UNPROVEN),
    manifestSha256: published(() => evidence.manifestSha256, FINANCIAL_CUTOVER_UNPROVEN),
    publicRunId: context.success ? context.data.publicRunId : FINANCIAL_CUTOVER_UNPROVEN,
    utcAt: context.success ? context.data.utcAt : FINANCIAL_CUTOVER_UNPROVEN,
    mode: published(() => evidence.mode, FINANCIAL_CUTOVER_UNPROVEN),
    states,
    overall: unproven.length === 0 ? "ready" : "blocked",
    blockers: [...new Set(unproven.map((condition) => condition.code))].sort(),
    notices: published(
      () => evidence.mode === "rehearsal1" && facts.report.media.requiredMissing !== 0 ? ["CUTOVER_MEDIA_PROVISIONAL" as const] : [],
      [],
    ),
    counts: {
      acceptances: published(() => evidence.acceptances.length, 0),
      screens: published(() => evidence.screenMatrix.length, 0),
      prints: published(() => evidence.printParity.length, 0),
    },
    rehearsalSeconds: published(
      () => evidence.rehearsals.map(({ restoreSeconds, postOpenSeconds }) => ({ restore: restoreSeconds, postOpen: postOpenSeconds })),
      [],
    ),
    oldGatewayCalls: published(() => evidence.gatewayProbe.importerOldGatewayCalls, null),
    credentialRemoved: published(() => evidence.gatewayProbe.credentialRemoved, false),
    sourceRawDataPublished: false,
    mechanismApproved: true,
  };

  if (!isValidFinancialCutoverPublicReport(candidate)) {
    throw new Error("financial_cutover_public_report_allowlist_violation");
  }
  return candidate;
}

/** Hash canônico do DTO público inteiro, sem incluir o próprio hash (E7). */
export function financialCutoverPublicReportHash(report: FinancialCutoverPublicReport): string {
  return createHash("sha256").update(JSON.stringify(canonical(report))).digest("hex");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)).map(([key, item]) => [key, canonical(item)]);
}
