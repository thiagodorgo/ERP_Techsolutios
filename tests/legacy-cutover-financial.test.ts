import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { composePrismaCutoverTransitions } from "../src/modules/legacy-import/cutover-financial.js";
import type { FinancialCutoverEvidence } from "../src/modules/legacy-import/financial-cutover.types.js";
import { finalEvidenceFor } from "./helpers/m04-financial-cutover-evidence.js";

const identity = {
  batch_ref: "fixture", snapshot_sha256: "1".repeat(64), manifest_sha256: "2".repeat(64),
  approved_head: "3".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const scope = { tenantId: "org", batchId: "1d13a582-dbd9-4838-b2dd-6bbb06570b11", identity };
const t0 = "2027-01-01T00:00:00.000Z";
const complete = () => finalEvidenceFor(identity, scope.batchId);

/** Abre pela composição do produto. Só o banco e as provas de fora são inventados. */
async function open(read: () => unknown, stored = complete().reconciliationWitness.integritySha256, currentBatch = scope.batchId) {
  const writes: unknown[] = [];
  const tx = {
    async $executeRaw() { return 1; },
    async $queryRaw(sql: TemplateStringsArray) {
      return sql.join("").includes("legacy_cutover_admissions") ? [{ active: 0n }] : [{
        ...identity, import_batch_id: scope.batchId, operational_mode: "FROZEN_FOR_LOAD", phase: "BEFORE_OPEN", t0,
        prepared_at: new Date(0), observed_at: new Date(1), policy_version: 2,
      }];
    },
    legacyImportBatch: { findFirst: async () => ({ id: scope.batchId, dry_run: false, transformer_version: "v2" }) },
    legacyCutoverState: {
      async findFirst({ where }: { where: unknown }) {
        assert.deepEqual(where, { tenant_id: "org", is_current: true });
        return { import_batch_id: currentBatch };
      },
      async updateMany({ data }: { data: unknown }) { writes.push(data); return { count: 1 }; },
    },
    legacyReconciliationResult: { async findFirst({ where }: { where: Record<string, unknown> }) {
      assert.equal(where.tenant_id, "org");
      return where.import_batch_id === scope.batchId && where.integrity_sha256 === stored ? { id: "result" } : null;
    } },
    auditLog: { async create() {} },
  };
  const transitions = composePrismaCutoverTransitions({ $transaction: (work: (tx: unknown) => unknown) => work(tx) } as never, {
    readApproval: async () => ({ ...scope, actorId: "actor", coverageApproved: true, openingApproved: true, t0 }),
    readPreviousWork: async () => ({ maximumLifetimeMs: 1, previousJobs: 0, previousDispatches: 0 }),
    readFinancialEvidence: async () => read(),
  });
  try { return { result: await transitions.open(scope), writes }; }
  catch (error) { return { error: (error as Error).message, writes }; }
}

test("a abertura passa quando o portão financeiro aprova a evidência do próprio corte", async () => {
  const { result, error } = await open(complete);
  assert.deepEqual({ result, error }, { result: { mode: "OPEN", version: 3 }, error: undefined });
});

test("sem evidência, com fonte desconhecida ou de outro corte, a abertura fica bloqueada e nada é gravado", async () => {
  const change = (edit: (evidence: FinancialCutoverEvidence) => void) => () => { const evidence = complete(); edit(evidence); return evidence; };
  const cases: Record<string, Parameters<typeof open>> = {
    "ausente": [() => undefined],
    "fonte com erro": [() => { throw new Error("unavailable"); }],
    "parecer pronto": [() => ({ overall: "ready", blockers: [] })],
    "campo desconhecido": [() => ({ ...complete(), approvedBy: "x" })],
    "pendência do portão": [change((evidence) => { evidence.gatewayProbe.credentialRemoved = false; })],
    "ainda é ensaio": [change((evidence) => {
      Object.assign(evidence, { mode: "rehearsal1", rehearsals: evidence.rehearsals.slice(0, 1), areaSignoffs: [] });
    })],
    "outro commit": [() => finalEvidenceFor({ ...identity, approved_head: "4".repeat(40) }, scope.batchId)],
    "outro retrato": [change((evidence) => { evidence.sourceSnapshotSha256 = "4".repeat(64); })],
    "outro manifesto": [change((evidence) => { evidence.manifestSha256 = "4".repeat(64); })],
    "outro transformador": [change((evidence) => { evidence.transformerVersions = ["v1"]; })],
    "outro lote corrente": [complete, undefined, "other"],
    "conciliação não gravada": [complete, "5".repeat(64)],
  };
  for (const [name, input] of Object.entries(cases)) {
    assert.deepEqual(await open(...input), { error: "cutover_financial_blocked", writes: [] }, name);
  }
});

test("o produto só compõe a abertura com o portão financeiro e a volta com o coletor", () => {
  const files = ["src", "scripts"].flatMap((root) => readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.[cm]?ts$/.test(file)).map((file) => root + "/" + file.replaceAll("\\", "/")));
  const using = (text: string) => files.filter((file) => readFileSync(file, "utf8").includes(text)).sort();
  assert.deepEqual(using("createPrismaCutoverTransitions("), [
    "src/modules/legacy-import/cutover-financial.ts", "src/modules/legacy-import/cutover-state-prisma.repository.ts",
  ], "a unidade sem portão só pode ser usada pela composição");
  assert.deepEqual(using("readFinancial: createFinancialReadiness("), [
    "scripts/legacy-import/cutover-origins.ts", "src/modules/legacy-import/cutover-financial.ts",
  ], "o comando e a composição calculam o parecer");
  assert.match(readFileSync("src/runtime-apps.ts", "utf8"),
    /createPrismaLegacyRollbackService\(prisma, revalidate, reopening, withPrismaReconciliation\(afterOpen\), intake\)/);
  assert.match(readFileSync("src/modules/legacy-import/rollback-authority-prisma.ts", "utf8"),
    /readFacts: \(t0\) => readAfterOpenFacts\(tx, scope\.tenantId, t0\),/);
});
