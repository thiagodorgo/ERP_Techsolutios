import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

const databaseUrl = process.env.DATABASE_URL?.trim();
const permissions = ["financial_titles:update", "financial_entries:update"] as const;

test("F2 · pendências do carimbo financeiro por tipo", { skip: !databaseUrl && "Requer Postgres migrado" }, async (t) => {
  assert.ok(databaseUrl);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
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

    const slug = `carimbo-tipo-${randomUUID()}`;
    const tenant = await db.tenant.create({ data: { name: slug, slug, modules: ["finance"] } });
    tenantId = tenant.id;
    const tenantData = { tenant_id: tenant.id };
    const branch = await db.branch.create({ data: { ...tenantData, name: "Filial", code: "F2" } });
    const yard = await db.yard.create({
      data: { ...tenantData, branch_id: branch.id, name: "Pátio", address: "Endereço de teste" },
    });
    const auditor = await ensureSharedGlobalRole(db, { key: "auditor", name: "Auditoria", scope: "tenant" });

    async function createActor(grants: readonly (typeof permissions)[number][], organizationWide = true) {
      const user = await db.user.create({
        data: { ...tenantData, name: "Auditoria", email: `${randomUUID()}@example.invalid` },
      });
      const actorData = { ...tenantData, user_id: user.id };
      await db.userRoleAssignment.create({ data: { ...actorData, role_id: auditor.id } });
      for (const key of grants) {
        const permission = await ensurePermission(db, key);
        await db.userPermissionGrant.create({
          data: {
            ...actorData, permission_id: permission.id, effect: "allow", reason: "Teste do carimbo",
            expires_at: new Date(Date.now() + 86_400_000), created_by: user.id, updated_by: user.id,
          },
        });
      }
      await db.userAccessScope.create({
        data: {
          ...actorData, created_by: user.id, updated_by: user.id,
          ...(organizationWide ? { scope_type: "ORGANIZATION" } : { scope_type: "YARD", yard_id: yard.id }),
        },
      });
      return jwtFixtureActor(tenant.id, user.id, []);
    }

    const actors = {
      full: await createActor(permissions),
      titlesOnly: await createActor([permissions[0]]),
      entriesOnly: await createActor([permissions[1]]),
      yardOnly: await createActor(permissions, false),
    };
    const app = express();
    app.use((request, _response, next) => {
      const identity = request.header("x-test-identity") as keyof typeof actors;
      request.actor = actors[identity];
      next();
    });
    app.use("/api/v1", createFinancialYardStampRouter());
    server = app.listen(0, "127.0.0.1");
    const baseUrl = await getBaseUrl(server);

    const account = await db.financialAccount.create({
      data: { ...tenantData, name: "Caixa", kind: "cash", currency: "BRL", opening_balance: 0, is_active: true },
    });
    const date = new Date("2026-12-01T12:00:00Z");
    const money = { ...tenantData, currency: "BRL" };
    const accountMoney = { ...money, account_id: account.id };
    await db.financialTitle.createMany({
      data: [
        { amount: "10.01" },
        { amount: "20.02" },
        { amount: "100.00", yard_id: yard.id },
        { amount: "200.00", deleted_at: date },
      ].map((row) => ({
        ...money, direction: "receivable", party_type: "customer", party_name: "Cliente",
        issue_date: date, due_date: date, paid_amount: 0, status: "open", competencia: "2026-12", ...row,
      })),
    });
    await db.financialEntry.createMany({
      data: ["4.04", "5.05", "6.06"].map((amount) => ({
        ...accountMoney, direction: "in", amount, payment_method: "cash", competencia: "2026-12",
      })),
    });
    await db.cheque.create({
      data: {
        ...accountMoney, direction: "received", cheque_number: "1", bank: "001", amount: "7.07", status: "registered",
      },
    });

    const snapshot = () => {
      const byId = { where: tenantData, orderBy: { id: "asc" } } as const;
      return db.$transaction([
        db.financialTitle.findMany(byId),
        db.financialEntry.findMany(byId),
        db.cheque.findMany(byId),
        db.financialYardStampBatch.findMany(byId),
        db.financialYardStampItem.findMany(byId),
      ]);
    };
    const before = await snapshot();
    const expected = [
      { origin: "title", count: 2, amountCents: 3003 },
      { origin: "entry", count: 3, amountCents: 1515 },
      { origin: "cheque", count: 1, amountCents: 707 },
    ];

    async function getPending(query = "", actor: keyof typeof actors = "full") {
      const response = await fetch(`${baseUrl}/api/v1/financial-yard-stamps/pending${query}`, {
        headers: { "x-test-identity": actor },
      });
      return { status: response.status, body: await response.json() };
    }

    for (const totals of expected) {
      await t.test(`T-F2-tipo-${totals.origin} filtra quantidade e centavos`, async () => {
        assert.deepEqual(await getPending(`?type=${totals.origin}`), { status: 200, body: { data: [totals] } });
      });
    }
    await t.test("T-F2-sem-filtro preserva as três linhas", async () => {
      assert.deepEqual(await getPending(), { status: 200, body: { data: expected } });
    });
    await t.test("T-F2-invalido recusa tipo desconhecido, vazio ou repetido", async () => {
      for (const query of ["?type=unknown", "?type=", "?type=title&type=entry", "?type=title&type=title"]) {
        const { status, body } = await getPending(query);
        assert.equal(status, 400, `${query}: ${JSON.stringify(body)}`);
        assert.equal(body.error.reason, "invalid_pending_type");
      }
    });
    await t.test("T-F2-permissoes exige as duas chaves e o alcance de organização", async () => {
      for (const identity of ["titlesOnly", "entriesOnly", "yardOnly"] as const) {
        const { status, body } = await getPending("?type=title", identity);
        assert.equal(status, 403, `${identity}: ${JSON.stringify(body)}`);
        assert.equal(body.data, undefined);
        const reason = identity === "yardOnly" ? "organization_scope_required" : "permission_required";
        assert.equal(body.error.reason, reason);
      }
      const { status, body } = await getPending("?type=unknown", "yardOnly");
      assert.equal(status, 403);
      assert.equal(body.error.reason, "organization_scope_required");
    });
    await t.test("T-F2-somente-leitura preserva registros financeiros e lotes", async () => {
      assert.deepEqual(await snapshot(), before);
    });
  } finally {
    try {
      if (server) await closeServer(server);
      await role?.drop();
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await db.$transaction([
          db.financialYardStampItem.deleteMany({ where }),
          db.financialYardStampBatch.deleteMany({ where }),
          db.cheque.deleteMany({ where }),
          db.financialEntry.deleteMany({ where }),
          db.financialTitle.deleteMany({ where }),
          db.financialAccount.deleteMany({ where }),
          db.userAccessScope.deleteMany({ where }),
          db.userPermissionGrant.deleteMany({ where }),
          db.userRoleAssignment.deleteMany({ where }),
          db.auditLog.deleteMany({ where }),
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
