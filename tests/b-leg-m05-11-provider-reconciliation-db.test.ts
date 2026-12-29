import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { after } from "node:test";

import express from "express";

import { env } from "../src/config/env.js";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { PrismaImpoundPaymentLedgerRepository } from "../src/modules/impound-payments/impound-payment-ledger.prisma.js";
import { buildLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { createProviderReconciliationPlatformRouter } from "../src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.js";
import { PrismaProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.prisma.js";
import type { FeeProjection } from "../src/modules/subscription-billing/providers/provider-reconciliation.repository.js";
import { ProviderReconciliationService, resetProviderReconciliationRuntimeForTests } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { PrismaProviderTariffRepository } from "../src/modules/subscription-billing/providers/provider-tariff.prisma.js";
import { ProviderTariffService } from "../src/modules/subscription-billing/providers/provider-tariff.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M05-11 provider-reconciliation-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  let adminPromise: Promise<import("@prisma/client").PrismaClient> | undefined;
  let rolePromise: ReturnType<typeof createEphemeralRole> | undefined;
  let reconciliationId: string | undefined;
  const admin = () => (adminPromise ??= import("@prisma/client")
    .then((prisma) => new prisma.PrismaClient({ adapter: createPgAdapter(connectionString) })));
  const runtimeRole = async () => (rolePromise ??= createEphemeralRole(await admin(), connectionString));
  after(async () => {
    if (rolePromise) await (await rolePromise).drop();
    if (adminPromise) await (await adminPromise).$disconnect();
  });

  async function ensureLedger(tenantId?: string) {
    const db = await admin();
    const tenant = tenantId ?? (await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name,slug) VALUES ($1,$2) RETURNING id", "M0511 reconciliation", `m0511-rec-${randomUUID().slice(0, 8)}`,
    ))[0]!.id;
    const fixtureBranchId = await insertFilialSql(db, tenant);
    const yard = (await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO yards (tenant_id,name,address, branch_id) VALUES ($1::uuid,'Pátio reconciliação','Rua Sintética, 2', $2::uuid) RETURNING id", tenant, fixtureBranchId))[0]!.id;
    const profile = (await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,$2,'PUBLIC_AGREEMENT') RETURNING id",
      tenant, `Perfil reconciliação ${randomUUID()}`,
    ))[0]!.id;
    const process = (await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id,profile_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,frozen_at,custody_seq_head,custody_hash_head)
       VALUES ($1::uuid,$2::uuid,'Autoridade',true,'Placa ilegível','RELEASE_IN_PROGRESS',now(),now(),0,NULL) RETURNING id`, tenant, profile,
    ))[0]!.id;
    const connection = (await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO payment_connections (tenant_id,provider,scope,active,methods) VALUES ($1::uuid,'stripe','organization',true,ARRAY['pix','credit_card','debit_card']) RETURNING id", tenant))[0]!.id;
    await db.providerConnection.create({ data: {
      id: connection, tenant_id: tenant, provider: "stripe", kind: "payment", environment: "sandbox",
      label: "Stripe teste", status: "active", created_by: randomUUID(),
    } });
    const intent = (await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_payment_intents (tenant_id,process_id,status,amount,methods,payer_name,payer_document,provider,payment_connection_id,expires_at,settled_charge_ids)
       VALUES ($1::uuid,$2::uuid,'pending','106.16',ARRAY['pix'],'Pagador Sintético','00000000000','stripe',$3::uuid,now()+interval '1 day','{}'::uuid[]) RETURNING id`, tenant, process, connection,
    ))[0]!.id;
    await db.billingProviderConfig.upsert({ where: { provider: "stripe" }, create: { provider: "stripe", kind: "payment", environment: "sandbox" }, update: {} });
    const tariffs = new ProviderTariffService(new PrismaProviderTariffRepository(db));
    const tariff = await tariffs.create("stripe", {
      currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0,
      fixedFeeCents: 100, percentageRateMicros: 2500000, calculationRule: "gross_up_minimum_net_v1", effectiveFrom: "2029-01-01T00:00:00.000Z",
    }, null).catch(async (error) => {
      if ((error as { code?: string }).code !== "P2002") throw error;
      return tariffs.resolve({ provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0 }, new Date("2030-01-02T00:00:00.000Z"));
    });
    return (await new PrismaImpoundPaymentLedgerRepository(db).createOrReplay(buildLedgerSnapshot({
      tenantId: tenant, yardId: yard, intentId: intent, operation: "charge", serviceDueCents: 10000,
      platformMarginPercentage: "2.5", yardAmountCents: 8000, managerAmountCents: 2000,
      yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "PLATFORM_MARGIN",
      hasPlatformSplit: true,
      tariff, chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"), createdBy: null,
    }))).snapshot;
  }

  test("T-957-01 fila e decisão funcionam pelo papel NOSUPERUSER NOBYPASSRLS", async () => {
    const db = await admin();
    const role = await runtimeRole();
    const h = { admin: db, role };
    const repository = new PrismaProviderReconciliationRepository(h.role.client);
    // Sentinela: mede o cliente que o PRÓPRIO repositório usa (M-957-02), não o role.client solto.
    const measured = (repository as unknown as { prisma: import("@prisma/client").PrismaClient }).prisma;
    const [identity] = await measured.$queryRaw<Array<{ current_user: string }>>`SELECT current_user`;
    assert.equal(identity?.current_user, role.roleName, "o repositório medido deve usar o papel efêmero");
    const [attributes] = await db.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}
    `;
    assert.deepEqual(attributes, { rolsuper: false, rolbypassrls: false });

    const seeded = await ensureLedger();
    const ledger = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: seeded.id }, include: { parts: true } });
    const before = { status: ledger.status, amount: ledger.amount_cents, parts: ledger.parts.map((part) => [part.kind, part.amount_cents]) };
    const service = new ProviderReconciliationService(
      repository,
      () => new Date("2030-03-01T00:00:00.000Z"),
    );
    const base = {
      ledgerId: ledger.id,
      provider: "stripe" as const,
      tenantId: ledger.tenant_id,
      yardId: ledger.yard_id,
      intentId: ledger.intent_id,
      expectedProviderFeeCents: ledger.provider_fee_cents,
    };
    const opened = await service.recordFeeDifference({ ...base, actualProviderFeeCents: null });
    const reopened = await service.recordFeeDifference({ ...base, actualProviderFeeCents: ledger.provider_fee_cents + 1 });
    assert.equal(reopened?.id, opened?.id);
    assert.equal((await service.list()).some((row) => row.id === opened?.id), true);
    assert.equal((await service.get(opened!.id)).id, opened!.id);
    const closed = await service.decide(opened!.id, "50000000-0000-4000-8000-000000000001", "Conferência pelo papel de runtime.");
    assert.equal(closed.status, "CLOSED");
    assert.equal(await db.billingProviderReconciliation.count({ where: { ledger_id: ledger.id } }), 1);
    assert.equal(await db.billingProviderReconciliationDecision.count({ where: { reconciliation_id: opened!.id } }), 1);
    const current = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: ledger.id }, include: { parts: true } });
    assert.deepEqual({ status: current.status, amount: current.amount_cents, parts: current.parts.map((part) => [part.kind, part.amount_cents]) }, before);
  });

  test("T-TAR-04 fee ausente seguida de divergente mantém uma pendência e não altera ledger ou partes", async () => {
    const db = await admin();
    const role = await runtimeRole();
    const seeded = await ensureLedger();
    const ledger = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: seeded.id }, include: { parts: true } });
    const before = { status: ledger.status, amount: ledger.amount_cents, parts: ledger.parts.map((part) => [part.kind, part.amount_cents]) };
    const service = new ProviderReconciliationService(new PrismaProviderReconciliationRepository(role.client), () => new Date("2030-03-01T00:00:00.000Z"));
    const base = {
      ledgerId: ledger.id,
      provider: "stripe" as const,
      tenantId: ledger.tenant_id,
      yardId: ledger.yard_id,
      intentId: ledger.intent_id,
      expectedProviderFeeCents: ledger.provider_fee_cents,
    };
    const missing = await service.recordFeeDifference({ ...base, actualProviderFeeCents: null });
    const [left, right] = await Promise.all([
      service.recordFeeDifference({ ...base, actualProviderFeeCents: ledger.provider_fee_cents + 1 }),
      service.recordFeeDifference({ ...base, actualProviderFeeCents: ledger.provider_fee_cents + 1 }),
    ]);
    assert.equal(left?.id, missing?.id);
    assert.equal(right?.id, missing?.id);
    reconciliationId = missing!.id;
    assert.equal(await db.billingProviderReconciliation.count({ where: { ledger_id: ledger.id } }), 1);
    const current = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: ledger.id }, include: { parts: true } });
    assert.deepEqual({ status: current.status, amount: current.amount_cents, parts: current.parts.map((part) => [part.kind, part.amount_cents]) }, before);
  });

  test("T-TAR-06 decisão fecha uma vez, grava filha imutável e não escreve dinheiro", async () => {
    const db = await admin();
    const role = await runtimeRole();
    assert.ok(reconciliationId, "o teste T-TAR-04 prepara a pendência desta decisão");
    const row = await db.billingProviderReconciliation.findUniqueOrThrow({ where: { id: reconciliationId } });
    const service = new ProviderReconciliationService(new PrismaProviderReconciliationRepository(role.client), () => new Date("2030-03-02T00:00:00.000Z"));
    const closed = await service.decide(row.id, "50000000-0000-4000-8000-000000000001", "Conferência contábil sem efeito monetário.");
    assert.equal(closed.status, "CLOSED");
    assert.equal(await db.billingProviderReconciliationDecision.count({ where: { reconciliation_id: row.id } }), 1);
    await assert.rejects(service.decide(row.id, "50000000-0000-4000-8000-000000000001", "Segunda decisão proibida."), (error: unknown) => (error as { code?: string }).code === "reconciliation_already_closed");
    await assert.rejects(db.billingProviderReconciliationDecision.update({ where: { reconciliation_id: row.id }, data: { note: "mutação proibida" } }));
  });

  test("T-FILA-01-db Prisma lista somente a interseção de organização e estado", async () => {
    const repository = new PrismaProviderReconciliationRepository((await runtimeRole()).client);
    async function seed(status: "OPEN" | "CLOSED", openedAt: string, tenantId?: string) {
      const service = new ProviderReconciliationService(repository, () => new Date(openedAt));
      const ledger = await ensureLedger(tenantId);
      const opened = await service.recordFeeDifference({
        ledgerId: ledger.id, provider: "stripe", tenantId: ledger.tenantId, yardId: ledger.yardId,
        intentId: ledger.intentId, expectedProviderFeeCents: ledger.providerFeeCents, actualProviderFeeCents: null,
      });
      assert.ok(opened);
      return status === "OPEN" ? opened : service.decide(opened.id, randomUUID(), "Conferido no extrato.");
    }
    const openA = await seed("OPEN", "2030-04-04T00:00:00Z");
    const closedA = await seed("CLOSED", "2030-04-02T00:00:00Z", openA.tenantId);
    const openB = await seed("OPEN", "2030-04-04T00:00:00Z");
    const closedB = await seed("CLOSED", "2030-04-03T00:00:00Z", openB.tenantId);
    const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map(({ id }) => id).sort();

    assert.deepEqual(ids(await repository.list({ tenantId: openA.tenantId, status: "OPEN" })), [openA.id]);
    assert.deepEqual(ids(await repository.list({ tenantId: openB.tenantId, status: "CLOSED" })), [closedB.id]);
    assert.deepEqual(ids(await repository.list({ tenantId: openA.tenantId })), ids([openA, closedA]));
    assert.deepEqual(await repository.list({ tenantId: randomUUID() }), []);
    const fixtureIds = new Set(ids([openA, closedA, openB, closedB]));
    const fromFixture = (rows: Awaited<ReturnType<typeof repository.list>>) => rows.filter(({ id }) => fixtureIds.has(id));
    assert.deepEqual(ids(fromFixture(await repository.list({ status: "CLOSED" }))), ids([closedA, closedB]));
    assert.deepEqual(
      fromFixture(await repository.list()).map(({ id }) => id),
      [...ids([openA, openB]), closedB.id, closedA.id],
      "A lista global inclui as duas organizações e ordena por abertura decrescente e ID crescente",
    );
  });

  test("T-F3-RLS-db migração força RLS e vincula a decisão ao tenant da pendência", async () => {
    const db = await admin();
    const parent = "billing_provider_reconciliations";
    const decision = "billing_provider_reconciliation_decisions";
    const tables = await db.$queryRaw<Array<{ name: string; enabled: boolean; forced: boolean }>>`
      SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname IN (${parent}, ${decision})
      ORDER BY c.relname::text COLLATE "C"
    `;
    assert.deepEqual(tables, [
      { name: decision, enabled: true, forced: true },
      { name: parent, enabled: true, forced: true },
    ]);

    const policies = await db.$queryRaw<Array<{
      table_name: string; name: string; command: string; permissive: boolean; applies_to_public: boolean;
      predicate: string; check_expression: string;
    }>>`
      SELECT c.relname AS table_name, p.polname AS name, p.polcmd::text AS command,
        p.polpermissive AS permissive, p.polroles = ARRAY[0::oid] AS applies_to_public,
        pg_get_expr(p.polqual, p.polrelid) AS predicate,
        pg_get_expr(p.polwithcheck, p.polrelid) AS check_expression
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname IN (${parent}, ${decision})
      ORDER BY c.relname::text COLLATE "C", p.polname
    `;
    const parentPredicate = "(tenant_id = app_current_tenant_id())";
    const decisionPredicate = "(EXISTS ( SELECT 1 FROM billing_provider_reconciliations parent " +
      "WHERE ((parent.id = billing_provider_reconciliation_decisions.reconciliation_id) " +
      "AND (parent.tenant_id = app_current_tenant_id()))))";
    assert.deepEqual(policies.map(({ predicate, check_expression, ...policy }) => ({
      ...policy, predicate: predicate.replace(/\s+/g, " "), check_expression: check_expression.replace(/\s+/g, " "),
    })), [
      { table_name: decision, name: `${decision}_tenant_isolation`, command: "*", permissive: true,
        applies_to_public: true, predicate: decisionPredicate, check_expression: decisionPredicate },
      { table_name: parent, name: `${parent}_tenant_isolation`, command: "*", permissive: true,
        applies_to_public: true, predicate: parentPredicate, check_expression: parentPredicate },
    ]);
  });

  test("T-F3-CONSOLE-db baixa projeta no seu tenant e Console fecha sem mudar saldo ou ledger", async (t) => {
    const { client } = await runtimeRole();
    const runner = new PrismaSettlementUnitRunner(client);
    const service = new ProviderReconciliationService(new PrismaProviderReconciliationRepository(client));
    const ledgerA = await ensureLedger();
    const ledgerB = await ensureLedger();
    const openedAt = new Date("2030-05-01T00:00:00Z");
    const projection: FeeProjection = {
      tenantId: ledgerB.tenantId, yardId: ledgerB.yardId, intentId: ledgerB.intentId, ledgerId: ledgerB.id,
      expectedProviderFeeCents: ledgerB.providerFeeCents,
      basis: {
        settlementId: randomUUID(), providerIntentId: "pi_fixture", providerChargeId: "ch_fixture",
        platformMarginCents: ledgerB.platformMarginCents,
        facts: [{
          factKey: "ch_fixture", moneyEventId: randomUUID(), occurredAt: openedAt.toISOString(),
          grossCents: ledgerB.amountCents, allocatedCents: ledgerB.amountCents,
          fee: { movementId: "txn_fixture", cents: ledgerB.providerFeeCents + 17 },
        }],
      },
    };
    const pendingA = await service.recordFeeDifference({
      tenantId: ledgerA.tenantId, yardId: ledgerA.yardId, intentId: ledgerA.intentId, ledgerId: ledgerA.id,
      provider: "stripe", expectedProviderFeeCents: ledgerA.providerFeeCents, actualProviderFeeCents: null,
    });
    assert.ok(pendingA);

    const abort = new Error("abort settlement transaction");
    await assert.rejects(runner.run(ledgerB.tenantId, async ({ onlinePayments }) => {
      await onlinePayments!.projectStripeFee!(projection, openedAt);
      throw abort;
    }), (error: unknown) => error === abort);
    assert.deepEqual(await service.list({ tenantId: ledgerB.tenantId }), []);

    const project = () => runner.run(ledgerB.tenantId, ({ onlinePayments }) =>
      onlinePayments!.projectStripeFee!(projection, openedAt));
    await project();
    const pendingB = await service.list({ tenantId: ledgerB.tenantId, status: "OPEN" });
    assert.equal(pendingB.length, 1, "a leitura do Console tem de encontrar a projeção da organização B");
    const [projected] = pendingB;
    assert.equal(projected.ledgerId, ledgerB.id);
    assert.equal(projected.feeBasis?.settlementId, projection.basis.settlementId);
    assert.equal(projected.platformAdjustmentCents, -17);
    assert.equal(projected.platformPositionCents, ledgerB.platformMarginCents - 17);

    const ledgers = [ledgerA, ledgerB];
    for (const { tenantId } of ledgers) {
      await withTenantRls(await admin(), tenantId, (tx) => tx.financialAccount.create({
        data: { name: "Conta sintética de conciliação", tenant_id: tenantId, opening_balance: 125 },
      }));
    }
    const snapshot = () => Promise.all(ledgers.map(({ tenantId, id }) => withTenantRls(client, tenantId, async (tx) => ({
      ledger: await tx.impoundPaymentLedger.findUniqueOrThrow({
        where: { id, tenant_id: tenantId }, include: { parts: { orderBy: { id: "asc" } } },
      }),
      accounts: await tx.financialAccount.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      entries: await tx.financialEntry.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      titles: await tx.financialTitle.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
    }))));
    const before = await snapshot();
    assert.deepEqual(before.map(({ accounts }) => accounts.map(({ opening_balance }) => opening_balance.toString())), [["125"], ["125"]]);

    const previousPersistence = env.CORE_SAAS_PERSISTENCE;
    env.CORE_SAAS_PERSISTENCE = "prisma";
    resetProviderReconciliationRuntimeForTests();
    const { prisma: consoleClient } = await import("../src/database/prisma.js");
    t.after(async () => {
      env.CORE_SAAS_PERSISTENCE = previousPersistence;
      resetProviderReconciliationRuntimeForTests();
      await consoleClient.$disconnect();
    });
    const app = express();
    const path = "/api/v1/platform/billing";
    app.use(express.json());
    const { attachAuthenticatedActor, signAccessToken } = await import("../src/modules/auth/index.js");
    app.use(attachAuthenticatedActor());
    app.use(path, createProviderReconciliationPlatformRouter());
    const server = app.listen(0, "127.0.0.1");
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const db = await admin();
    const tenant_id = ledgerA.tenantId;
    const actorId = randomUUID();
    const email = actorId + "@console.test";
    await db.user.create({ data: { id: actorId, tenant_id, name: "Console", email } });
    const session = await db.authSession.create({ data: {
      tenant_id, user_id: actorId, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
    } });
    const token = await signAccessToken({
      tenant_id, user_id: actorId, email, roles: ["platform_admin"], session_id: session.id,
    });
    const read = "platform:billing:read";
    const settle = "platform:billing:settle";
    const note = "Tarifa real conferida no extrato.";
    const request = async (suffix: string, permission = read, method = "GET") => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}/reconciliations${suffix}`, {
        method,
        headers: method === "POST" && permission === read ? { "x-role": "platform_admin", "x-user-id": actorId, "x-tenant-id": ledgerA.tenantId,
          "x-permissions": permission, "content-type": "application/json" }
          : { authorization: "Bearer " + token, "content-type": "application/json" },
        body: method === "POST" ? JSON.stringify({ note }) : undefined,
      });
      return { status: response.status, body: await response.json() };
    };
    const queue = await request(`?tenant_id=${ledgerB.tenantId}&status=OPEN`);
    assert.equal(queue.status, 200, JSON.stringify(queue.body));
    assert.deepEqual(queue.body.data.map(({ id, tenantId }: { id: string; tenantId: string }) => [id, tenantId]),
      [[projected.id, ledgerB.tenantId]]);
    const detailPath = `/${projected.id}`;
    const detail = await request(detailPath);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.data.platformAdjustmentCents, -17);
    const decisionPath = `${detailPath}/decision`;
    assert.equal((await request(decisionPath, read, "POST")).status, 403);
    const closed = await request(decisionPath, settle, "POST");
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.data.status, "CLOSED");
    assert.deepEqual(await snapshot(), before);
    const replay = await request(decisionPath, settle, "POST");
    assert.equal(replay.status, 409, JSON.stringify(replay.body));
    assert.equal(replay.body.error.code, "reconciliation_already_closed");
    await project();
    assert.deepEqual((await service.list({ tenantId: ledgerB.tenantId })).map(({ id, status }) => [id, status]),
      [[projected.id, "CLOSED"]]);
    const decisions = await withTenantRls(client, ledgerB.tenantId, (tx) =>
      tx.billingProviderReconciliationDecision.findMany({ where: { reconciliation_id: projected.id } }));
    assert.equal(decisions.length, 1);
    assert.deepEqual([decisions[0].actor_id, decisions[0].note], [actorId, note]);
    const parentsInA = await withTenantRls(client, ledgerA.tenantId, (tx) =>
      tx.billingProviderReconciliation.findMany({ where: { id: projected.id } }));
    assert.deepEqual(parentsInA, []);
    const decisionsInA = await withTenantRls(client, ledgerA.tenantId, (tx) =>
      tx.billingProviderReconciliationDecision.findMany({ where: { reconciliation_id: projected.id } }));
    assert.deepEqual(decisionsInA, []);
    assert.equal((await service.get(pendingA.id)).status, "OPEN");
    await db.authSession.update({ where: { id: session.id }, data: { revoked_at: new Date() } });
    assert.equal((await request(detailPath)).status, 401);
    assert.deepEqual(await snapshot(), before);
  });
}
