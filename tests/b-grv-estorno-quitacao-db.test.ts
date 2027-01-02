import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-GRV-ESTORNO-QUITACAO contra o PostgreSQL REAL, pela HTTP REAL (JWT e permissões do banco): o lançamento que nasceu
// da quitação de um veículo no pátio não se estorna nem se exclui pelo Financeiro. A quitação é feita pela função real
// do balcão. O app roda sob papel efêmero NOSUPERUSER NOBYPASSRLS; semente e limpeza usam a conexão administrativa.
// Serve em banco SÓ MIGRADO: papéis e concessões são da organização descartável do próprio teste.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { abrirCaixa } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;
const REASON = "yard_settlement_entry_immutable";

if (!connectionString) {
  test("quitacao x estorno exige DATABASE_URL e banco migrado", { skip: "Defina DATABASE_URL e aplique as migrations." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap(connectionString));
  after(async () => {
    if (harnessPromise) await (await harnessPromise).close();
  });

  test("quitacao: financeiro nao estorna o lancamento do patio", async () => {
    const h = await harness();
    const org = await h.organization("t01");
    const s = await h.settledVehicle(org);
    const before = await h.moneyState(org, s);
    assert.deepEqual(
      [before.entries.length, before.titles[0]?.status, before.titles[0]?.paid, before.acts.length, before.exitReleased],
      [1, "paid", "150.00", 1, true],
      "pré-condição: um recebimento, título pago, um recibo e a saída liberada",
    );

    const reply = await h.call(org, "POST", `/financial-entries/${s.entryId}/reverse`);
    // O ESTADO primeiro: sem o conserto o título reabre, o caixa zera e a saída continua liberada.
    assert.deepEqual(await h.moneyState(org, s), before, "caixa, título, cobranças, recibo e saída iguais");
    expectRefused(reply);
    const raw = JSON.stringify(reply.body);
    for (const hidden of [org.tenantId, s.processId, s.settlementId, s.titleId]) assert.equal(raw.includes(hidden), false);
  });

  test("quitacao: excluir aponta o mesmo motivo", async () => {
    const h = await harness();
    const org = await h.organization("t02");
    const s = await h.settledVehicle(org);
    const before = await h.moneyState(org, s);
    const reply = await h.call(org, "DELETE", `/financial-entries/${s.entryId}`);
    assert.deepEqual(await h.moneyState(org, s), before);
    expectRefused(reply);
  });

  test("P-TITULO-QUITACAO-ACEITA-AUMENTO: mudar o valor pela rota não descola o título do recibo", async () => {
    const h = await harness();
    const org = await h.organization("title-amount");
    const s = await h.settledVehicle(org);
    const before = await h.moneyState(org, s);
    assert.deepEqual([before.titles[0]?.status, before.titles[0]?.paid], ["paid", "150.00"]);

    const reply = await h.call(org, "PATCH", `/financial-titles/${s.titleId}`, { amount: 300 });
    assert.deepEqual([reply.status, reply.body?.error?.reason], [422, "yard_settlement_title_amount_immutable"]);
    assert.deepEqual(await h.moneyState(org, s), before);
    const title = await h.call(org, "GET", `/financial-titles/${s.titleId}`);
    assert.equal(title.body.data.amount, 150);
  });

  test("quitacao: a baixa comum continua estornando e reabrindo o titulo", async () => {
    const h = await harness();
    const org = await h.organization("t04");
    const s = await h.settledVehicle(org);
    const title = await h.call(org, "POST", "/financial-titles", {
      account_id: s.accountId,
      direction: "receivable", party_type: "customer", party_name: "Cliente comum", amount: 100, due_date: "2026-08-10",
    });
    assert.equal(title.status, 201, JSON.stringify(title.body));
    const payment = await h.call(org, "POST", `/financial-titles/${title.body.data.id}/pay`, {
      amount: 100, account_id: s.accountId, payment_method: "pix",
    });
    assert.equal(payment.status, 201, JSON.stringify(payment.body));
    const removed = await h.call(org, "DELETE", `/financial-entries/${payment.body.data.id}`);
    assert.deepEqual([removed.status, removed.body.error.reason], [422, "settlement_entry_immutable"]);
    const reversed = await h.call(org, "POST", `/financial-entries/${payment.body.data.id}/reverse`);
    assert.equal(reversed.status, 201, JSON.stringify(reversed.body));
    const reopened = await h.call(org, "GET", `/financial-titles/${title.body.data.id}`);
    assert.deepEqual([reopened.body.data.status, reopened.body.data.paidAmount], ["open", 0]);

    // Avulso, na mesma conta da quitação: a exclusão (que relê o vínculo dentro da transação) segue permitida.
    const loose = await h.call(org, "POST", "/financial-entries", { account_id: s.accountId, direction: "in", amount: 5, payment_method: "pix" });
    assert.equal(loose.status, 201, JSON.stringify(loose.body));
    assert.equal((await h.call(org, "DELETE", `/financial-entries/${loose.body.data.id}`)).status, 200);
  });

  test("quitacao: outra organizacao recebe 404", async () => {
    const h = await harness();
    const a = await h.organization("t05a");
    const b = await h.organization("t05b");
    const s = await h.settledVehicle(a);
    const before = await h.moneyState(a, s);
    for (const [method, suffix] of [["POST", "/reverse"], ["DELETE", ""]] as const) {
      const foreign = await h.call(b, method, `/financial-entries/${s.entryId}${suffix}`);
      const missing = await h.call(b, method, `/financial-entries/${randomUUID()}${suffix}`);
      assert.equal(foreign.status, 404);
      assert.deepEqual(foreign, missing, "corpo igual ao de lançamento inexistente");
    }
    assert.deepEqual(await h.moneyState(a, s), before);

    // A leitura filtra a organização POR SI: sob a conexão administrativa, que atravessa a RLS, B não vê a quitação de A.
    const { PrismaFinancialEntryRepository } = await import("../src/modules/financial-entries/financial-entry-prisma.repository.js");
    const repository = new PrismaFinancialEntryRepository(h.admin);
    assert.equal(await repository.hasYardSettlement(a.tenantId, s.entryId), true, "controle: a dona vê");
    assert.equal(await repository.hasYardSettlement(b.tenantId, s.entryId), false, "a outra organização não vê");
  });
}

// ---------------------------------------------------------------- arnês

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type Organization = { readonly tenantId: string; readonly userId: string; readonly token: string };
type Settled = { readonly processId: string; readonly accountId: string; readonly settlementId: string; readonly entryId: string; readonly titleId: string };
type Reply = { readonly status: number; readonly body: any };

function expectRefused(reply: Reply): void {
  assert.deepEqual([reply.status, reply.body?.error?.code, reply.body?.error?.reason], [422, "FINANCIAL_ENTRY_UNPROCESSABLE", REASON]);
}

async function bootstrap(url: string) {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin: PrismaClient = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  // O singleton do app nasce sob o papel sem bypass — ANTES de importar qualquer módulo que o use.
  (globalThis as { prisma?: unknown }).prisma = role.client;
  const posture = await role.client.$queryRawUnsafe<unknown[]>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
  assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }], "o app não atravessa a RLS");

  const [{ createApp }, { signAccessToken }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, charging] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
    import("../src/modules/charging/charge.service.js"),
  ]);
  const app = role.client;
  const core = new PrismaCoreSaasService(
    new PrismaCoreSaasStore(
      app,
      new repositories.TenantRepository(app),
      new repositories.UserRepository(app),
      new repositories.RoleRepository(app),
      new repositories.UserRoleRepository(app),
      new repositories.AuditLogRepository(app),
    ),
  );
  const charges = await charging.createDefaultChargeService();
  const server: Server = createApp(core).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => (server.listening ? resolve() : server.once("listening", () => resolve())));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const tenantIds: string[] = [];

  async function organization(tag: string): Promise<Organization> {
    const mark = `${tag}-${randomUUID()}`;
    const tenant = await admin.tenant.create({ data: { name: `Quitação ${mark}`, slug: `quitacao-${mark}`, modules: ["dashboard", "finance"] } });
    tenantIds.push(tenant.id);
    const user = await admin.user.create({ data: { tenant_id: tenant.id, name: "Financeiro", email: `${mark}@example.com`, status: "active" } });
    const financeRole = await admin.role.create({ data: { tenant_id: tenant.id, key: "finance", name: `Financeiro ${mark}`, scope: "tenant" } });
    const grants: Array<{ role_id: string; permission_id: string }> = [];
    for (const key of ROLE_PERMISSIONS.finance) grants.push({ role_id: financeRole.id, permission_id: (await ensurePermission(admin, key)).id });
    await admin.rolePermission.createMany({ data: grants, skipDuplicates: true });
    await admin.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: financeRole.id } });
    await admin.$executeRaw`
      INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
      VALUES (${tenant.id}::uuid, ${user.id}::uuid, 'ORGANIZATION', ${user.id}::uuid, ${user.id}::uuid)`;
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["finance"] });
    return { tenantId: tenant.id, userId: user.id, token };
  }

  /** Veículo em custódia com remoção de 150,00, quitado pela função REAL do balcão (mesma semente do M03-04a). */
  async function settledVehicle(org: Organization): Promise<Settled> {
    const t = org.tenantId;
    const enteredAt = new Date(Date.now() - 3_600_000);
    const hash = "a".repeat(64);
    const [profile] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${t}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`;
    const [branch] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${t}::uuid, 'Filial', 'F1') RETURNING id`;
    const account = await admin.financialAccount.create({
      data: { tenant_id: t, name: "Caixa do balcão", kind: "cash", currency: "BRL", opening_balance: 0, status: "active", is_active: true },
    });
    const [yard] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id)
      VALUES (${t}::uuid, ${branch!.id}::uuid, 'Pátio', 'Rua 1', ${account.id}::uuid) RETURNING id`;
    await abrirCaixa(admin, t, account.id); // B-J4: receber em dinheiro no balcão exige caixa
    const [process] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at, custody_seq_head, custody_hash_head)
      VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', ${t}::uuid, ${profile!.id}::uuid, ${yard!.id}::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', ${enteredAt}, NULL, 1, ${hash})
      RETURNING id`;
    await admin.$executeRaw`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${t}::uuid, ${process!.id}::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"IN_REMOVAL"}'::jsonb, now(), ${"b".repeat(64)}, ${hash})`;
    await admin.$executeRaw`
      INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount)
      VALUES (${t}::uuid, ${process!.id}::uuid, 'REMOVAL', 1, 150.00, 150.00)`;
    const actor: ChargeActorContext = { tenantId: t, userId: org.userId, roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
    const result = await charges.settle(actor, process!.id, {
      account_id: account.id, payment_method: "cash", amount: "150.00", client_action_id: randomUUID(),
    });
    assert.equal(result.kind, "settlement");
    if (result.kind !== "settlement") throw new Error("invariante do arnês: a quitação não devolveu recibo");
    const { settlementId, entryId, titleId } = result.receipt;
    return { processId: process!.id, accountId: account.id, settlementId, entryId, titleId };
  }

  /** Retrato das tabelas que o dinheiro e a custódia tocam, mais o portão da saída. */
  async function moneyState(org: Organization, s: Settled) {
    const t = org.tenantId;
    const [entries, titles, charged, acts, events, state] = await Promise.all([
      admin.$queryRaw<Array<{ id: string; direction: string; amount: string; alive: boolean }>>`
        SELECT id, direction, amount::text AS amount, deleted_at IS NULL AS alive FROM financial_entries WHERE tenant_id = ${t}::uuid ORDER BY id`,
      admin.$queryRaw<Array<{ id: string; status: string; paid: string }>>`
        SELECT id, status, paid_amount::text AS paid FROM financial_titles WHERE tenant_id = ${t}::uuid ORDER BY id`,
      admin.$queryRaw<Array<{ id: string; settled: string | null }>>`
        SELECT id, settled_at::text AS settled FROM process_charges WHERE tenant_id = ${t}::uuid ORDER BY id`,
      admin.$queryRaw<Array<{ row: string }>>`SELECT to_jsonb(m)::text AS row FROM impound_manual_settlements m WHERE tenant_id = ${t}::uuid ORDER BY id`,
      admin.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM custody_events WHERE tenant_id = ${t}::uuid`,
      charges.getReleaseChargeState(t, s.processId),
    ]);
    return { entries, titles, charged, acts, events, exitReleased: state?.debtsSettled };
  }

  async function call(org: Organization, method: string, path: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${org.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  // Limpeza ESCOPADA às organizações desta execução, em ordem de FK (mesmo molde do M03-04a).
  async function close(): Promise<void> {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    try {
      for (const tenantId of tenantIds) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)", tenantId);
          for (const table of [
            "impound_manual_settlement_lines", "impound_manual_settlements", "financial_entries", "financial_cash_sessions", "financial_title_changes", "financial_titles",
            "process_charges", "impound_outbox_events", "custody_events", "impound_processes", "yards", "branches", "financial_accounts",
            "jurisdiction_profiles", "user_access_scopes", "user_role_assignments", "roles", "audit_logs", "users",
          ]) {
            await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
          }
        });
        await admin.tenant.deleteMany({ where: { id: tenantId } });
      }
    } finally {
      await role.drop();
      await admin.$disconnect();
    }
  }

  return { admin, organization, settledVehicle, moneyState, call, close };
}
