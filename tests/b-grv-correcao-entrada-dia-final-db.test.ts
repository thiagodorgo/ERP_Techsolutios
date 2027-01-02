import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

// B-GRV-DESCONTO-PARCIAL, fatia F1, no PostgreSQL, sob papel NOSUPERUSER NOBYPASSRLS. A correção da entrada passa pela ROTA
// (PATCH /impound-processes/:id); prévia, quitação e saída pelos serviços de produção. Tudo é semeado aqui: roda em banco só
// migrado. Congelado em 22/06/2026 10:00 de São Paulo; remoção R$ 200,00, diária R$ 50,00; valores contados à mão.
const connectionString = process.env.DATABASE_URL;
const at = (local: string): Date => new Date(`${local}:00-03:00`);

if (!connectionString) {
  test("B-GRV-DESCONTO-PARCIAL F1 db exige DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let tenantId = "";
  let accountId = "";
  let yardId = "";
  let profileId = "";
  let tariffId = "";
  let operator: ChargeActorContext & { userId: string };
  let charge: import("../src/modules/charging/charge.service.js").ChargeService;
  let release: import("../src/modules/release/release.service.js").ReleaseService;

  const one = async (sql: string, ...params: unknown[]): Promise<string> => ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName);
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, chargeModule, releaseModule] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/release/release.service.js"),
    ]);
    charge = await chargeModule.createDefaultChargeService();
    release = await releaseModule.createDefaultReleaseService();
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const slug = `entrada-dia-final-${randomUUID().slice(0, 8)}`;
    tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    accountId = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active) VALUES ($1::uuid, 'Conta do pátio', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
    yardId = await one(`INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $3::uuid, 'Pátio', 'Rua 1', $2::uuid) RETURNING id`, tenantId, accountId, branchId);
    const user = (name: string) => one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
    const [userId, approverId] = [await user("operador"), await user("autoriza")];
    for (const id of [userId, approverId]) {
      await admin.$executeRawUnsafe(`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`, tenantId, id);
    }
    operator = {
      tenantId, userId, roles: ["manager"],
      permissions: ["impound:read", "impound:update", "impound:transition", "impound:correct_entry_date", "release:process", "release:approve", "charging:read", "charging:create", "charging:settle"],
    };
    const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
    await (await createDefaultImpoundService()).grantLateEntry(
      { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] } as never,
      { requester_user_id: userId, reason: "Documento recebido após conferência" });
    const catalogId = await one(`INSERT INTO service_catalog (tenant_id, name) VALUES ($1::uuid, 'Diária') RETURNING id`, tenantId);
    const tableId = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    tariffId = await one(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 50, 'test', 'DAILY') RETURNING id`, tenantId, tableId, catalogId);
    profileId = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', $2::uuid) RETURNING id`, tenantId, catalogId);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    await role?.drop();
    if (tenantId) {
      const tables = (await admin.$queryRawUnsafe(
        `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
          WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'`,
      )) as Array<{ table_name: string }>;
      await admin.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        for (const { table_name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
        await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = $1::uuid", tenantId);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
      }, { timeout: 60_000 });
    }
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  // Entrada 14/06 15:00, congelado em 22/06 10:00, liberação aberta e aprovada: 7 diárias (14 a 20) e a remoção.
  async function openRelease(): Promise<string> {
    const processId = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', $4, $5, 'Órgão') RETURNING id`,
      tenantId, profileId, yardId, at("2026-06-14T15:00"), at("2026-06-22T10:00"));
    await admin.$executeRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, currency) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 200, 200, 'BRL')`, tenantId, processId);
    await release.start(operator, processId, { ...recipientForStart, recipient_name: "Quem retira" });
    // Telefone e rua de quem retira: a saída passa a exigi-los (#1061).
    await release.setRecipient(operator, processId, { recipient_name: "Quem retira", recipient_phone: "11987654321", recipient_street: "Rua Um" });
    await release.approve(operator, processId, { authority_reference: "AUT", ...(await attachReleaseDocument(operator, processId, admin)) });
    assert.equal((await charge.getSettleableDueCents(tenantId, processId))!.dueCents, 55_000, "antes da correção: 200 + 7 × 50");
    return processId;
  }

  async function correctByRoute(processId: string, enteredAt: string): Promise<{ status: number; body: any }> {
    const response = await fetch(`${baseUrl}/api/v1/impound-processes/${processId}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": operator.userId,
        "x-role": "tenant_admin", "x-permissions": operator.permissions.join(","),
      },
      body: JSON.stringify({ entered_at: enteredAt, entry_date_reason: "Correção documental" }),
    });
    return { status: response.status, body: await response.json() };
  }

  const pay = (processId: string, amount: string) =>
    charge.settle(operator, processId, { client_action_id: randomUUID(), amount, account_id: accountId, payment_method: "pix" });
  const picture = async (processId: string) => (await admin.$queryRawUnsafe(
    `SELECT p.entered_at, p.custody_seq_head, p.custody_hash_head,
            (SELECT count(*)::int FROM process_charges c WHERE c.process_id = p.id) AS charges,
            (SELECT count(*)::int FROM custody_events e WHERE e.process_id = p.id) AS events
       FROM impound_processes p WHERE p.id = $1::uuid`, processId))[0];

  // O que a tela gravava (só a data, meia-noite), a hora mantida e só a hora trocada.
  for (const [label, enteredAt, cents] of [
    ["caso 21: 12/06 à meia-noite, 10 voltas", at("2026-06-12T00:00").toISOString(), 70_000],
    ["caso 21 com a data sem hora, por chamada direta", "2026-06-12", 70_000],
    ["caso 22: 12/06 15:00, 9 voltas", at("2026-06-12T15:00").toISOString(), 65_000],
    ["caso 23: 14/06 08:00, 8 voltas", at("2026-06-14T08:00").toISOString(), 60_000],
    ["mesmo dia, 15:00 para 09:00, 8 voltas", at("2026-06-14T09:00").toISOString(), 60_000],
  ] as const) {
    test(`entrada: do banco ate a saida (${label})`, async () => {
      const processId = await openRelease();
      const corrected = await correctByRoute(processId, enteredAt);
      assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
      assert.equal((await charge.getSettleableDueCents(tenantId, processId))!.dueCents, cents);
      const amount = (cents / 100).toFixed(2);
      assert.equal((await charge.getSettlementPreview(operator, processId)).amount, amount);
      const before = await picture(processId);
      assert.equal((await charge.accrueProcess(tenantId, processId, new Date())).accrued, 0, "nada ficou por lançar");
      assert.deepEqual(await picture(processId), before);
      await pay(processId, amount);
      assert.equal((await release.consume(operator, processId)).release.status, "COMPLETED");
    });
  }

  test("entrada: sem tarifa, a rota recusa em portugues e nada muda no banco", async () => {
    const processId = await openRelease();
    await admin.$executeRawUnsafe(`UPDATE tariffs SET is_active = false, status = 'inactive' WHERE id = $1::uuid`, tariffId);
    try {
      const before = await picture(processId);
      const refused = await correctByRoute(processId, at("2026-06-12T00:00").toISOString());
      assert.deepEqual([refused.status, refused.body.error.reason], [422, "entry_correction_daily_unpostable"]);
      assert.match(refused.body.error.message, /A correção não foi salva.*tarifa/);
      assert.deepEqual(await picture(processId), before, "entrada, livro e cadeia intactos");
    } finally {
      await admin.$executeRawUnsafe(`UPDATE tariffs SET is_active = true, status = 'active' WHERE id = $1::uuid`, tariffId);
    }
    // Com a tarifa de volta, a mesma correção passa.
    assert.equal((await correctByRoute(processId, at("2026-06-12T00:00").toISOString())).status, 200);
    assert.equal((await charge.getSettleableDueCents(tenantId, processId))!.dueCents, 70_000);
  });

  // Quem já saiu também guarda o congelamento: a correção não pode criar cobrança nele. Situação lida na mesma transação.
  const openCharges = async (processId: string) => (await admin.$queryRawUnsafe(
    `SELECT (SELECT count(*)::int FROM process_charges WHERE process_id = $1::uuid) AS charges,
            (SELECT count(*)::int FROM process_charges WHERE process_id = $1::uuid AND kind = 'DAILY' AND settled_at IS NULL) AS open_dailies,
            (SELECT count(*)::int FROM custody_events WHERE process_id = $1::uuid AND type = 'CHARGE_ACCRUAL') AS accruals`, processId))[0];

  test("saida: veiculo pago e liberado, so a hora nao cria cobranca no banco", async () => {
    const processId = await openRelease();
    await pay(processId, "550.00");
    assert.equal((await release.consume(operator, processId)).release.status, "COMPLETED");
    const before = await openCharges(processId);
    assert.equal(before.open_dailies, 0);
    assert.equal((await correctByRoute(processId, at("2026-06-14T08:00").toISOString())).status, 200);
    assert.deepEqual(await openCharges(processId), before);
  });

  for (const status of ["RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "DIRECT_RECYCLING", "AUCTIONED", "AUCTION_CLOSED", "CLOSED"]) {
    test(`saida: ${status} congelado, so a hora nao cria cobranca no banco`, async () => {
      const processId = await openRelease();
      await admin.$executeRawUnsafe(`UPDATE impound_processes SET status = $2 WHERE id = $1::uuid`, processId, status);
      const before = await openCharges(processId);
      assert.equal((await correctByRoute(processId, at("2026-06-14T08:00").toISOString())).status, 200);
      assert.deepEqual(await openCharges(processId), before);
    });
  }
}
