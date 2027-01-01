import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";

import type { RollbackActor } from "../src/modules/legacy-import/rollback-authority.js";
import { createPrismaLegacyRollbackSources, readRollbackActor } from "../src/modules/legacy-import/rollback-authority-prisma.js";
import { readAfterOpenFacts } from "../src/modules/legacy-import/rollback-facts-prisma.js";
import { createPrismaLegacyRollbackService } from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { planAfterOpenCapture } from "../src/modules/legacy-import/rollback.service.js";

// Só para o cliente do banco ser montado; nenhum teste daqui conecta.
process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:1/unused";
const scope = { tenantId: "tenant", importBatchId: "batch", rollbackId: "rollback" };
const t0 = "2027-01-01T03:00:00.000Z";
const opening = new Date(t0);
const later = new Date("2027-01-01T05:00:00.000Z");
const before = new Date("2026-12-31T00:00:00.000Z");
const money = (value: string) => new Prisma.Decimal(value);

type Rows = Record<string, unknown[]>;
function database(rows: Rows = {}, leases: Record<string, number> = {}, state: Record<string, unknown> = { t0 }) {
  const asked: Record<string, any> = {};
  const model = (name: string) => ({
    async findMany(query: any) { asked[name] = query.where; return rows[name] ?? []; },
    async count(query: any) { asked[name] = query.where; return leases[name] ?? 0; },
  });
  const tx = {
    async $executeRaw() { return 1; },
    async $queryRaw() { return []; },
    legacyCutoverState: { async findFirst(query: any) { asked.state = query.where; return state; } },
    ...Object.fromEntries([
      "custodyEvent", "financialEntry", "impoundPaymentMoneyEvent", "impoundPaymentReceipt", "fiscalDocument", "fiscalCteDocument",
      "fiscalManualDocument", "impoundOutboxEvent", "patioChargeOutbox", "payoutOutboxEvent", "fiscalCteCancelAction", "legacyCutoverEvent",
    ].map((name) => [name, model(name)])),
  };
  return { tx: tx as never, asked };
}

const rows: Rows = {
  custodyEvent: [{ id: "c1", created_at: opening }],
  financialEntry: [
    { id: "in", direction: "in", amount: money("100.10"), created_at: later, deleted_at: null },
    { id: "out", direction: "out", amount: money("30.05"), created_at: later, deleted_at: null },
    { id: "gone", direction: "in", amount: money("999.00"), created_at: before, deleted_at: later },
  ],
  impoundPaymentMoneyEvent: [
    { id: "refund", kind: "refund", gross_cents: 500n, occurred_at: before, receipt: { updated_at: later } },
    { id: "capture", kind: "capture", gross_cents: 700n, occurred_at: later, receipt: { updated_at: later } },
  ],
  impoundPaymentReceipt: [{ id: "receipt", gross_cents: 900n, created_at: later }],
  fiscalDocument: [
    { id: "issued", total_amount: money("10.00"), created_at: before, confirmed_at: later, cancelled_at: null },
    { id: "draft", total_amount: money("20.00"), created_at: later, confirmed_at: null, cancelled_at: null },
  ],
  fiscalManualDocument: [{ id: "paper", created_at: later, voided_at: null }],
};

test("tudo o que o ERP gravou a partir de T0 recebe destino e nada confirmado é repetido", async () => {
  const { tx, asked } = database(rows);
  const facts = await readAfterOpenFacts(tx, scope.tenantId, t0);
  const byRef = Object.fromEntries(facts.map((fact) => [fact.sourceRef, [fact.kind, fact.cents, fact.confirmed, fact.decision]]));
  assert.deepEqual(byRef, {
    c1: ["custody", 0, true, "REENTER_OLD"],
    "entry:in": ["payment", 10010, true, "KEEP_ERP_CONFIRMED"],
    "entry:out": ["payment", -3005, true, "KEEP_ERP_CONFIRMED"],
    "entry:gone": ["payment", 0, true, "KEEP_ERP_CONFIRMED"],
    "online:refund": ["payment", -500, true, "KEEP_ERP_CONFIRMED"],
    "online:capture": ["payment", 700, true, "KEEP_ERP_CONFIRMED"],
    "receipt:receipt": ["payment", 900, true, "KEEP_ERP_CONFIRMED"],
    "service:issued": ["fiscal", 1000, true, "KEEP_ERP_CONFIRMED"],
    "service:draft": ["fiscal", 2000, false, "FIX_FORWARD_ERP"],
    "manual:paper": ["fiscal", 0, true, "KEEP_ERP_CONFIRMED"],
  });
  // Nenhum fato lido some no plano: todos os horários de gravação caem em T0 ou depois.
  const capture = planAfterOpenCapture(scope, t0, facts);
  assert.equal(capture.facts.length, facts.length);
  assert.equal(capture.financeRequired, true);
  assert.deepEqual(asked.custodyEvent, { tenant_id: "tenant", created_at: { gte: opening }, type: { not: "LEGACY_IMPORT" } });
  for (const name of ["financialEntry", "impoundPaymentMoneyEvent", "impoundPaymentReceipt", "fiscalDocument", "fiscalCteDocument", "fiscalManualDocument"]) {
    assert.equal(asked[name].tenant_id, "tenant", name);
    assert.ok(JSON.stringify(asked[name]).includes(`"gte":"${t0}"`), name);
  }
});

test("o dreno exige o limite de duração vencido e nenhum envio reservado", async () => {
  const frozenAt = new Date("2027-01-02T00:00:00Z");
  const drained = (seconds: number | undefined, elapsed: number, leases?: Record<string, number>) => {
    const { tx } = database({}, leases);
    const now = () => new Date(frozenAt.getTime() + elapsed * 1000);
    return createPrismaLegacyRollbackSources({ maxWorkSeconds: seconds, now }).afterOpen(tx, scope, "u").verifyDrain(frozenAt);
  };
  assert.equal(await drained(undefined, 1e6), false);
  assert.equal(await drained(600, 599), false);
  assert.equal(await drained(600, 600), true);
  for (const name of ["patioChargeOutbox", "payoutOutboxEvent", "fiscalCteDocument", "fiscalCteCancelAction", "fiscalDocument"]) {
    assert.equal(await drained(600, 700, { [name]: 1 }), false, name);
  }
});

test("destino no ERP é o próprio fato ainda gravado; destino no sistema antigo exige prova externa", async () => {
  const { tx } = database(rows);
  const sources = createPrismaLegacyRollbackSources().afterOpen(tx, scope, "u");
  const { facts } = planAfterOpenCapture(scope, t0, await sources.readFacts(t0));
  const kept = facts.find((fact) => fact.decision === "KEEP_ERP_CONFIRMED")!;
  const returning = facts.find((fact) => fact.decision === "REENTER_OLD")!;
  assert.equal(await sources.verifyReentry(kept, kept.factRef), true);
  assert.equal(await sources.verifyReentry(kept, "outra_referencia"), false);
  assert.equal(await sources.verifyReentry({ ...kept, decision: "FIX_FORWARD_ERP" }, kept.factRef), false);
  assert.equal(await sources.verifyReentry({ ...kept, factRef: "sumiu" }, "sumiu"), false);
  assert.equal(await sources.verifyReentry(returning, "legado_1"), false);
  assert.equal(await sources.verifyReentry(returning, returning.factRef), false);
  const proven = createPrismaLegacyRollbackSources({
    evidence: { verifyLegacyReentry: async (_tx, _scope, factRef, ref) => factRef === returning.factRef && ref === "legado_1" },
  }).afterOpen(tx, scope, "u");
  assert.equal(await proven.verifyReentry(returning, "legado_1"), true);
  assert.equal(await proven.verifyReentry(returning, "legado_2"), false);
  assert.equal(await sources.readReconciliation({ ...scope, captureRef: "x", captureDigest: "x", totalCents: 0, factRefs: [] }), undefined);
});

test("reabertura do sistema antigo exige gestor vigente e confirmação técnica provada", async () => {
  const people: Record<string, RollbackActor> = {
    platform: { platformOperator: true, finance: false, groupManager: true, identityId: "p1" },
    manager: { platformOperator: false, finance: false, groupManager: true, identityId: "p2" },
  };
  const { tx } = database({ legacyCutoverEvent: [{ event_type: "PLATFORM_APPROVED", actor_user_id: "platform" }] });
  const readActor = async (_tx: unknown, _tenant: string, userId: string) =>
    people[userId] ?? { platformOperator: false, finance: false, groupManager: false, identityId: null };
  const { reopening } = createPrismaLegacyRollbackSources({ readActor });
  assert.equal(await reopening.revalidateGroupManager(tx, scope, "manager"), true);
  assert.equal(await reopening.revalidateGroupManager(tx, scope, "platform"), false);
  assert.equal(await reopening.revalidateGroupManager(tx, scope, "other"), false);
  assert.equal(await reopening.verifyTechnicalConfirmation(tx, scope, "ok"), false);
  const proven = createPrismaLegacyRollbackSources({ evidence: { verifyTechnicalConfirmation: async (_tx, _scope, ref) => ref === "ok" } });
  assert.equal(await proven.reopening.verifyTechnicalConfirmation(tx, scope, "ok"), true);
  assert.equal(await proven.reopening.verifyTechnicalConfirmation(tx, scope, "no"), false);
});

test("o ensaio que libera a volta vem do lote corrente e precisa de referência válida", async () => {
  const read = (measurement: unknown) => {
    const { tx, asked } = database({}, {}, { rehearsal_measurement: measurement });
    return createPrismaLegacyRollbackSources().intake.readPreOpenRehearsal(tx, scope, []).then((ref) => ({ ref, where: asked.state }));
  };
  assert.deepEqual(await read({ execution_ref: "ensaio_2" }), {
    ref: "ensaio_2", where: { tenant_id: "tenant", import_batch_id: "batch", is_current: true },
  });
  for (const value of [null, {}, [], { execution_ref: "" }, { execution_ref: "caminho/ensaio" }, { execution_ref: 7 }]) {
    assert.equal((await read(value)).ref, undefined);
  }
});

test("com a organização congelada, o Financeiro só renova o carimbo que deixou de valer", async () => {
  const ledger: any[] = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED", "WRITES_FROZEN"].map((event_type, index) => ({
    event_type, phase: "AFTER_OPEN", sequence_no: index + 1, metadata: {}, client_action_id: `a${index}`, integrity_sha256: String(index + 1),
    previous_hash: index ? String(index) : null, actor_user_id: event_type === "FINANCE_APPROVED" ? "finance" : "other",
    tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, rollback_id: scope.rollbackId, source_occurred_at: later,
  }));
  const written: any[] = [];
  const tx = {
    async $executeRaw() { return 1; },
    async $queryRaw() { return [{ phase: "AFTER_OPEN", operational_mode: "FROZEN_FOR_ROLLBACK", import_batch_id: scope.importBatchId, t0 }]; },
    legacyCutoverEvent: { async findMany() { return ledger; }, async createMany({ data }: any) { written.push(...data); } },
  };
  const service = (standing: boolean) => createPrismaLegacyRollbackService(
    { async $transaction(run: any) { return run(tx); } } as never, undefined, undefined, undefined, {
      revalidateStamp: async (_tx, _scope, stamp) => stamp.actorUserId === "finance" ? standing : true,
      readPreOpenRehearsal: async () => undefined,
    });
  const context = { actorUserId: "finance2", reasonCode: "legacy_rollback_approved", reasonNote: "", clientActionId: "renew" };
  const renew = (standing: boolean) =>
    service(standing).approveRollback(scope.tenantId, scope.importBatchId, scope.rollbackId, "FINANCE_APPROVED", context);
  await assert.rejects(renew(true), { reason: "legacy_rollback_invalid_transition" });
  assert.equal(written.length, 0);
  assert.equal((await renew(false)).status, "FINANCE_APPROVED");
  assert.equal(written.length, 1);
});

test("sem volta em curso, só quem pode abrir uma recebe o lote corrente, e só na janela certa", async () => {
  const actorOf = (platformOperator: boolean): RollbackActor => ({ platformOperator, finance: true, groupManager: true, identityId: "p" });
  const read = (phase: string, operational_mode: string, platform: boolean) => {
    const tx = {
      async $executeRaw() { return 1; },
      async $queryRaw() { return [{ phase, operational_mode, import_batch_id: scope.importBatchId,
        t0: operational_mode === "PREPARING" ? null : t0 }]; },
      legacyCutoverEvent: { async findFirst() { return null; } },
    };
    return createPrismaLegacyRollbackService({ async $transaction(run: any) { return run(tx); } } as never,
      undefined, undefined, undefined, {
        revalidateStamp: async () => false, readPreOpenRehearsal: async () => undefined, readActor: async () => actorOf(platform),
      }).readCurrent(scope.tenantId, "u");
  };
  const open = await read("AFTER_OPEN", "OPEN", true);
  assert.deepEqual([open?.batchId, open?.rollbackId, open?.state.status, open?.actions], ["batch", null, "NOT_REQUESTED", ["REQUEST"]]);
  assert.deepEqual((await read("BEFORE_OPEN", "FROZEN_FOR_LOAD", true))?.actions, ["REQUEST"]);
  assert.equal(await read("AFTER_OPEN", "OPEN", false), null);
  assert.equal(await read("BEFORE_OPEN", "PREPARING", true), null);
});

test("ler a marca de gestor devolve o contexto de identidade que estava no banco, com sucesso ou com erro", async () => {
  for (const failure of [undefined, new Error("marks_unavailable")]) {
    const context: Record<string, string> = { "app.current_identity_id": "identity-before" };
    let during: string | undefined;
    const list = (rows: unknown[]) => ({ findMany: async () => rows });
    const tx = {
      async $executeRaw(sql: TemplateStringsArray, ...values: string[]) {
        if (values.length === 2) context[values[0]!] = values[1]!;
        return 1;
      },
      async $queryRaw(sql: TemplateStringsArray) {
        return sql.join("").includes("current_setting")
          ? [{ identityId: context["app.current_identity_id"] }] : [{ identity_id: "identity-actor" }];
      },
      user: { findFirst: async () => ({ status: "active", local_auth_credentials: [] }) },
      userRoleAssignment: { ...list([{ role: { id: "role", key: "finance" } }]), count: async () => 0 },
      userAccessScope: list([]), rolePermission: list([]), userPermissionGrant: list([]),
      economicGroupManager: { async findMany() {
        during = context["app.current_identity_id"];
        if (failure) throw failure;
        return [];
      } },
      authIdentityLink: { findUnique: async () => ({ identity_id: "identity-actor" }) }, economicGroupMember: list([]),
    };
    const read = readRollbackActor(tx as never, scope.tenantId, "user", later);
    if (failure) await assert.rejects(read, failure);
    else assert.deepEqual(await read, { platformOperator: false, finance: true, groupManager: false, identityId: "identity-actor" });
    assert.equal(during, "identity-actor", "a marca é lida como a própria pessoa");
    assert.equal(context["app.current_identity_id"], "identity-before");
  }
});
