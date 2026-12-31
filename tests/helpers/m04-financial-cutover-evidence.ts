import { readFileSync } from "node:fs";

import type { FinancialCutoverEvidence } from "../../src/modules/legacy-import/financial-cutover.types.js";
import { reconcileLegacySnapshot } from "../../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../../src/modules/legacy-import/reconciliation.types.js";

export const CUTOVER_CONTEXT = { publicRunId: "run-public-0001", utcAt: "2026-12-30T12:00:00.000Z" };
export const MONEY_FIELDS = ["calculated", "charged", "paid", "refunded", "net", "balance"] as const;

const fixtureJson = readFileSync(
  new URL("../fixtures/legacy-import/m04-financial-cutover-contract.json", import.meta.url),
  "utf8",
);

type Change = (evidence: FinancialCutoverEvidence) => void;

/** Cópia nova da fixture sintética. Se o caso troca o retrato, o testemunho é refeito para ele. */
export function cutoverEvidence(...changes: readonly Change[]): FinancialCutoverEvidence {
  const evidence = JSON.parse(fixtureJson) as FinancialCutoverEvidence;
  const original = JSON.stringify(evidence.snapshot);
  for (const change of changes) change(evidence);
  if (JSON.stringify(evidence.snapshot) === original) return evidence;
  evidence.reconciliationWitness.batchId = evidence.snapshot.batchId;
  try {
    evidence.reconciliationWitness.integritySha256 = reconcileLegacySnapshot(evidence.snapshot).integritySha256;
  } catch {
    // Retrato que o motor recusa: o caso mede exatamente a falta do relatório.
  }
  return evidence;
}

export type SyntheticSettlement = {
  readonly process: string;
  readonly field: (typeof MONEY_FIELDS)[number];
  readonly source: string;
  readonly target: string;
  readonly recordClass?: "open" | "historical";
};

/** Troca o dinheiro da fixture mantendo coerentes a apuração por grupo, os efeitos e a paridade. */
export const withMoney = (...rows: readonly SyntheticSettlement[]): Change => (evidence) => {
  const zero = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
  evidence.snapshot.money = rows.map((row, index) => ({
    settlementKey: `set-${index + 1}`,
    recordClass: row.recordClass ?? "open",
    group: { process: row.process, account: "conta-1", month: "2026-11", beneficiary: "ben-1" },
    source: { ...zero, [`${row.field}Cents`]: row.source },
    target: { ...zero, [`${row.field}Cents`]: row.target },
  }));
  deriveMoneyProof(evidence);
};

/** Apuração independente dos dois lados para um retrato de um assentamento por grupo. */
export function deriveMoneyProof(evidence: FinancialCutoverEvidence): void {
  const money = evidence.snapshot.money.filter(({ recordClass }) => recordClass !== "test");
  evidence.moneyGroups = money.flatMap(({ group, recordClass, source, target }, index) =>
    MONEY_FIELDS.map((field) => ({
      field,
      recordClass: recordClass as "open",
      process: group.process,
      account: group.account,
      month: group.month,
      beneficiaryRef: group.beneficiary,
      groupRef: `g${index + 1}`,
      sourceCents: source[`${field}Cents`],
      targetCents: target[`${field}Cents`],
      differenceCents: String(BigInt(source[`${field}Cents`]) - BigInt(target[`${field}Cents`])),
    })));
  evidence.financialEffects = money
    .filter((row) => row.source.paidCents !== "0" || row.target.paidCents !== "0")
    .map((row) => ({ settlementKey: row.settlementKey, patio: "p1", gestor: "g1", titleCount: 1, entryCount: 1, payoutSetCount: 1 }));
  const paid = evidence.moneyGroups.filter((group) => group.field === "paid");
  const total = (side: "sourceCents" | "targetCents") => String(paid.reduce((sum, group) => sum + BigInt(group[side]), 0n));
  evidence.snapshot.parity = [{ reportCode: "m10_pagamentos.pag_pago", sourceCents: total("sourceCents"), targetCents: total("targetCents") }];
  evidence.parityCompositions = [{
    reportCode: "m10_pagamentos.pag_pago",
    contributions: paid.map(({ groupRef: _ref, sourceCents: _source, targetCents: _target, ...contribution }) => contribution),
  }];
}

/** Aceite completo para cada diferença e a explicação global que o motor exige quando o total não zera. */
export const acceptEveryDifference: Change = (evidence) => {
  evidence.moneyAcceptances = evidence.moneyGroups
    .filter((group) => group.differenceCents !== "0")
    .map(({ sourceCents: _source, targetCents: _target, ...group }) => ({
      ...group,
      batchId: evidence.snapshot.batchId,
      head: evidence.approvedHead,
      justification: "lançamento de origem confere com o retrato",
      acceptedByRef: "designee-opaque",
      acceptedAtMs: 500,
      actorId: "designee-opaque",
      ownerRef: "resp-financeiro",
      dueAt: "2027-01-15",
    }));
  evidence.snapshot.moneyExplanations = MONEY_FIELDS.flatMap((field) => {
    const total = evidence.moneyGroups
      .filter((group) => group.field === field)
      .reduce((sum, group) => sum + BigInt(group.differenceCents), 0n);
    return total === 0n ? [] : [{
      field, originalDifferenceCents: String(total), justification: "diferença conferida", acceptedBy: "designee-opaque",
    }];
  });
};

/** Pacote final: segundo ensaio independente e as quatro áreas assinadas depois dele. */
export const finalPackage: Change = (evidence) => {
  evidence.mode = "final";
  evidence.rehearsals.push({
    ...evidence.rehearsals[0]!,
    id: "reh-2",
    environment: "desc-2",
    startedAt: "2026-12-23T00:00:00.000Z",
    endedAt: "2026-12-23T01:00:00.000Z",
  });
  evidence.areaSignoffs = [
    { area: "finance", ownerRef: "designee-opaque", evidenceRef: "ata-financeiro", acceptedAt: "2026-12-23T02:00:00.000Z" },
    { area: "operations", ownerRef: "resp-operacao", evidenceRef: "ata-operacao", acceptedAt: "2026-12-23T03:00:00.000Z" },
    { area: "security_data", ownerRef: "resp-dados", evidenceRef: "ata-dados", acceptedAt: "2026-12-23T04:00:00.000Z" },
    { area: "group_admin", ownerRef: "admin-grupo", evidenceRef: "ata-grupo", acceptedAt: "2026-12-23T05:00:00.000Z" },
  ];
};

/** O mesmo retrato sintético, com dinheiro, nota e paridade nas tabelas que a volta depois de abrir sabe reler. */
export const rereadable = (snapshot: LegacyReconciliationSnapshot): LegacyReconciliationSnapshot => ({
  ...snapshot,
  tables: [
    { ...snapshot.tables[0]!, sourceTable: "m10_pagamentos" },
    { sourceTable: "m10_notas_fiscais", sourceKeys: ["nota-1"], preservedKeys: ["nota-1"], heldKeys: [], structureOnlyKeys: [] },
  ],
  parity: snapshot.parity.map((row) => ({ ...row, reportCode: "m10_pagamentos.pag_pago" })),
});

/** Evidência completa para outro retrato sintético: todo destino, original, espera e inventário declarado. */
export function cutoverEvidenceFor(snapshot: LegacyReconciliationSnapshot): FinancialCutoverEvidence {
  return cutoverEvidence(forSnapshot(snapshot));
}

const forSnapshot = (snapshot: LegacyReconciliationSnapshot): Change => (evidence) => {
  evidence.snapshot = structuredClone(snapshot) as FinancialCutoverEvidence["snapshot"];
  const { tables, parity, fiscal, media } = evidence.snapshot;
  evidence.destinations = {
    tables: tables.map((table) => ({
      sourceTable: table.sourceTable,
      sourceKeys: table.sourceKeys,
      workKeys: table.preservedKeys,
      historyKeys: [],
      holdKeys: table.heldKeys,
      structureOnlyKeys: table.structureOnlyKeys,
    })),
    archive: tables.flatMap((table) => [...table.preservedKeys, ...table.heldKeys].map((sourceKey) => ({
      sourceTable: table.sourceTable, sourceKey, sha256: "c".repeat(64), verified: true,
    }))),
  };
  evidence.holds = tables.flatMap((table) => table.heldKeys.map((sourceKey) => ({
    sourceTable: table.sourceTable,
    sourceKey,
    reference: `espera-${sourceKey}`,
    reasonCode: "aguarda_conferencia",
    ownerRef: "resp-operacao",
    dueAt: "2027-01-15",
    blocksCutover: false,
  })));
  const declared = structuredClone(parity);
  deriveMoneyProof(evidence);
  const [composition] = evidence.parityCompositions;
  evidence.parityCompositions = declared.map(({ reportCode }) => ({ ...structuredClone(composition!), reportCode }));
  evidence.mediaRequests = media.filter(({ objectPresent }) => !objectPresent)
    .map(({ referenceKey }) => ({ referenceKey, requestRef: `pedido-${referenceKey}`, dueAt: "2027-01-15" }));
  evidence.snapshot.parity = declared;
  Object.assign(evidence.approvedInventory, {
    sourceTables: tables.map((table) => table.sourceTable),
    parityReports: declared.map((row) => row.reportCode),
    fiscalDocuments: fiscal.map((row) => row.documentKey),
    mediaReferences: media.map((row) => row.referenceKey),
  });
};

/** Pacote final sintético do corte pedido: mesmo commit, retrato, manifesto, transformador e lote. */
export function finalEvidenceFor(
  identity: Record<"approved_head" | "snapshot_sha256" | "manifest_sha256" | "transformer_version", string>, batchId: string,
  snapshot?: LegacyReconciliationSnapshot,
): FinancialCutoverEvidence {
  return cutoverEvidence(finalPackage, ...(snapshot ? [forSnapshot(snapshot)] : []), (evidence) => {
    evidence.approvedHead = identity.approved_head;
    for (const acceptance of evidence.acceptances) acceptance.head = identity.approved_head;
    evidence.sourceSnapshotSha256 = identity.snapshot_sha256;
    evidence.manifestSha256 = identity.manifest_sha256;
    evidence.transformerVersions = [identity.transformer_version];
    evidence.snapshot.batchId = batchId;
  });
}
