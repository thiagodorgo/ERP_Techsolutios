import { createHash } from "node:crypto";
import { LEGACY_M09_TABLES } from "./importers/m09.js";
import { legacyReconciliationIntegrity } from "./reconciliation.engine.js";
import { LEGACY_RECONCILIATION_MONEY_FIELDS, type LegacyReconciliationReport } from "./reconciliation.types.js";

const VERSION = "m09_cutover_readiness@1";
const TRACEABILITY_TOTAL = 151;
// Sorted JSON tuples [item id, owner] from the 61 census rows expanded against the 92+6 columns.
// T-07A-01/02 and the evaluator tests independently check the versioned census and this digest.
const TRACEABILITY_SET_SHA256 = "7bb1dc3445eed96f185c833c0f0e1dee45b2da63513759c52ecbfb50ce997911";
const SHARED_COLUMNS = new Set([
  "veiculos.ve_motivo_chamado", "veiculos.ve_cid_origem", "veiculos.ve_cid_destino",
  "veiculos.ve_uf_origem", "veiculos.ve_uf_destino", "veiculos_autorizados.va_placa_reboque",
]);
const SHARED_ARCHIVE_OWNER = "B-LEG-M08";
const REHEARSAL_TABLES = new Set<string>([...LEGACY_M09_TABLES, "veiculos", "veiculos_autorizados"]);

type M09ReadinessIdentity = Readonly<{
  organizationRef: string;
  snapshotSha256: string;
  scopeSha256: string;
  approvedHead: string;
  extractorVersion: string;
  transformerVersion: string;
  dictionaryVersion: string;
  mappingVersion: string;
}>;

type TraceabilityItem = Readonly<{
  id: string;
  owner: string;
  status: "closed" | "pending";
  evidenceKey?: string;
  archiveEvidenceKey?: string;
}>;

/** The census owner resolves evidence in the approved ref before handing it to this evaluator. */
type VerifiedEvidence = Readonly<{
  key: string;
  itemId: string;
  owner: string;
  approvedHead: string;
}>;

type Partition = Readonly<{
  organizationRef: string;
  table: string;
  state: string;
  read: number;
  preserved: number;
  held: number;
  structureOnly: number;
  unexpected: number;
  live: number;
}>;

type Rehearsal = Readonly<{
  executionRef: string;
  batchId: string;
  identity: M09ReadinessIdentity;
  /** Digest of the compared sets, counts and codes, excluding execution and batch identifiers. */
  outcomeSha256: string;
  partitions: readonly Partition[];
}>;

type SampleChain = Readonly<{
  batchId: string;
  originalRef: string;
  mapRef: string;
  targetRef: string;
  historyRef: string;
}>;

type EndToEndReceipt = Readonly<{
  batchId: string;
  callRef: string;
  custodyRef: string;
  releaseRef: string;
  withoutReentry: boolean;
  reversalAppendOnly: boolean;
}>;

/** One entry per held record, with any critical issue taking precedence over other issues. */
type PendingRecord = Readonly<{
  key: string;
  table: string;
  state: string;
  category: "money" | "fiscal" | "media" | "other";
  disposition: "accepted" | "blocking";
  acceptanceRef?: string;
}>;

/** Inputs are receipts from the named producers for one organization and approved import identity. */
export type M09CutoverReadinessInput = Readonly<{
  identity: M09ReadinessIdentity;
  traceability: readonly TraceabilityItem[];
  evidence: readonly VerifiedEvidence[];
  rehearsals: readonly Rehearsal[];
  reconciliation?: LegacyReconciliationReport;
  sampleChains: readonly SampleChain[];
  endToEnd?: EndToEndReceipt;
  pending: readonly PendingRecord[];
}>;

const PARTITION_FIELDS = new Set<keyof Partition>([
  "organizationRef", "table", "state", "read", "preserved", "held", "structureOnly", "unexpected", "live",
]);

type PartitionBlocker = "partition_invalid" | "completed_attendance_without_history";

type BlockerCode =
  | "identity_invalid"
  | "traceability_set_invalid"
  | "traceability_evidence_invalid"
  | "rehearsals_inconsistent"
  | PartitionBlocker
  | "reconciliation_invalid"
  | "sample_chains_invalid"
  | "end_to_end_invalid"
  | "pending_issues_blocking";

export type M09CutoverReadinessResult = Readonly<{
  status: "ready" | "blocked";
  version: typeof VERSION;
  traceability: Readonly<{ total: 151; closed: number }>;
  rehearsals: Readonly<{ total: 2; consistent: boolean }>;
  reconciliationSha256: string;
  sampleChainsClosed: number;
  endToEndClosed: boolean;
  blockerCodes: readonly BlockerCode[];
  integritySha256: string;
}>;

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const encode = (value: readonly unknown[]) => JSON.stringify(value);
const sortedTuples = (rows: readonly (readonly unknown[])[]) => rows.map(encode).sort();
const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isHead = (value: unknown) => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const isBatchId = (value: unknown) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const isCode = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9_@.-]{1,64}$/.test(value);
const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;

function identityMaterial(identity: M09ReadinessIdentity): readonly string[] | undefined {
  const { organizationRef, snapshotSha256, scopeSha256, approvedHead,
    extractorVersion, transformerVersion, dictionaryVersion, mappingVersion } = identity;
  const versions = [extractorVersion, transformerVersion, dictionaryVersion, mappingVersion];
  if (![organizationRef, snapshotSha256, scopeSha256].every(isDigest) || !isHead(approvedHead) || !versions.every(isCode)) return;
  return [organizationRef, snapshotSha256, scopeSha256, approvedHead, ...versions];
}

function checkTraceability(input: M09CutoverReadinessInput, blockers: BlockerCode[]): string[] {
  const { traceability, evidence, identity } = input;
  const census = sortedTuples(traceability.map(({ id, owner }) => [id, owner]));
  if (traceability.length !== TRACEABILITY_TOTAL || hash(census) !== TRACEABILITY_SET_SHA256) {
    blockers.push("traceability_set_invalid");
    return [];
  }
  const byKey = new Map<string, VerifiedEvidence>();
  const duplicates = new Set<string>();
  for (const proof of evidence) {
    if (byKey.has(proof.key)) duplicates.add(proof.key);
    byKey.set(proof.key, proof);
  }

  function verifies(key: string | undefined, itemId: string, owner: string): boolean {
    if (!isDigest(key) || duplicates.has(key)) return false;
    const proof = byKey.get(key);
    return proof?.approvedHead === identity.approvedHead && proof.itemId === itemId && proof.owner === owner;
  }

  const closed = traceability.filter(({ id, owner, status, evidenceKey, archiveEvidenceKey }) =>
    status === "closed" && verifies(evidenceKey, id, owner) &&
    (SHARED_COLUMNS.has(id) ? verifies(archiveEvidenceKey, id, SHARED_ARCHIVE_OWNER) : archiveEvidenceKey === undefined));
  if (closed.length !== TRACEABILITY_TOTAL || duplicates.size !== 0) {
    blockers.push("traceability_evidence_invalid");
  }
  return sortedTuples(closed.map(({ id, evidenceKey, archiveEvidenceKey }) => [id, evidenceKey, archiveEvidenceKey]));
}

function partitionKey(table: string, state: string) {
  return encode([table, state]);
}

function checkPartitions(rows: readonly Partition[], organizationRef: string): string[] | PartitionBlocker {
  const keys = new Set<string>();
  const tables = new Set<string>();
  let failure: PartitionBlocker | undefined;
  for (const row of rows) {
    const { table, state, organizationRef: ref, read, preserved, held, structureOnly, unexpected, live } = row;
    const key = partitionKey(table, state);
    const completedAttendance = table === "atendimento" && state === "completed";
    if (Object.keys(row).some((field) => !PARTITION_FIELDS.has(field as keyof Partition)) ||
        !REHEARSAL_TABLES.has(table) || !isCode(state) || ref !== organizationRef ||
        ![read, preserved, held, structureOnly, live].every(isCount) || unexpected !== 0 ||
        read !== preserved + held + structureOnly || live > preserved ||
        (table === "atendimento" && state === "open" && live !== preserved) ||
        ((completedAttendance || table === "atendimento_seguradora") && live !== 0)) {
      failure ??= "partition_invalid";
    } else if (read !== preserved + held) {
      // Structure-only counts reconcile the input but provide no historical destination.
      if (completedAttendance) failure = "completed_attendance_without_history";
      else failure ??= "partition_invalid";
    }
    keys.add(key);
    tables.add(table);
  }
  if (failure) return failure;
  if (keys.size !== rows.length || tables.size !== REHEARSAL_TABLES.size) return "partition_invalid";
  return sortedTuples(rows.map(({ table, state, read, preserved, held, structureOnly, live }) =>
    [table, state, read, preserved, held, structureOnly, live]));
}

function checkRehearsals(input: M09CutoverReadinessInput, identity: readonly string[] | undefined, blockers: BlockerCode[]) {
  const { rehearsals } = input;
  const partitions = rehearsals.map((receipt) => checkPartitions(receipt.partitions, input.identity.organizationRef));
  if (partitions.some((rows) => !Array.isArray(rows))) blockers.push("partition_invalid");
  if (partitions.includes("completed_attendance_without_history")) blockers.push("completed_attendance_without_history");
  const consistent = rehearsals.length === 2 &&
    new Set(rehearsals.map(({ executionRef }) => executionRef)).size === 2 &&
    new Set(rehearsals.map(({ batchId }) => batchId)).size === 2 &&
    identity !== undefined && rehearsals.every((receipt) =>
      isDigest(receipt.executionRef) && isBatchId(receipt.batchId) &&
      encode(identityMaterial(receipt.identity) ?? []) === encode(identity) &&
      isDigest(receipt.outcomeSha256) && receipt.outcomeSha256 === rehearsals[0].outcomeSha256) &&
    partitions.every((rows) => Array.isArray(rows) && JSON.stringify(rows) === JSON.stringify(partitions[0]));
  if (!consistent) blockers.push("rehearsals_inconsistent");
  return { consistent, material: consistent ? [rehearsals[0].outcomeSha256, partitions[0]] : undefined };
}

function checkReconciliation(report: LegacyReconciliationReport | undefined, run: Rehearsal | undefined) {
  if (!report || !run || report.status !== "ready" || !isDigest(report.integritySha256) ||
      report.blockers.length !== 0 || report.money.unexplainedDifferenceCents !== "0" ||
      report.fiscal.differenceCount !== 0 || report.media.requiredMissing !== 0) return;

  const { integritySha256, ...unsignedReport } = report;
  if (legacyReconciliationIntegrity(unsignedReport) !== integritySha256) return;

  const { tables, closedTables, missingKeys, unexpectedKeys } = report.counts;
  const byTable = new Map(tables.map((row) => [row.sourceTable, row]));
  if (byTable.size !== REHEARSAL_TABLES.size ||
      closedTables !== tables.length || byTable.size !== tables.length || missingKeys !== 0 || unexpectedKeys !== 0 ||
      tables.some((row) => !row.closed || row.missingCount !== 0 || row.unexpectedCount !== 0)) return;

  for (const table of REHEARSAL_TABLES) {
    const reported = byTable.get(table);
    const partitions = run.partitions.filter((row) => row.table === table);
    const totals = partitions.reduce((sum, row) => ({
      read: sum.read + row.read, preserved: sum.preserved + row.preserved,
      held: sum.held + row.held, structureOnly: sum.structureOnly + row.structureOnly,
    }), { read: 0, preserved: 0, held: 0, structureOnly: 0 });
    if (!reported || !Object.values(totals).every(isCount) ||
        reported.sourceCount !== totals.read || reported.preservedCount !== totals.preserved ||
        reported.heldCount !== totals.held || reported.structureOnlyCount !== totals.structureOnly) return;
  }

  // The engine's receipt identifies a batch. Compare the same evidence across independent batches
  // using stable report content, with free-text explanations and raw execution identifiers excluded.
  const { money, fiscal, media, parity } = report;
  return hash([
    report.version,
    sortedTuples(tables.map((row) => [row.sourceTable, row.sourceCount, row.preservedCount, row.heldCount, row.structureOnlyCount])),
    LEGACY_RECONCILIATION_MONEY_FIELDS.map((field) => {
      const { sourceCents, targetCents, differenceCents } = money.totals[field];
      return [field, sourceCents, targetCents, differenceCents];
    }),
    sortedTuples(money.groups.map((row) => [row.processRef, row.accountRef, row.month, row.beneficiaryRef, row.differenceCents])),
    sortedTuples(money.explanations.map((row) => [row.field, row.differenceCents, row.acceptedByRef])),
    [money.uniqueSettlements, money.duplicateSettlementsIgnored, money.excludedTestRows],
    sortedTuples(fiscal.groups.map((row) => [row.type, row.series, row.status, row.sourceCount, row.targetCount])),
    [media.references, media.objects, media.missing],
    sortedTuples(parity.map((row) => [row.reportCode, row.sourceCents, row.targetCents])),
  ]);
}

function checkPending(pending: readonly PendingRecord[], run: Rehearsal | undefined) {
  if (!run) return;
  const remaining = new Map(run.partitions.map((row) => [partitionKey(row.table, row.state), row.held]));
  const keys = new Set<string>();
  for (const { key, table, state, category, disposition, acceptanceRef } of pending) {
    const partition = partitionKey(table, state);
    const held = remaining.get(partition) ?? 0;
    if (!isDigest(key) || keys.has(key) || !isCount(held) || held === 0 ||
        category !== "other" || disposition !== "accepted" || !isDigest(acceptanceRef)) return;
    keys.add(key);
    remaining.set(partition, held - 1);
  }
  if ([...remaining.values()].some((held) => held !== 0)) return;
  return sortedTuples(pending.map(({ key, table, state, acceptanceRef }) => [key, table, state, acceptanceRef]));
}

function checkSamples(samples: readonly SampleChain[], batchId: string | undefined) {
  const originalCounts = new Map<string, number>();
  for (const { originalRef } of samples) originalCounts.set(originalRef, (originalCounts.get(originalRef) ?? 0) + 1);
  const closed = samples.filter((sample) => batchId !== undefined && sample.batchId === batchId &&
    originalCounts.get(sample.originalRef) === 1 &&
    [sample.originalRef, sample.mapRef, sample.targetRef, sample.historyRef].every(isDigest));
  return sortedTuples(closed.map(({ originalRef, mapRef, targetRef, historyRef }) => [originalRef, mapRef, targetRef, historyRef]));
}

export function evaluateM09CutoverReadiness(input: M09CutoverReadinessInput): M09CutoverReadinessResult {
  const blockers: BlockerCode[] = [];
  const identity = identityMaterial(input.identity);
  if (!identity) blockers.push("identity_invalid");
  const traceability = checkTraceability(input, blockers);
  const rehearsals = checkRehearsals(input, identity, blockers);
  const run = rehearsals.consistent ? input.rehearsals.find(({ batchId }) => batchId === input.reconciliation?.batchId) : undefined;
  const reconciliationSha256 = checkReconciliation(input.reconciliation, run);
  if (!reconciliationSha256) blockers.push("reconciliation_invalid");
  // Uma cadeia termina em um destino preservado: carga vazia não comprova amostra.
  // Também não se pode atestar mais cadeias do que registros com destino no ensaio.
  const preserved = run?.partitions.reduce((total, row) => total + row.preserved, 0) ?? 0;
  const samples = Number.isSafeInteger(preserved) && input.sampleChains.length <= preserved
    ? checkSamples(input.sampleChains, run?.batchId)
    : [];
  if (samples.length === 0 || samples.length !== input.sampleChains.length) blockers.push("sample_chains_invalid");
  const end = input.endToEnd;
  const endToEndClosed = !!run && !!end && end.batchId === run.batchId &&
    [end.callRef, end.custodyRef, end.releaseRef].every(isDigest) && end.withoutReentry === true && end.reversalAppendOnly === true;
  if (!endToEndClosed) blockers.push("end_to_end_invalid");
  const pending = checkPending(input.pending, run);
  if (!pending) blockers.push("pending_issues_blocking");

  const result = {
    status: blockers.length === 0 ? "ready" : "blocked",
    version: VERSION,
    traceability: { total: TRACEABILITY_TOTAL, closed: traceability.length },
    rehearsals: { total: 2, consistent: rehearsals.consistent },
    reconciliationSha256: reconciliationSha256 ?? hash(null),
    sampleChainsClosed: samples.length,
    endToEndClosed,
    blockerCodes: blockers.sort(),
  } as const;
  const endMaterial = endToEndClosed ? [end.callRef, end.custodyRef, end.releaseRef] : null;
  return { ...result, integritySha256: hash([result, identity, traceability, rehearsals.material, samples, endMaterial, pending]) };
}
