import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";

import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL;
// Nome único desta suíte (um processo por arquivo no `node --test`) — escopo da barreira.
const applicationName = buildApplicationName("cutover-writer");

if (!connectionString) {
  throw new Error("DATABASE_URL obrigatória na janela PostgreSQL");
} else {
  // ANTES de qualquer import da aplicação: o modo fica fixo e o bootstrap o ASSERTA (lição do #357).
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const connection = withApplicationName(connectionString, applicationName);
  process.env.DATABASE_URL = connection;

  test("T-2912-01-db início sob trava, auditoria indivisível e aprovação revogada", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "preparing", new Date());
      const { tenantId } = s;
      const batchId = randomUUID();
      const scope = { tenantId, batchId, identity };
      await h.withTenantRls(h.client, tenantId, async (tx) => {
        await tx.$executeRaw`
          INSERT INTO public.legacy_import_batches
            (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
          VALUES (${batchId}::uuid, ${tenantId}::uuid, 'fixture', 'v1', 'v2', 'v1', 'archive')
        `;
      });
      const { createPrismaCutoverTransitions } = await import("../src/modules/legacy-import/cutover-state-prisma.repository.js");
      const { createPrismaCutoverAdmission } = await import("../src/modules/legacy-import/cutover-admission-prisma.js");
      let actorId = randomUUID();
      let approved = true;
      let lifetimeVerified = false;
      let financial: unknown = { overall: "blocked", blockers: ["pendente"] };
      const transitions = createPrismaCutoverTransitions(h.client, {
        async readApproval() {
          return approved ? { ...scope, actorId, t0, coverageApproved: true, openingApproved: true } : undefined;
        },
        async readPreviousWork() {
          return lifetimeVerified ? { maximumLifetimeMs: 100, previousJobs: 0, previousDispatches: 0 } : {};
        },
        async readFinancial() { return financial; },
      });
      const state = () => h.withTenantRls(h.client, tenantId, async (tx) => ({
        rows: await tx.legacyCutoverState.findMany({ where: { tenant_id: tenantId, is_current: true } }),
        audit: await tx.auditLog.count({ where: { tenant_id: tenantId, entity_id: batchId } }),
      }));
      await assert.rejects(transitions.prepare(scope), { code: "P2003" });
      assert.deepEqual(await state(), { rows: [], audit: 0 });
      actorId = s.userId;
      await transitions.prepare(scope);
      const preparing = await state();
      assert.equal(preparing.rows[0]?.operational_mode, "PREPARING");
      assert.ok(preparing.rows[0]?.prepared_at instanceof Date);
      assert.equal(preparing.audit, 1);
      await assert.rejects(h.withTenantRls(h.client, tenantId, (tx) => tx.$executeRaw`
        UPDATE public.legacy_cutover_states SET prepared_at = NULL
        WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
      `), /legacy_cutover_states_preparing_chk/);
      await assert.rejects(h.withTenantRls(h.client, tenantId, (tx) => tx.$executeRaw`
        UPDATE public.legacy_cutover_states SET policy_version = -1
        WHERE tenant_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
      `), /legacy_cutover_states_policy_version_chk/);
      assert.deepEqual(await state(), preparing);
      const admission = createPrismaCutoverAdmission(h.client);
      const admitted = await admission.begin(tenantId, "job");
      assert.ok(admitted);
      await assert.rejects(transitions.freeze(scope), /cutover_lifetime_unverified/);
      approved = false;
      await assert.rejects(transitions.freeze(scope), /cutover_approval_missing/);
      assert.deepEqual(await state(), preparing);

      // Fixa o instante sintético da preparação para provar o prazo sem esperar o relógio.
      await h.withTenantRls(h.client, tenantId, (tx) => tx.legacyCutoverState.update({
        where: { tenant_id_import_batch_id: { tenant_id: tenantId, import_batch_id: batchId } },
        data: { prepared_at: new Date("2000-01-01T00:00:00.000Z") },
      }));
      approved = true;
      lifetimeVerified = true;
      assert.deepEqual(await transitions.freeze(scope), { mode: "FROZEN_FOR_LOAD", version: 2 });
      const frozen = await state();
      assert.equal(frozen.rows[0]?.t0, t0);
      assert.equal(frozen.audit, 2);
      await assert.rejects(transitions.open(scope), /cutover_drain_pending/);
      assert.deepEqual(await state(), frozen);
      await admission.complete(tenantId, admitted);
      await assert.rejects(transitions.open(scope), /cutover_financial_blocked/);
      assert.deepEqual(await state(), frozen);
      financial = { overall: "ready", blockers: [] };
      assert.deepEqual(await transitions.open(scope), { mode: "OPEN", version: 3 });
      const opened = await state();
      assert.equal(opened.rows[0]?.phase, "AFTER_OPEN");
      assert.equal(opened.rows[0]?.t0, t0);
      assert.equal(opened.audit, 3);
    } finally {
      await h.client.$disconnect();
    }
  });

  test("T-10B-EST-W PG: exclusivo publica T0 antes da leitura e balcão não grava na recusa", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seedCustody(h, "cutover", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, s, "123.45");
      const tenantId = s.tenantId;
      const accountId = await seedAccount(h, tenantId);
      const body = { account_id: accountId, payment_method: "cash", amount: "123.45", client_action_id: randomUUID() };
      const before = await snapshot(h, tenantId, s.processId);
      assert.equal(before.charges, 1);
      const { acquireScopedTransactionLock } = await import("../src/database/financial-period-lock.js");
      const { cutoverLockKey } = await import("../src/modules/legacy-import/cutover-write-gate.js");
      const { createPrismaCutoverAdmission, readPrismaCutoverDrain } =
        await import("../src/modules/legacy-import/cutover-admission-prisma.js");
      const admission = createPrismaCutoverAdmission(h.client);
      assert.equal(await admission.begin(tenantId, "http"), null);
      const batchId = randomUUID();
      let pending!: ReturnType<typeof settle>;
      const settle = () => captureSettled(h.charge.settle(s.actor, s.processId, body));
      await h.withTenantRls(h.client, tenantId, async (tx) => {
        await acquireScopedTransactionLock(tx, cutoverLockKey(tenantId), "exclusive");
        await tx.$executeRaw`
          INSERT INTO public.legacy_import_batches
            (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
          VALUES (${batchId}::uuid, ${tenantId}::uuid, 'frozen-fixture', 'v1', 'v2', 'v1', 'archive')
        `;
        await tx.$executeRaw`
          INSERT INTO public.legacy_cutover_states
            (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
             contract_version, transformer_version, is_current, t0, operational_mode)
          VALUES (${tenantId}::uuid, ${batchId}::uuid, ${identity.batch_ref}, ${identity.snapshot_sha256},
                  ${identity.manifest_sha256}, ${identity.approved_head}, ${identity.contract_version},
                  ${identity.transformer_version}, true, NULL, 'PREPARING')
        `;
      });
      const admittedBeforeFreeze = await admission.begin(tenantId, "http");
      assert.ok(admittedBeforeFreeze);
      await h.withTenantRls(h.client, tenantId, async (tx) => {
        await acquireScopedTransactionLock(tx, cutoverLockKey(tenantId), "exclusive");
        await tx.$executeRaw`
          UPDATE public.legacy_cutover_states SET operational_mode = 'FROZEN_FOR_LOAD', t0 = ${t0}
          WHERE tenant_id = ${tenantId}::uuid AND is_current
        `;
        pending = settle();
        await waitForOwnBlockedStatement(h.client, { applicationName, fragment: "pg_advisory_xact_lock_shared", label: "balcão aguarda virada" });
      });
      const refused = await pending;
      assert.equal(refused.status, "rejected");
      assert.equal((refused.reason as { reason: string }).reason, "cutover_in_progress");
      assert.deepEqual(await snapshot(h, tenantId, s.processId), before);

      const normal = await seedCustody(h, "outside-cutover", new Date(Date.now() - 3_600_000));
      await seedRemoval(h, normal, "123.45");
      const normalAccount = await seedAccount(h, normal.tenantId);
      assert.equal(await admission.begin(normal.tenantId, "job"), null);
      const normalCount = await h.withTenantRls(h.client, normal.tenantId, (tx) =>
        tx.$queryRaw`SELECT count(*) AS active FROM public.legacy_cutover_admissions
          WHERE tenant_id = ${normal.tenantId}::uuid`);
      assert.deepEqual(normalCount, [{ active: 0n }]);
      assert.equal(await admission.begin(tenantId, "dispatch"), undefined);
      const readDrain = () => h.withTenantRls(h.client, tenantId, (tx) =>
        readPrismaCutoverDrain(tx, tenantId), { isolationLevel: "ReadCommitted" });
      assert.deepEqual(await readDrain(), { ready: false, active: 1n });
      await admission.complete(tenantId, admittedBeforeFreeze);
      assert.deepEqual(await readDrain(), { ready: true, active: 0n });
      const normalResult = await h.charge.settle(normal.actor, normal.processId, {
        ...body, account_id: normalAccount, client_action_id: randomUUID(),
      });
      assert.ok(normalResult && normalResult.kind === "settlement");
      assert.equal(normalResult.receipt.amount, "123.45");
      assert.deepEqual(await snapshot(h, tenantId, s.processId), before);

      await h.withTenantRls(h.client, tenantId, async (tx) => {
        await acquireScopedTransactionLock(tx, cutoverLockKey(tenantId), "exclusive");
        await tx.$executeRaw`
          UPDATE public.legacy_cutover_states
          SET phase = 'AFTER_OPEN', operational_mode = 'OPEN'
          WHERE tenant_id = ${tenantId}::uuid AND is_current
        `;
      });
      // Ordem inversa: a quitação já passou pela porta e aguarda o processo.
      let exclusive!: Promise<void>;
      await h.withTenantRls(h.client, tenantId, async (tx) => {
        await tx.$queryRaw`SELECT id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid
          AND id = ${s.processId}::uuid FOR UPDATE`;
        pending = settle();
        await waitForOwnBlockedStatement(h.client, { applicationName, fragment: "impound_processes", label: "balcão já detém compartilhada" });
        exclusive = h.withTenantRls(h.client, tenantId, (other) =>
          acquireScopedTransactionLock(other, cutoverLockKey(tenantId), "exclusive"));
        await waitForOwnBlockedStatement(h.client, { applicationName, fragment: "pg_advisory_xact_lock(", label: "virada aguarda balcão" });
      });
      const [accepted] = await Promise.all([pending, exclusive]);
      assert.equal(accepted.status, "fulfilled");
      const result = accepted.value;
      assert.ok(result && result.kind === "settlement");
      assert.equal(result.receipt.amount, "123.45");

      const beforeRollback = await snapshot(h, tenantId, s.processId);
      await h.withTenantRls(h.client, tenantId, async (tx) => {
        await acquireScopedTransactionLock(tx, cutoverLockKey(tenantId), "exclusive");
        await tx.$executeRaw`
          UPDATE public.legacy_cutover_states
          SET operational_mode = 'FROZEN_FOR_ROLLBACK'
          WHERE tenant_id = ${tenantId}::uuid AND is_current
        `;
      });
      await assert.rejects(h.charge.settle(s.actor, s.processId, {
        ...body, client_action_id: randomUUID(),
      }), { reason: "cutover_in_progress" });
      assert.deepEqual(await snapshot(h, tenantId, s.processId), beforeRollback);
    } finally {
      // A evidência é imutável. A janela descarta a base de integração.
      await h.client.$disconnect();
    }
  });
}

const identity = {
  batch_ref: "fixture-batch-ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
const t0 = "2027-01-01T03:42:15.271Z";
// ---------- harness ----------

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type Actor = ChargeActorContext;
type Seed = { tenantId: string; processId: string; profileId: string; userId: string; actor: Actor };
type Snapshot = {
  charges: number;
  titles: number;
  entries: number;
  acts: number;
  lines: number;
  settled: number;
  adjustments: number;
  settlementEvents: number;
  paid: string;
};

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, { withTenantRls }, { env }, chargeModule] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("../src/config/env.js"),
    import("../src/modules/charging/charge.service.js"),
  ]);

  // ASSERT DO MODO (lição do #357): esta suíte só é prova no caminho prisma. Rodar em memory é verde-cego.
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte fixa CORE_SAAS_PERSISTENCE=prisma ela mesma");

  const client = createPrismaClient(connection);
  const { createPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
  // A tag TEM de ter chegado ao backend: barreira escopada que nunca casa nada é cegueira nova.
  await assertApplicationNamePropagated(client, applicationName);
  return {
    client,
    withTenantRls,
    charge: await chargeModule.createDefaultChargeService(),
    chargeRepository: await createPrismaChargeRepository(),
  };
}

async function seedRemoval(h: Harness, seed: Seed, amount: string) {
  return h.chargeRepository.createManualCharge({
    tenantId: seed.tenantId,
    processId: seed.processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: amount,
    totalAmount: amount,
    currency: "BRL",
    actorId: seed.actor.userId,
    occurredAt: new Date(),
  });
}

// Processo de custódia descartável no molde de patio-livro-vazio-db (cadeia de custódia semeada no seq 1).
async function seedCustody(h: Harness, tag: string, enteredAt: Date): Promise<Seed> {
  const marca = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await h.client.tenant.create({ data: { name: `Quitacao ${marca}`, slug: `quitacao-${marca}` } });

  const custodyHash = "a".repeat(64);
  const custodyPrev = "b".repeat(64);
  const seeded = await h.withTenantRls(h.client, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenant.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS')
      RETURNING id`;
    // B-GRV-PATIO-INTEGRACOES (fixture): a baixa só entra na conta CADASTRADA do pátio do processo; o processo nasce
    // num pátio, e `seedAccount` cadastra nele a conta do teste.
    const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenant.id}::uuid, 'Filial', 'F1') RETURNING id`;
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address) VALUES (${tenant.id}::uuid, ${branch!.id}::uuid, 'Pátio', 'Rua 1') RETURNING id`;
    // A quitação de balcão (recibo v2) exige identificação completa: proprietário, placa, modelo e cor
    // (molde do commit 916290cde — o dado do teste se completa, a regra do produto não muda).
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, vehicle_model, vehicle_color, owner_name, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
      VALUES (${tenant.id}::uuid, ${profile.id}::uuid, ${yard!.id}::uuid, 'Autoridade', ${`WGT${randomUUID().slice(0, 6).replace(/-/g, "").toUpperCase()}`}, 'Modelo', 'Cinza', 'Proprietario Teste', 'ACTIVE_CUSTODY', ${enteredAt}, NULL, 1, ${custodyHash})
      RETURNING id`;
    await tx.$queryRaw`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${tenant.id}::uuid, ${process.id}::uuid, 1, 'STATUS_CHANGE', ${'{"from":null,"to":"IN_REMOVAL"}'}::jsonb, now(), ${custodyPrev}, ${custodyHash})`;
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${tenant.id}::uuid, 'Operador do balcao', ${`balcao-${marca}@example.com`}, 'active')
      RETURNING id`;
    await tx.$queryRaw`
      INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
      VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)
    `;
    return { profileId: profile!.id, processId: process!.id, userId: user!.id };
  });
  const actor: Actor = {
    tenantId: tenant.id,
    userId: seeded.userId,
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "charging:create", "charging:settle"],
  };
  return { tenantId: tenant.id, processId: seeded.processId, profileId: seeded.profileId, userId: seeded.userId, actor };
}

async function seedAccount(h: Harness, tenantId: string): Promise<string> {
  const account = await h.withTenantRls(h.client, tenantId, (tx) =>
    tx.financialAccount.create({
      data: {
        tenant_id: tenantId,
        name: `Caixa do balcao ${randomUUID()}`,
        kind: "cash",
        currency: "BRL",
        opening_balance: 0,
        status: "active",
        is_active: true,
      },
    }),
  );
  // B-GRV-PATIO-INTEGRACOES (fixture): a conta do teste é a conta cadastrada do pátio da organização.
  await h.withTenantRls(h.client, tenantId, async (tx) => {
    await tx.$executeRaw`UPDATE yards SET financial_account_id = ${account.id}::uuid WHERE tenant_id = ${tenantId}::uuid`;
    // B-J4 (fixture): quitar em dinheiro exige o caixa do pátio aberto.
    await tx.$executeRaw`
      INSERT INTO financial_cash_sessions (tenant_id, yard_id, account_id, opening_amount, opened_by)
      SELECT tenant_id, id, ${account.id}::uuid, 0, ${account.id}::uuid FROM yards WHERE tenant_id = ${tenantId}::uuid
    `;
  });
  return account.id;
}

async function snapshot(h: Harness, tenantId: string, processId: string): Promise<Snapshot> {
  const rows = await h.withTenantRls(h.client, tenantId, (tx) => tx.$queryRaw<Array<Snapshot>>`
    SELECT
      (SELECT count(*)::int FROM process_charges WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid) AS charges,
      (SELECT count(*)::int FROM financial_titles
        WHERE tenant_id = ${tenantId}::uuid AND source_type = 'impound_process'
          AND source_id IN (SELECT id FROM impound_manual_settlements
            WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid)) AS titles,
      (SELECT count(*)::int FROM financial_entries WHERE tenant_id = ${tenantId}::uuid) AS entries,
      (SELECT count(*)::int FROM impound_manual_settlements WHERE tenant_id = ${tenantId}::uuid) AS acts,
      (SELECT count(*)::int FROM impound_manual_settlement_lines WHERE tenant_id = ${tenantId}::uuid) AS lines,
      (SELECT count(*)::int FROM process_charges
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND settled_at IS NOT NULL) AS settled,
      (SELECT count(*)::int FROM process_charges
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND kind = 'ADJUSTMENT') AS adjustments,
      (SELECT count(*)::int FROM custody_events
        WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND type = 'SETTLEMENT') AS "settlementEvents",
      (SELECT COALESCE(SUM(paid_amount), 0)::text FROM financial_titles
        WHERE tenant_id = ${tenantId}::uuid AND source_type = 'impound_process'
          AND source_id IN (SELECT id FROM impound_manual_settlements
            WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid)) AS paid`);
  const row = rows[0];
  assert.ok(row, "o retrato do dinheiro tem de voltar");
  return row;
}
