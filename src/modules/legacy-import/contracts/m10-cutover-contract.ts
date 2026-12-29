import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const hash = z.string().length(64).regex(/^[a-f0-9]{64}$/);
const opaqueRef = z.string().length(71).regex(/^sha256:[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().safe();
const utc = z.string().datetime();
const transformerVersion = z.string().regex(/^[a-zA-Z0-9._@-]{1,64}$/);
const releaseVersion = z.string().regex(/^\d{1,8}\.\d{1,8}\.\d{1,8}(?:[-+]\d{1,8})?$/);

const printCode = z.enum([
  "etiqueta-qr",
  "autorizacao-transporte",
  "termo-liberacao-reparo",
  "notificacao-ar",
  "relatorio-remocao-guarda",
  "comprovante-pagamento-publico",
]);

const blockerDimension = z.enum(["traceability", "legacyReconciliation", "offline", "prints", "drill"]);
const blockerCode = z.enum([
  "traceability_incomplete",
  "legacy_reconciliation_blocked",
  "orphan_actions",
  "orphan_blobs",
  "duplicate_server_effects",
  "print_missing",
  "print_mismatch",
  "drill_incomplete",
]);

const blocker = z.object({
  code: blockerCode,
  dimension: blockerDimension,
  count: count.optional(),
}).strict();
type Blocker = z.infer<typeof blocker>;

const traceability = z.object({
  total: count,
  flows: count,
  screens: count,
  io: count,
  covered: count,
}).strict();

const offline = z.object({
  pendingActions: count,
  orphanActions: count,
  pendingBlobs: count,
  orphanBlobs: count,
  duplicateServerEffects: count,
}).strict();

const printedEvidence = z.object({
  code: printCode,
  orderedFieldsSha256: hash,
  legacyFixtureSha256: hash,
  erpFixtureSha256: hash,
  equal: z.boolean(),
}).strict();

const orderedPrintField = z.object({
  field: z.string().min(1),
  label: z.string().min(1),
  normalizedValue: z.union([z.string(), z.number().finite(), z.boolean(), z.null()]),
}).strict();

const printProjection = z.object({ orderedFields: z.array(orderedPrintField).min(1) }).strict();
const printPairs = z.array(z.object({
  code: printCode,
  legacy: printProjection,
  erp: printProjection,
}).strict());

const drill = z.object({
  runId: opaqueRef,
  startedAt: utc,
  finishedAt: utc,
  phases: z.array(z.enum(["freeze", "load", "reconcile", "rollback-drill"])),
  appVersion: releaseVersion,
  transformerVersion,
}).strict();

const inputSchema = z.object({
  batchRef: opaqueRef,
  sourceSnapshotSha256: hash,
  traceability,
  legacyReconciliation: z.object({
    version: z.enum(["legacy_reconciliation@1", "legacy_reconciliation@2", "legacy_reconciliation_m06@1"]),
    integritySha256: hash,
    status: z.enum(["ready", "blocked"]),
  }).strict(),
  offline,
  prints: z.array(printedEvidence),
  drill,
}).strict();

const evidenceSchema = inputSchema.extend({
  version: z.literal("m10_cutover@1"),
  blockers: z.array(blocker),
  ready: z.boolean(),
  integritySha256: hash,
}).strict();

export type M10CutoverEvidenceInput = z.infer<typeof inputSchema>;
export type M10CutoverEvidence = z.infer<typeof evidenceSchema>;

export function measureM10PrintParity(input: unknown): M10CutoverEvidenceInput["prints"] {
  const parsed = printPairs.safeParse(input);
  if (!parsed.success) throw new Error("m10_cutover_invalid_print_pairs");

  return parsed.data.map(({ code, legacy, erp }) => ({
    code,
    orderedFieldsSha256: hashPrintProjection(legacy.orderedFields),
    legacyFixtureSha256: hashPrintProjection(legacy),
    erpFixtureSha256: hashPrintProjection(erp),
    equal: isDeepStrictEqual(legacy.orderedFields, erp.orderedFields),
  }));
}

function hashPrintProjection(projection: z.infer<typeof printProjection> | z.infer<typeof orderedPrintField>[]): string {
  return createHash("sha256").update(JSON.stringify(projection)).digest("hex");
}

export function hashM10CutoverEvidence(input: Omit<M10CutoverEvidence, "integritySha256"> & { integritySha256?: string }): string {
  const { integritySha256: _integritySha256, ...unsigned } = input;
  return createHash("sha256").update(JSON.stringify(unsigned, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  })).digest("hex");
}

export function buildM10CutoverEvidence(input: M10CutoverEvidenceInput): M10CutoverEvidence {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new Error("m10_cutover_invalid_input");

  const { traceability, legacyReconciliation, offline, prints, drill } = parsed.data;
  const blockers: Blocker[] = [];
  if (traceability.total !== 96 || traceability.flows !== 46 || traceability.screens !== 48 ||
      traceability.io !== 2 || traceability.covered !== 96) {
    blockers.push({ code: "traceability_incomplete", dimension: "traceability" });
  }
  if (legacyReconciliation.status !== "ready") {
    blockers.push({ code: "legacy_reconciliation_blocked", dimension: "legacyReconciliation" });
  }
  const offlineBlockers = [
    ["orphan_actions", offline.orphanActions],
    ["orphan_blobs", offline.orphanBlobs],
    ["duplicate_server_effects", offline.duplicateServerEffects],
  ] as const;
  for (const [code, count] of offlineBlockers) {
    if (count > 0) blockers.push({ code, dimension: "offline", count });
  }

  const byCode = new Map(prints.map((print) => [print.code, print]));
  if (byCode.size !== prints.length) throw new Error("m10_cutover_invalid_input");
  const missing = printCode.options.length - byCode.size;
  if (missing > 0) blockers.push({ code: "print_missing", dimension: "prints", count: missing });
  const unequal = prints.filter((print) => !print.equal).length;
  if (unequal > 0) blockers.push({ code: "print_mismatch", dimension: "prints", count: unequal });

  const expectedPhases = ["freeze", "load", "reconcile", "rollback-drill"];
  if (drill.phases.length !== expectedPhases.length || expectedPhases.some((phase, index) => drill.phases[index] !== phase) ||
      Date.parse(drill.finishedAt) <= Date.parse(drill.startedAt)) {
    blockers.push({ code: "drill_incomplete", dimension: "drill" });
  }

  const ready = blockers.length === 0;
  const unsigned = {
    ...parsed.data,
    prints: printCode.options.flatMap((code) => {
      const print = byCode.get(code);
      return print ? [print] : [];
    }),
    version: "m10_cutover@1",
    blockers,
    ready,
  } as const satisfies Omit<M10CutoverEvidence, "integritySha256">;
  return { ...unsigned, integritySha256: hashM10CutoverEvidence(unsigned) };
}

export function validateM10CutoverEvidence(input: unknown): M10CutoverEvidence {
  const parsed = evidenceSchema.safeParse(input);
  if (!parsed.success) throw new Error("m10_cutover_invalid_evidence");
  const { version, blockers, ready, integritySha256, ...source } = parsed.data;
  const actualHash = hashM10CutoverEvidence({ version, blockers, ready, ...source });
  const expected = buildM10CutoverEvidence(source);
  if (integritySha256 !== actualHash || actualHash !== expected.integritySha256) {
    throw new Error("m10_cutover_invalid_evidence");
  }
  return expected;
}
