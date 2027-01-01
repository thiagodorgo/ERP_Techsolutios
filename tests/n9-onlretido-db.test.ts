import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { env } from "../src/config/env.js";
import { signAccessToken } from "../src/modules/auth/index.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository } from "../src/modules/core-saas/repositories/index.js";
import { PrismaCoreSaasService } from "../src/modules/core-saas/services/prisma-core-saas.service.js";
import { PrismaCoreSaasStore } from "../src/modules/core-saas/store/prisma-core-saas.store.js";
import { createImpoundPaymentRouter } from "../src/modules/impound-payments/impound-payment.routes.js";
import { buildPrismaImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { createModuleGate } from "../src/modules/navigation/module-gate.middleware.js";
import { createYardAreaGate } from "../src/modules/navigation/yard-area-gate.middleware.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaSettlementUnitRunner } from "../src/modules/charging/charge-prisma.repository.js";
import { applyHeldPayment, applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";

import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const paidAt = new Date("2027-02-01T01:40:00.000Z");
const registeredAt = new Date("2027-02-02T12:00:00.000Z");
const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "DATABASE_URL é obrigatória para a suíte PostgreSQL.");
const db = createPrismaClient(databaseUrl);
test.after(async () => {
  await db.$disconnect();
  const { prisma } = await import("../src/database/prisma.js");
  await prisma.$disconnect();
});

async function fixture() {
  const mark = randomUUID();
  const [tenant] = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug) VALUES (${mark}, ${mark}) RETURNING id`;
  const tenantId = tenant.id;
  const fixtures = await withTenantRls(db, tenantId, async tx => {
    const [actor] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status) VALUES (${tenantId}::uuid, 'Operador', ${mark + "@example.invalid"}, 'active') RETURNING id
    `;
    const [account] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${tenantId}::uuid, 'Pátio') RETURNING id
    `;
    const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenantId}::uuid, 'Filial', 'F1') RETURNING id
    `;
    const fixtureBranchId = await insertFilialSql(tx, tenantId);
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, name, address, financial_account_id, branch_id)
      VALUES (${tenantId}::uuid, 'Pátio', 'Rua', ${account.id}::uuid, ${fixtureBranchId}::uuid) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by)
      VALUES (${tenantId}::uuid, ${actor.id}::uuid, 'YARD', ${yard.id}::uuid, ${actor.id}::uuid, ${actor.id}::uuid)
    `;
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
    `;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status)
      VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Aguardando vistoria', 'ACTIVE_CUSTODY') RETURNING id
    `;
    const [connection] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payment_connections (tenant_id, provider, scope, methods)
      VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES (${connection.id}::uuid, ${tenantId}::uuid, 'payment', 'stripe', 'sandbox', 'Stripe teste', 'active', gen_random_uuid())
    `;
    const [intent] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents (tenant_id, process_id, amount, methods, payer_name, payer_document,
        provider, payment_connection_id, expires_at, settled_charge_ids, created_by)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 11, ARRAY['pix'], 'Pagador', '00000000000',
        'stripe', ${connection.id}::uuid, ${registeredAt}, ARRAY[]::uuid[], ${actor.id}::uuid) RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO impound_payment_refs (intent_id, tenant_id, provider, payment_connection_id)
      VALUES (${intent.id}::uuid, ${tenantId}::uuid, 'stripe', ${connection.id}::uuid)
    `;
    await tx.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency)
      VALUES (${tenantId}::uuid, ${process.id}::uuid, 'ADDITIONAL', 1, 6, 6, 'BRL')
    `;
    await tx.$executeRaw`
      INSERT INTO billing_provider_configs (provider, kind) VALUES ('stripe', 'payment')
      ON CONFLICT (provider) DO NOTHING
    `;
    const [tariff] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO billing_provider_tariffs (provider, currency, payment_method, card_region, installment_count,
        fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES ('stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', clock_timestamp()) RETURNING id
    `;
    const ledgerReference = "pcl_" + mark;
    await tx.$executeRaw`
      INSERT INTO impound_payment_ledgers (tenant_id, yard_id, intent_id, operation, provider, external_reference,
        service_due_cents, platform_margin_rate_micros, platform_margin_cents, provider_fee_cents, amount_cents,
        tariff_id, tariff_effective_from, tariff_payment_method, tariff_card_region, tariff_installment_count,
        tariff_fixed_fee_cents, tariff_percentage_rate_micros, tariff_calculation_rule, charge_business_at,
        request_fingerprint, created_by)
      VALUES (${tenantId}::uuid, ${yard.id}::uuid, ${intent.id}::uuid, 'charge:pix', 'stripe', ${ledgerReference},
        1000, 0, 0, 100, 1100, ${tariff.id}::uuid, ${paidAt}, 'pix', 'not_applicable', 0, 100, 0,
        'gross_up_minimum_net_v1', ${paidAt}, repeat('a', 64), ${actor.id}::uuid)
    `;
    return { actor, account, yard, process, connection, intent, ledgerReference };
  });
  const { account, process, connection, intent, ledgerReference } = fixtures;
  const runner = new PrismaSettlementUnitRunner(db);
  const chargeId = "ch_" + mark;
  const input: OnlinePaymentInput = {
    tenantId, intentId: intent.id, provider: "stripe", reference: "patio:" + intent.id, ledgerReference,
    providerIntentId: "pi_" + mark, chargeId, account: { scope: "organization", connectionId: connection.id },
    grossCents: 1100, method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };

  return { tenantId, process, account, input, runner, actor: fixtures.actor, yard: fixtures.yard };
}


test("T-7 CA-7 DB: portões de módulo e pátio, permissões e aplicação em A sem novo caixa", async (t) => {
  const originalPersistence = env.CORE_SAAS_PERSISTENCE;
  t.after(() => { env.CORE_SAAS_PERSISTENCE = originalPersistence; });
  env.CORE_SAAS_PERSISTENCE = "prisma";
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "O portão de pátio deve estar ativo");
  const w = await fixture();
  const outside = await fixture();
  const noYard = await withTenantRls(db, w.tenantId, async tx => {
    const [user] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO users (tenant_id, name, email, status)
      VALUES (${w.tenantId}::uuid, 'Sem pátio', ${randomUUID() + "@example.invalid"}, 'active') RETURNING id
    `;
    return user!;
  });
  async function hold(f: Awaited<ReturnType<typeof fixture>>) {
    const adjustment: TrustedImpoundPayment = {
      tenantId: f.tenantId, intentId: f.input.intentId, provider: "stripe", externalEventId: "evt_first",
      externalResourceId: f.input.providerIntentId, receivedAt: registeredAt, providerPaidAt: paidAt, paidCents: 1100,
      refundedCents: 400, refunds: [{ refundId: "re_first", movementId: "txn_first", amountCents: 400, refundedAt: "2027-02-01T14:00:00Z" }],
    };
    const outcome = await applyOnlinePayment(f.runner, { ...f.input, adjustment, providerAdjustmentPending: true });
    assert.equal(outcome.outcome, "applied");
  }
  await hold(w);
  await hold(outside);
  const balance = () => withTenantRls(db, w.tenantId, tx => tx.financialEntry.findMany({
    where: { tenant_id: w.tenantId }, select: { id: true, account_id: true, competencia: true, direction: true, amount: true },
    orderBy: { competencia: "asc" },
  }));
  const before = await balance();
  assert.deepEqual(before.map(row => [row.account_id, row.competencia, row.direction, Number(row.amount)]),
    [[w.account.id, "2027-01", "in", 10], [w.account.id, "2027-02", "out", 4]]);
  await withTenantRls(db, w.tenantId, async tx => {
    const [accountB] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO financial_accounts (tenant_id, name) VALUES (${w.tenantId}::uuid, 'Pátio B') RETURNING id
    `;
    await tx.financialAccountYard.create({ data: { tenant_id: w.tenantId, account_id: w.account.id, yard_id: w.yard.id } });
    await tx.yard.updateMany({ where: { tenant_id: w.tenantId, id: w.yard.id }, data: { financial_account_id: accountB!.id } });
  });
  const role = await createEphemeralRole(db, databaseUrl!);
  try {
    const service = await buildPrismaImpoundPaymentService(role.client, { clock: () => registeredAt });
    const coreService = new PrismaCoreSaasService(new PrismaCoreSaasStore(
      db,
      new TenantRepository(db),
      new UserRepository(db),
      new RoleRepository(db),
      new UserRoleRepository(db),
      new AuditLogRepository(db),
    ));
    let permissions: Permission[] = [];
    const app = express();
    app.use(express.json());
    app.use("/api/v1", attachAuthenticatedActor(), createModuleGate(coreService));
    app.use("/api/v1", createYardAreaGate());
    app.use("/api/v1", attachAuthenticatedActor(), createImpoundPaymentRouter(async () => service, async () => ({
      source: "persistent_rbac", roles: ["manager"], permissions,
    })));
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const auth = (userId: string) => signAccessToken({
        tenant_id: w.tenantId, user_id: userId, email: userId + "@example.invalid", roles: ["manager"],
      });
      const postPath = (processId = w.process.id, intentId = w.input.intentId) =>
        `/impound-processes/${processId}/online-payments/${intentId}/apply-held`;
      const getPath = "/impound-payments/held?page_size=1";
      const call = async (path: string, userId = w.actor.id, key?: string) => {
        const response = await fetch(endpoint + path, {
          method: key ? "POST" : "GET", headers: { authorization: "Bearer " + await auth(userId), "content-type": "application/json" },
          ...(key ? { body: JSON.stringify({ client_action_id: key, note: "Conferido" }) } : {}),
        });
        return { status: response.status, body: await response.json() };
      };
      const setModules = (modules: string[]) =>
        db.tenant.update({ where: { id: w.tenantId }, data: { modules } });
      permissions = ["impound_payments:read", "screen:impound_online_payment", "charging:settle", "screen:impound_settlement"];
      await setModules([]);
      for (const response of [await call(getPath), await call(postPath(), w.actor.id, "module-disabled")]) {
        assert.equal(response.status, 403);
        assert.equal(response.body.error.reason, "module_not_enabled");
      }
      assert.deepEqual(await balance(), before);
      await setModules(["patios"]);
      for (const permission of ["impound_payments:read", "screen:impound_online_payment"] as const) {
        permissions = [permission];
        assert.equal((await call(getPath)).status, 403);
      }
      for (const permission of ["charging:settle", "screen:impound_settlement"] as const) {
        permissions = [permission];
        assert.equal((await call(postPath(), w.actor.id, "blocked")).status, 403);
      }
      permissions = ["impound_payments:read", "screen:impound_online_payment", "charging:settle", "screen:impound_settlement"];
      const visible = await call(getPath);
      assert.equal(visible.status, 200, visible.body.error?.reason);
      assert.equal(visible.body.pagination.total, 1);
      assert.equal(visible.body.data[0].id, w.input.intentId);
      assert.equal(visible.body.data[0].heldCents, 600);
      assert.equal((await call(getPath, noYard.id)).body.pagination.total, 0);
      const denied = await call(postPath(), noYard.id, "out-of-yard");
      assert.equal(denied.status, 404);
      assert.deepEqual(await call(postPath(outside.process.id, outside.input.intentId), w.actor.id, "other-tenant"), denied);
      const [one, two] = await Promise.all([
        call(postPath(), w.actor.id, "first"), call(postPath(), w.actor.id, "second"),
      ]);
      assert.deepEqual([one.status, two.status].sort(), [200, 409]);
      const winner = one.status === 200 ? one : two;
      assert.equal(winner.body.data.receipt.accountId, w.account.id);
      assert.equal(winner.body.data.receipt.entryId, before[0]?.id);
      assert.equal(winner.body.data.receipt.postingDate, "2027-01-31");
      assert.equal((one.status === 409 ? one : two).body.error.reason, "nothing_due");
      assert.deepEqual(await call(postPath(), w.actor.id, one.status === 200 ? "first" : "second"), winner);
      const recorded = await withTenantRls(db, w.tenantId, tx => tx.impoundManualSettlement.findMany({
        where: { tenant_id: w.tenantId, payment_intent_id: w.input.intentId },
        include: { online_allocations: true },
      }));
      assert.equal(recorded.length, 1);
      assert.equal(recorded[0]?.actor_user_id, w.actor.id);
      assert.deepEqual(recorded[0]?.online_allocations.map(allocation => Number(allocation.service_cents)), [600]);
      const audit = await withTenantRls(db, w.tenantId, tx => tx.auditLog.findMany({
        where: { tenant_id: w.tenantId, entity_id: w.input.intentId, action: "impound_payment.applied" },
        select: { actor_user_id: true, metadata: true },
      }));
      assert.deepEqual(audit, [{
        actor_user_id: w.actor.id,
        metadata: {
          appliedCents: 600, heldCents: 0, reason: null, origin: "online",
          occurredAt: paidAt.toISOString(), postingDate: "2027-01-31",
          confirmedAt: registeredAt.toISOString(), settlementId: winner.body.data.receipt.settlementId,
        },
      }]);
      assert.deepEqual(await balance(), before);

      // Use the actual database guards to observe the lock order in a separate process whose ingress was posted in January.
      await withTenantRls(db, outside.tenantId, tx => tx.financialPeriodClose.createMany({
        data: ["2027-01", "2027-02"].map(period => ({
          tenant_id: outside.tenantId, period, status: "closed", closed_at: registeredAt, closed_by: outside.actor.id,
        })),
      }));
      const runner = new PrismaSettlementUnitRunner(role.client);
      const steps: string[] = [];
      const actor = { tenantId: outside.tenantId, userId: outside.actor.id, roles: ["manager" as const], permissions };
      const [intent] = await service.list(actor, outside.process.id);
      assert.ok(intent);
      const roll = await applyHeldPayment({
        peekSettlement: runner.peekSettlement.bind(runner),
        run(tenantId, work) {
          return runner.run(tenantId, unit => work({
            ...unit,
            fin: { ...unit.fin, assertPeriodOpenShared(month, onBlocked) {
              steps.push(month);
              return unit.fin.assertPeriodOpenShared(month, onBlocked);
            } },
            findProcessForUpdate(tenant, process) {
              steps.push("process");
              return unit.findProcessForUpdate(tenant, process);
            },
          }));
        },
      }, { actor, intent, clientActionId: "closed-months", confirmedAt: registeredAt });
      assert.deepEqual(steps.slice(0, 4), ["2027-01", "2027-02", "2027-03", "process"]);
      assert.equal(roll.version === 2 ? roll.postingDate : null, "2027-03-01");
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    await role.drop();
  }
});
