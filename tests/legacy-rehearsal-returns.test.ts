import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { FINGERPRINT_TABLES, type LoadFingerprint } from "../scripts/legacy-import/load-fingerprint.js";
import { copyDatabase, readLocalDatabase } from "../scripts/legacy-import/operational-evidence.js";
import {
  buildReturnProof, keepingOthersUnchanged, openCopy, readMaxWorkSeconds, readTechnicalConfirmation, runReturn, runReturnOnCopy, type ReturnRequest,
} from "../scripts/legacy-import/rehearsal-returns.js";
import { validateRollbackProof } from "../src/modules/legacy-import/cutover-gates.js";
import { finalEvidenceFor } from "./helpers/m04-financial-cutover-evidence.js";
import { openWithoutGates, prepareReturnCopy } from "./helpers/rehearsal-return-copy.js";
import { createRollbackDrillMemory } from "./helpers/rollback-drill-memory.js";

type Row = Record<string, any>;
const T0 = "2027-01-03T00:00:00.000Z";

/** O banco em memória do ensaio da volta, com as tabelas que a leitura de fatos do produto também consulta. */
async function copy(withFinancialReport = false, earlierEntries: Row[] = []) {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const people = { platform: randomUUID(), group: randomUUID(), finance: randomUUID() };
  const entries: Row[] = [...earlierEntries];
  const memory = createRollbackDrillMemory(tenantId, batchId, { custody: [], payments: [], fiscal: [], dispatches: [] });
  const none = { async findMany() { return []; }, async count() { return 0; } };
  const db = { $transaction: (run: (tx: unknown) => unknown, options?: never) => memory.$transaction((tx) => {
    const known: Row = {
      custodyEvent: none, impoundPaymentReceipt: none, fiscalDocument: none,
      legacyCutoverState: { ...tx.legacyCutoverState, findFirst: tx.legacyCutoverState.findFirstOrThrow },
      financialAccount: { async create() { return { id: randomUUID() }; } },
      financialEntry: {
        async create({ data }: Row) {
          assert.equal(data.tenant_id, tenantId);
          entries.push({ id: randomUUID(), deleted_at: null, ...data, amount: { mul: () => ({ toNumber: () => Math.round(Number(data.amount) * 100) }) } });
        },
        async findMany({ where }: Row) {
          assert.equal(where.tenant_id, tenantId);
          return entries.filter((row) => row.created_at >= where.OR[0].created_at.gte);
        },
      },
    };
    return run(new Proxy(tx as object, { get: (target, name) => known[name as string] ?? (target as Row)[name as string] ?? none })) as never;
  }, options) } as unknown as PrismaClient;
  const request: ReturnRequest = {
    tenantId, executionRef: "ensaio_1", people, confirmationRef: "confirmacao_1", maxWorkSeconds: 0.02,
    identity: {
      batch_ref: batchId, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
      approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
    },
  };
  await prepareReturnCopy(db, request, batchId, T0, withFinancialReport ? finalEvidenceFor(request.identity, batchId).snapshot : undefined);
  const readActor = async (_tx: unknown, tenant: string, userId: string) => {
    assert.equal(tenant, tenantId);
    return { platformOperator: userId === people.platform, groupManager: userId === people.group, finance: userId === people.finance, identityId: userId };
  };
  const readFingerprint = async () => ({
    ...Object.fromEntries(Object.keys(FINGERPRINT_TABLES).map((table) => [table, { rows: "2", cents: "0", sha256: "d".repeat(64) }])),
    financial_entries: { rows: String(entries.length), cents: "0", sha256: "e".repeat(64) },
  }) as LoadFingerprint;
  return { db, batchId, request, entries, options: { readActor, readFingerprint, open: openWithoutGates(db, request) } };
}
const passed = (captured: number) => ({ status: "passed", reason: null, captured, replayed: captured, differences: [] });

test("volta antes de abrir: chega ao fim com o ERP fechado e não roda duas vezes na mesma cópia", async () => {
  const { db, request, options } = await copy();
  assert.deepEqual(await runReturn("return_pre_open", db, request, options), passed(0));
  await assert.rejects(runReturn("return_pre_open", db, request, options), { reason: "return_copy_not_frozen" });
});

test("volta depois de abrir: captura o instante da abertura e o posterior, remede e conclui", async () => {
  const { db, request, entries, options } = await copy();
  assert.deepEqual(await runReturn("return_post_open", db, request, options), passed(2));
  assert.deepEqual(entries.map((row) => row.created_at.getTime() - Date.parse(T0)), [-1, 0, 1000]);
});

test("registro que mudou durante a volta reprova com a diferença", async () => {
  for (const phase of ["return_pre_open", "return_post_open"] as const) {
    const { db, request, options } = await copy();
    let reads = 0;
    const readFingerprint = async () => {
      const value = await options.readFingerprint();
      return reads++ ? { ...value, process_charges: { rows: "1", cents: "0", sha256: "d".repeat(64) } } : value;
    };
    const record = await runReturn(phase, db, request, { ...options, readFingerprint });
    assert.deepEqual([record.status, record.reason, record.differences[0]?.table], ["failed", "return_changed_data", "process_charges"]);
  }
});

test("carga gravada depois de T0 aparece na captura e reprova, em vez de passar como operação", async () => {
  const loaded = { id: randomUUID(), direction: "in", created_at: new Date(T0), deleted_at: null, amount: { mul: () => ({ toNumber: () => 500 }) } };
  const { db, request, options } = await copy(false, [loaded]);
  const record = await runReturn("return_post_open", db, request, options);
  assert.deepEqual([record.status, record.reason, record.captured], ["failed", "return_capture_unexpected", 3]);
});

test("pessoa sem a alçada reprova com o motivo do produto, e cópia de outro corte é recusada", async () => {
  const wrong = await copy();
  const people = { ...wrong.request.people, group: randomUUID() };
  assert.equal((await runReturn("return_pre_open", wrong.db, { ...wrong.request, people }, wrong.options)).reason, "legacy_rollback_not_approved");
  const other = await copy();
  await assert.rejects(runReturn("return_pre_open", other.db, { ...other.request, identity: { ...other.request.identity, snapshot_sha256: "9".repeat(64) } }, other.options),
    { reason: "return_copy_not_frozen" });
});

test("a cópia só abre com a evidência financeira aprovada, a cobertura medida e quem opera a plataforma", async () => {
  const gated = async (read: (batchId: string, request: ReturnRequest) => unknown, covered = true, people?: Partial<ReturnRequest["people"]>) => {
    const { db, batchId, request, options } = await copy(true);
    const asked = { ...request, people: { ...request.people, ...people } };
    const open = openCopy(db, asked, async () => read(batchId, request), { readActor: options.readActor, covered: async (head) => {
      assert.equal(head, request.identity.approved_head);
      return covered;
    } });
    return (await runReturn("return_post_open", db, asked, { ...options, open })).reason;
  };
  const evidence = (batchId: string, { identity }: ReturnRequest) => finalEvidenceFor(identity, batchId);
  assert.equal(await gated(() => undefined), "cutover_financial_blocked");
  assert.equal(await gated((batchId, request) => ({ ...evidence(batchId, request), mode: "rehearsal1" })), "cutover_financial_blocked");
  assert.equal(await gated(evidence, false), "cutover_approval_missing");
  assert.equal(await gated(evidence, true, { platform: randomUUID() }), "cutover_approval_missing");
  // Aberta pelo portão, a volta para na conciliação: este retrato traz dinheiro sem as linhas de acervo dele, e nada há para reler.
  // O retrato cujo dinheiro está no acervo conclui: `legacy-rollback-real-gate-return.test.ts`.
  assert.equal(await gated(evidence), "legacy_rollback_reconciliation_pending");
});

test("mudança em outra organização reprova a volta que chegou ao fim", async () => {
  const one = { ...Object.fromEntries(Object.keys(FINGERPRINT_TABLES).map((table) => [table, { rows: "2", cents: "0", sha256: "d".repeat(64) }])) } as LoadFingerprint;
  const changed = { ...one, financial_entries: { rows: "3", cents: "0", sha256: "d".repeat(64) } };
  const measure = (...reads: Record<string, LoadFingerprint>[]) =>
    keepingOthersUnchanged(async () => new Map(Object.entries(reads.shift()!)), async () => passed(2) as never);
  assert.deepEqual(await measure({ b: one, c: one }, { b: one, c: one }), { ...passed(2), otherOrganizations: 2 });
  for (const after of [{ b: one, c: changed }, { b: one }, { b: one, c: one, d: one }, { b: one, d: one }] as Record<string, LoadFingerprint>[]) {
    const record = await measure({ b: one, c: one }, after);
    assert.deepEqual([record.status, record.reason, record.captured], ["failed", "return_changed_other_organization", 2]);
  }
});

test("o recibo da volta sai no formato que o portão confere, e só de volta que passou", async () => {
  const { request: { identity } } = await copy();
  const [start, end] = ["2027-01-03T00:00:00.000Z", "2027-01-03T00:10:00.000Z"];
  const record = { ...passed(2), otherOrganizations: 1 } as const;
  const proof = (change: object = {}, from = start) => buildReturnProof("return_post_open", identity, { ...record, ...change } as never, from, end);
  assert.equal(validateRollbackProof(proof(), "post_open").status, "passed");
  assert.equal(validateRollbackProof(proof(), "pre_open").status, "blocked");
  assert.equal(proof().other_organizations_compared, "1");
  assert.throws(() => proof({ status: "failed" }), { reason: "return_proof_without_pass" });
  assert.throws(() => proof({ replayed: 1 }), { reason: "return_proof_invalid" });
  assert.throws(() => proof({}, "2027-01-04T00:00:00.000Z"), { reason: "return_proof_invalid" });
});

test("a confirmação técnica só vale para a organização e a execução que ela cita", async () => {
  const record = { organization_ref: "organizacao", execution_ref: "ensaio_1", confirmation_ref: "confirmacao_1" };
  const read = (value: unknown) => readTechnicalConfirmation("arquivo", "organizacao", "ensaio_1", async () => value);
  assert.equal(await read(record), "confirmacao_1");
  for (const value of [null, { ...record, execution_ref: "ensaio_2" }, { ...record, organization_ref: "outra" }, { ...record, confirmation_ref: "a/b" }, { ...record, extra: 1 }]) {
    await assert.rejects(read(value), { reason: "return_confirmation_invalid" });
  }
  assert.equal(readMaxWorkSeconds("900"), 900);
  for (const value of [undefined, "", "59", "86401", "60.5", "x"]) assert.throws(() => readMaxWorkSeconds(value), { reason: "return_max_work_seconds_required" });
});

test("cada volta só aceita o banco descartável dela, e a origem nunca é um deles", async () => {
  const local = "postgresql://u:s@127.0.0.1:5432/";
  assert.ok(readLocalDatabase(`${local}erp_return_pre_drill`, "return_pre"));
  assert.ok(readLocalDatabase(`${local}erp_return_post_drill`, "return_post"));
  for (const [name, use] of [["erp_return_pre_drill", "source"], ["erp_return_post_drill", "return_pre"], ["erp", "return_post"], ["", "source"]] as const) {
    assert.throws(() => readLocalDatabase(local + name, use), { reason: "evidence_database_not_disposable" });
  }
  const { request } = await copy();
  await assert.rejects(runReturnOnCopy("return_pre_open", new URL(`${local}erp`), request, async () => undefined, {}), { reason: "evidence_database_invalid" });
  await assert.rejects(runReturnOnCopy("return_post_open", new URL(`${local}erp`), request, async () => undefined, { ERP_RETURN_POST_URL: "postgresql://u:s@banco.exemplo/erp_return_post_drill" }),
    { reason: "evidence_database_not_disposable" });
});

test("a cópia liga os dois processos e falha se qualquer lado falhar", async () => {
  const url = (name: string) => new URL(`postgresql://u:s@127.0.0.1:5432/${name}`);
  const node = (code: string) => [process.execPath, "-e", code] as const;
  // Cada processo recebe o servidor e o banco conferidos; a senha não passa pela linha de comando.
  const dump = node("if(process.env.PGDATABASE!=='erp')process.exit(4);process.stdout.write('x'.repeat(200000))");
  const restore = node("let n=0;process.stdin.on('data',c=>n+=c.length).on('end',()=>process.exit(n===200000&&process.env.PGDATABASE==='erp_return_pre_drill'?0:5))");
  await copyDatabase(url("erp"), url("erp_return_pre_drill"), { dump, restore });
  for (const commands of [
    { dump: node("process.exit(3)"), restore: node("process.stdin.resume()") },
    { dump, restore: node("process.stdin.resume();process.stdin.on('end',()=>process.exit(3))") },
  ]) await assert.rejects(copyDatabase(url("erp"), url("erp_return_pre_drill"), commands), { reason: "evidence_copy_failed" });
});
