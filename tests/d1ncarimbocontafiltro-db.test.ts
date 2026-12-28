import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const databaseUrl = process.env.DATABASE_URL?.trim();

test("F2 · pendências do carimbo financeiro por conta", { skip: !databaseUrl && "Requer Postgres migrado" }, async (t) => {
  assert.ok(databaseUrl);
  process.env.CORE_SAAS_PERSISTENCE ??= "prisma";
  process.env.LOG_LEVEL = "silent";

  const db = createPrismaClient(databaseUrl);
  let tenantId: string | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let server: Server | undefined;
  try {
    role = await createEphemeralRole(db, databaseUrl);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ default: express }, { createFinancialYardStampRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/financial-yard-stamps/index.js"),
    ]);

    const slug = `carimbo-conta-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: slug, slug, modules: ["finance"] } });
    tenantId = tenant.id;
    const tenantData = { tenant_id: tenant.id };
    const user = await db.user.create({
      data: { ...tenantData, name: "Financeiro", email: `${randomUUID()}@example.invalid` },
    });
    const admin = await db.role.create({
      data: { tenant_id: tenant.id, key: "tenant_admin", name: "Administração", scope: "tenant" },
    });
    await db.userRoleAssignment.create({ data: { ...tenantData, user_id: user.id, role_id: admin.id } });
    for (const key of ["financial_titles:update", "financial_entries:update"] as const) {
      const permission = await ensurePermission(db, key);
      await db.userPermissionGrant.create({
        data: {
          ...tenantData, user_id: user.id, permission_id: permission.id, effect: "allow",
          reason: "Teste do carimbo", expires_at: new Date(Date.now() + 86_400_000),
          created_by: user.id, updated_by: user.id,
        },
      });
    }
    await db.userAccessScope.create({
      data: { ...tenantData, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    const actor = jwtFixtureActor(tenant.id, user.id);

    const accountData = { ...tenantData, kind: "cash", currency: "BRL", opening_balance: 0, is_active: true } as const;
    const [accountA, accountB] = await Promise.all([
      db.financialAccount.create({ data: { ...accountData, name: "Caixa A" } }),
      db.financialAccount.create({ data: { ...accountData, name: "Caixa B" } }),
    ]);

    const branch = await db.branch.create({ data: { ...tenantData, name: "Filial", code: "F2" } });
    const yard = await db.yard.create({
      data: { ...tenantData, branch_id: branch.id, name: "Pátio", address: "Endereço de teste" },
    });
    const date = new Date("2026-12-01T12:00:00Z");
    const money = { ...tenantData, currency: "BRL" };
    await db.financialTitle.createMany({
      data: [
        { account_id: accountA.id, amount: "10.01" },
        { account_id: accountA.id, amount: "20.02" },
        { account_id: accountB.id, amount: "31.03" },
        { account_id: null, amount: "40.04" },
        { account_id: accountA.id, amount: "100.00", yard_id: yard.id },
        { account_id: accountA.id, amount: "200.00", deleted_at: date },
      ].map((row) => ({
        ...money, direction: "receivable", party_type: "customer", party_name: "Cliente",
        issue_date: date, due_date: date, paid_amount: 0, status: "open", competencia: "2026-12", ...row,
      })),
    });
    await db.financialEntry.createMany({
      data: [
        { account_id: accountA.id, amount: "4.04" },
        { account_id: accountB.id, amount: "5.05" },
        { account_id: accountB.id, amount: "6.06" },
      ].map((row) => ({ ...money, direction: "in", payment_method: "cash", competencia: "2026-12", ...row })),
    });
    await db.cheque.createMany({
      data: [
        { account_id: accountA.id, cheque_number: "1", amount: "7.07" },
        { account_id: accountB.id, cheque_number: "2", amount: "8.08" },
      ].map((row) => ({ ...money, direction: "received", bank: "001", status: "registered", ...row })),
    });

    const app = express();
    app.use((request, _response, next) => {
      request.actor = actor;
      next();
    });
    app.use("/api/v1", createFinancialYardStampRouter());
    server = app.listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);

    async function getPending(query = "") {
      const response = await fetch(`${baseUrl}/api/v1/financial-yard-stamps/pending${query}`);
      return { status: response.status, body: await response.json() };
    }

    await t.test("T-F2-conta-origens distingue as duas contas nas três origens", async () => {
      assert.deepEqual(await getPending(`?account_id=${accountA.id}`), {
        status: 200,
        body: { data: [
          { origin: "title", count: 2, amountCents: 3003 },
          { origin: "entry", count: 1, amountCents: 404 },
          { origin: "cheque", count: 1, amountCents: 707 },
        ] },
      });
      assert.deepEqual(await getPending(`?account_id=${accountB.id}`), {
        status: 200,
        body: { data: [
          { origin: "title", count: 1, amountCents: 3103 },
          { origin: "entry", count: 2, amountCents: 1111 },
          { origin: "cheque", count: 1, amountCents: 808 },
        ] },
      });
    });
    await t.test("T-F2-conta-ausente mantém o título sem conta", async () => {
      assert.deepEqual(await getPending(), {
        status: 200,
        body: { data: [
          { origin: "title", count: 4, amountCents: 10110 },
          { origin: "entry", count: 3, amountCents: 1515 },
          { origin: "cheque", count: 2, amountCents: 1515 },
        ] },
      });
    });
    await t.test("T-F2-conta-tipo combina conta e tipo e preserva o agregado vazio", async () => {
      assert.deepEqual(await getPending(`?type=entry&account_id=${accountB.id}`), {
        status: 200, body: { data: [{ origin: "entry", count: 2, amountCents: 1111 }] },
      });
      assert.deepEqual(await getPending(`?type=title&account_id=${randomUUID()}`), {
        status: 200, body: { data: [{ origin: "title", count: 0, amountCents: 0 }] },
      });
    });
    await t.test("T-F2-conta-invalida recusa UUID malformado, vazio ou repetido", async () => {
      for (const query of [
        "?account_id=invalid",
        "?account_id=",
        `?account_id=${accountA.id}&account_id=${accountB.id}`,
        `?account_id=${accountA.id}&account_id=${accountA.id}`,
      ]) {
        const { status, body } = await getPending(query);
        assert.equal(status, 400, JSON.stringify(body));
        assert.equal(body.error.reason, "invalid_pending_account_id");
      }
    });
  } finally {
    try {
      if (server) await closeServer(server);
      await role?.drop();
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await db.$transaction([
          db.cheque.deleteMany({ where }),
          db.financialEntry.deleteMany({ where }),
          db.financialTitle.deleteMany({ where }),
          db.financialAccount.deleteMany({ where }),
          db.userAccessScope.deleteMany({ where }),
          db.userPermissionGrant.deleteMany({ where }),
          db.userRoleAssignment.deleteMany({ where }),
          db.role.deleteMany({ where: { tenant_id: tenantId } }),
          db.user.deleteMany({ where }),
          db.yard.deleteMany({ where }),
          db.branch.deleteMany({ where }),
          db.tenant.delete({ where: { id: tenantId } }),
        ]);
      }
    } finally {
      await db.$disconnect();
    }
  }
});
