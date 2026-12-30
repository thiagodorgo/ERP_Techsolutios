import assert from "node:assert/strict";
import { test } from "node:test";

import {
  main, openingAuthorized, readTransitionRequest, runCutoverTransition, type TransitionAction, type TransitionRequest,
} from "../scripts/legacy-import/cutover-transition.js";
import { readyCutoverPackage } from "./helpers/cutover-package-evidence.js";
import { finalEvidenceFor } from "./helpers/m04-financial-cutover-evidence.js";
import { m09PersistedFixture } from "./helpers/m09-persisted-evidence.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const batchId = "22222222-2222-4222-8222-222222222222";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const identity = {
  batch_ref: batchId, snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "v1", transformer_version: "v2",
};
const t0 = "2027-01-03T00:00:00.000Z";
const now = new Date("2027-01-03T12:00:00.000Z");
const { pkg, pin } = readyCutoverPackage({ organization_ref: "organization-a", ...identity });
const authorization = {
  identity: pin.identity, package_integrity_sha256: pin.integrity_sha256, valid_until_utc: "2027-01-04T00:00:00.000Z",
  used_at: null, unanimous_joint: true, owner_order: true,
};
const request: TransitionRequest = { tenantId, batchId, identity, actorUserId, t0 };
const m09 = m09PersistedFixture(tenantId, batchId, identity);
const opening = { ...request, opening: { financial: finalEvidenceFor(identity, batchId), pkg, pin, authorization, m09: m09.input } };

/** Só o banco é inventado: a transição, o portão financeiro e o pacote são os do produto. */
function database(snapshot = m09.snapshot) {
  let state: Record<string, unknown> | null = null;
  let audits = 0;
  let clock = 1_000;
  let leases = 0;
  const count = async ({ where }: { where: Record<string, unknown> }) => { assert.equal(where.tenant_id, tenantId); return 0; };
  const client = { async $transaction(work: (tx: unknown) => Promise<unknown>) {
    let staged = state;
    let staging = audits;
    const queues = new Proxy({}, { get: (_target, name) => name === "then" ? undefined : { count } }) as Record<string, unknown>;
    const tx = Object.assign(Object.create(queues), {
      async $executeRaw() { return 1; },
      async $queryRaw(sql: TemplateStringsArray) {
        if (sql.join("").includes("AS snapshot")) return [{ snapshot }];
        return sql.join("").includes("legacy_cutover_admissions") ? [{ active: 0n }] : staged ? [{ ...staged, observed_at: new Date(clock) }] : [];
      },
      legacyImportBatch: { findFirst: async () => ({ id: batchId, dry_run: false, transformer_version: "v2" }) },
      legacyImportTenantLease: { count: async ({ where }: { where: Record<string, unknown> }) => { assert.equal(where.tenant_id, tenantId); return leases; } },
      legacyCutoverState: {
        async create({ data }: { data: Record<string, unknown> }) { staged = { ...data, prepared_at: new Date(clock) }; },
        async findFirst() { return { import_batch_id: batchId }; },
        async updateMany({ data }: { data: Record<string, unknown> }) { staged = { ...staged, ...data }; return { count: 1 }; },
      },
      legacyReconciliationResult: { findFirst: async () => ({ id: "resultado" }) },
      auditLog: { async create() { staging++; } },
    });
    const result = await work(tx);
    [state, audits] = [staged, staging];
    return result;
  } };
  return { client: client as never, mode: () => state?.operational_mode, rehearsal: () => state?.rehearsal_measurement, audits: () => audits, wait: (ms: number) => { clock += ms; }, lease: (value: number) => { leases = value; } };
}

const operator = async () => ({ platformOperator: true, finance: false, groupManager: false, identityId: null });
const step = (db: ReturnType<typeof database>, action: TransitionAction, received = request, change = {}) =>
  runCutoverTransition(db.client, action, received, { apply: true, covered: true, maximumWorkSeconds: 60, now: () => now, readActor: operator, ...change });

test("o ensaio seco faz a transição inteira e não deixa nada gravado", async () => {
  const db = database();
  assert.deepEqual(await step(db, "prepare", request, { apply: false }), { applied: false, mode: "PREPARING", version: 1 });
  assert.deepEqual([db.mode(), db.audits()], [undefined, 0]);
  assert.deepEqual(await step(db, "prepare"), { applied: true, mode: "PREPARING", version: 1 });
  assert.deepEqual([db.mode(), db.audits()], ["PREPARING", 1]);
});

test("preparar, congelar e abrir, cada passo só depois do anterior", async () => {
  const db = database();
  await assert.rejects(step(db, "freeze"), /cutover_not_preparing/);
  await step(db, "prepare");
  await assert.rejects(step(db, "freeze"), /cutover_preparation_pending/);
  db.wait(60_001);
  await assert.rejects(step(db, "freeze", request, { maximumWorkSeconds: undefined }), /cutover_lifetime_unverified/);
  db.lease(1);
  await assert.rejects(step(db, "freeze"), /cutover_previous_work_pending/);
  db.lease(0);
  assert.equal((await step(db, "freeze")).mode, "FROZEN_FOR_LOAD");
  await assert.rejects(step(db, "open"), /cutover_opening_blocked/);
  assert.equal((await step(db, "open", opening, { apply: false })).mode, "OPEN");
  assert.equal(db.mode(), "FROZEN_FOR_LOAD");
  assert.equal((await step(db, "open", opening)).mode, "OPEN");
  assert.equal(db.audits(), 3);
});

test("abrir antes de T0 é recusado: o que fosse gravado até ele ficaria fora da captura da volta", async () => {
  const db = database();
  await step(db, "prepare");
  db.wait(60_001);
  await step(db, "freeze");
  await assert.rejects(step(db, "open", opening, { now: () => new Date(Date.parse(t0) - 1) }), /transition_opens_before_t0/);
  assert.equal(db.mode(), "FROZEN_FOR_LOAD");
});

test("o congelamento guarda os tempos do ensaio de aceite; sem eles, nada é inventado", async () => {
  const rehearsal = { execution_ref: "ensaio_2", phase_durations_ms: [1, 2], tests_and_acceptance_ms: 3, agreed_window_ms: 4 };
  for (const measured of [undefined, rehearsal]) {
    const db = database();
    await step(db, "prepare");
    db.wait(60_001);
    await step(db, "freeze", { ...request, ...(measured && { rehearsal: measured }) });
    assert.deepEqual(db.rehearsal(), measured);
  }
  const freeze = { tenantId, batchId, identity, actorUserId, t0 };
  await assert.rejects(readTransitionRequest("freeze", { ...freeze, rehearsal_origins: {} }), /transition_rehearsal_missing/);
  await assert.rejects(readTransitionRequest("freeze", { ...freeze, rehearsal_origins: { outro: "a.json" } }), /cutover_origins_index_invalid/);
  await assert.rejects(readTransitionRequest("prepare", { tenantId, batchId, identity, actorUserId, rehearsal_origins: {} }), /transition_request_invalid/);
});

test("quem não opera a plataforma, ou código sem a trava conferida, não muda nada", async () => {
  const db = database();
  for (const change of [{ readActor: async () => ({ ...await operator(), platformOperator: false }) }, { covered: false }]) {
    await assert.rejects(step(db, "prepare", request, change), /cutover_approval_missing/);
  }
  assert.equal(db.mode(), undefined);
});

test("a abertura cai sem ordem do dono, com autorização vencida, usada, de outro corte ou pacote adulterado", async () => {
  assert.equal(openingAuthorized(opening, now), true);
  const parts = opening.opening;
  for (const [name, changed] of Object.entries({
    "sem ordem do dono": { ...parts, authorization: { ...authorization, owner_order: false } },
    "sem junta unânime": { ...parts, authorization: { ...authorization, unanimous_joint: false } },
    "vencida": { ...parts, authorization: { ...authorization, valid_until_utc: "2027-01-03T11:00:00.000Z" } },
    "usada": { ...parts, authorization: { ...authorization, used_at: t0 } },
    "pacote adulterado": { ...parts, pkg: { ...(pkg as object), window_ms: 2 } },
    "sem aprovação": { ...parts, pin: undefined },
  })) assert.equal(openingAuthorized({ ...opening, opening: changed }, now), false, name);
  assert.equal(openingAuthorized({ ...opening, identity: { ...identity, snapshot_sha256: "9".repeat(64) } }, now), false);
  assert.equal(openingAuthorized(request, now), false);
});

test("evidência financeira de outro lote bloqueia a abertura já autorizada", async () => {
  const db = database();
  await step(db, "prepare");
  db.wait(60_001);
  await step(db, "freeze");
  const other = { ...opening, opening: { ...opening.opening, financial: finalEvidenceFor(identity, tenantId) } };
  await assert.rejects(step(db, "open", other), /cutover_financial_blocked/);
});

test("a abertura recalcula M09 na mesma transação e uma cadeia rompida preserva o estado congelado", async () => {
  const snapshot = structuredClone(m09.snapshot);
  const db = database(snapshot);
  await step(db, "prepare");
  db.wait(60_001);
  await step(db, "freeze");
  snapshot.processes.length = 0;
  await assert.rejects(step(db, "open", opening), /cutover_opening_blocked/);
  assert.equal(db.mode(), "FROZEN_FOR_LOAD");
  assert.equal(db.audits(), 2, "o ato recusado não acrescenta auditoria de abertura");
  snapshot.processes.push(...m09.snapshot.processes);
  assert.equal((await step(db, "open", opening)).mode, "OPEN");
  assert.equal(db.audits(), 3);
});

test("pedido fora do formato é recusado, e só a abertura lê os cinco arquivos", async () => {
  const base = { tenantId, batchId, identity, actorUserId };
  const read = async (path: string) => path;
  assert.deepEqual(await readTransitionRequest("prepare", base, read), base);
  const files = { financial_evidence: "a", package: "b", approval: "c", authorization: "d", m09_evidence: "e" };
  assert.deepEqual((await readTransitionRequest("open", { ...base, t0, ...files }, read)).opening, { financial: "a", pkg: "b", pin: "c", authorization: "d", m09: "e" });
  for (const [action, input] of [
    ["prepare", { ...base, t0 }], ["prepare", { ...base, coverageApproved: true }], ["prepare", { ...base, identity: { ...identity, batch_ref: "outro" } }],
    ["freeze", base], ["freeze", { ...base, t0: "03/01/2027" }], ["open", { ...base, t0 }], ["prepare", null],
  ] as const) await assert.rejects(readTransitionRequest(action, input, read), /transition_request_invalid/);
});

test("o comando recusa produção, banco remoto e uso errado antes de ler o pedido", async () => {
  await assert.rejects(main(["prepare", "x.json"], { NODE_ENV: "production" }), /evidence_production_forbidden/);
  await assert.rejects(main(["--apply", "prepare", "x.json"], { DATABASE_URL: "postgresql://u:p@banco.exemplo.com/erp" }), /evidence_database_not_disposable/);
  for (const args of [[], ["--execute", "prepare", "x.json"], ["prepare"], ["prepare", "x.json", "--apply"]]) {
    await assert.rejects(main(args, {}), /transition_usage/);
  }
});
