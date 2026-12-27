import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaFinancialAccountRepository, RlsPrismaFinancialAccountRepository } from "../src/modules/financial-accounts/financial-account-prisma.repository.js";
import type { FinancialAccountWriteCheck } from "../src/modules/financial-accounts/financial-account.repository.js";
import { FinancialAccountService } from "../src/modules/financial-accounts/financial-account.service.js";
import { RlsPrismaFinancialYardAccess } from "../src/modules/financial-entries/financial-entry-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL?.trim();

test("N7 PostgreSQL: edição e inativação preservam as regras de alcance e vínculo", {
  skip: !url && "Defina DATABASE_URL para um PostgreSQL migrado.",
}, async (t) => {
  assert.ok(url);
  const admin = createPrismaClient(url);
  let runtime: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let cleanup: (() => Promise<unknown>) | undefined;
  t.after(async () => {
    try {
      await cleanup?.();
    } finally {
      try {
        await runtime?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  });
  runtime = await createEphemeralRole(admin, url, createPrismaClient);
  const client = runtime.client;

  const slug = `n7-contacorr-${randomUUID()}`;
  const { id: tenantId } = await admin.tenant.create({ data: { name: slug, slug, modules: ["finance"] } });
  const tenant = { tenant_id: tenantId };
  cleanup = () => admin.$transaction([
    admin.userAccessScope.deleteMany({ where: tenant }),
    admin.financialAccountYard.deleteMany({ where: tenant }),
    admin.yard.deleteMany({ where: tenant }),
    admin.financialAccount.deleteMany({ where: tenant }),
    admin.branch.deleteMany({ where: tenant }),
    admin.user.deleteMany({ where: tenant }),
    admin.tenant.delete({ where: { id: tenantId } }),
  ]);

  const branch = await admin.branch.create({ data: { ...tenant, name: "Filial", code: "N7" } });
  const linked = await admin.financialAccount.create({ data: { ...tenant, name: "Conta vinculada" } });
  const free = await admin.financialAccount.create({ data: { ...tenant, name: "Conta livre" } });
  const yard = await admin.yard.create({
    data: { ...tenant, branch_id: branch.id, name: "Pátio", address: "Endereço de teste", financial_account_id: linked.id },
  });
  const shared = await admin.financialAccount.create({ data: { ...tenant, name: "Conta compartilhada" } });
  const otherYard = await admin.yard.create({
    data: { ...tenant, branch_id: branch.id, name: "Outro pátio", address: "Endereço de teste", financial_account_id: shared.id },
  });
  await admin.financialAccountYard.createMany({
    data: [yard.id, otherYard.id].map((yardId) => ({ ...tenant, account_id: shared.id, yard_id: yardId })),
  });
  async function actor(yardId?: string) {
    const user = await admin.user.create({ data: { ...tenant, name: "Financeiro", email: `${randomUUID()}@example.invalid` } });
    await admin.userAccessScope.create({
      data: {
        ...tenant, user_id: user.id, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId,
        created_by: user.id, updated_by: user.id,
      },
    });
    return { tenantId, userId: user.id, roles: [], permissions: [] };
  }
  const restricted = await actor(yard.id);
  const organization = await actor();
  const accountService = new FinancialAccountService(
    new RlsPrismaFinancialAccountRepository(client),
    new RlsPrismaFinancialYardAccess(client),
  );

  assert.equal((await accountService.update(restricted, linked.id, { name: "Caixa do pátio" })).name, "Caixa do pátio");
  await assert.rejects(() => accountService.delete(restricted, linked.id), {
    statusCode: 409, reason: "account_in_use_by_yard",
  });
  await assert.rejects(() => accountService.update(restricted, free.id, { name: "Outro nome" }), {
    statusCode: 404, reason: "account_not_found",
  });
  await assert.rejects(() => accountService.delete(restricted, free.id), {
    statusCode: 404, reason: "account_not_found",
  });
  await assert.rejects(() => accountService.update(restricted, shared.id, { name: "Outro nome" }), {
    statusCode: 403, reason: "account_scope_forbidden",
  });
  await assert.rejects(() => accountService.delete(restricted, shared.id), {
    statusCode: 403, reason: "account_scope_forbidden",
  });
  for (const operation of ["update", "softDelete"] as const) {
    await t.test(`${operation} consulta o estado da própria transação e reverte a recusa`, async () => {
      const stagedName = `Conta da transação ${randomUUID()}`;
      const denied = new Error("recusa da conferência de escrita");
      await assert.rejects(() => withTenantRls(client, tenantId, async (tx) => {
        const staged = await tx.financialAccount.create({ data: { ...tenant, name: stagedName } });
        const repository = new PrismaFinancialAccountRepository(tx);
        const check: FinancialAccountWriteCheck = async (readReach) => {
          assert.ok(readReach);
          const reach = await readReach(organization);
          assert.equal(reach.organizationWide, true);
          assert.ok(reach.consolidated.has(staged.id), "a leitura tem de ver a conta ainda sem commit");
          throw denied;
        };
        if (operation === "update") {
          return repository.update({ tenantId, financialAccountId: free.id, name: "Nome recusado" }, check);
        }
        return repository.softDelete(tenantId, free.id, organization.userId, check);
      }), denied);
      assert.equal(await admin.financialAccount.count({ where: { ...tenant, name: stagedName } }), 0);
      const current = await admin.financialAccount.findUniqueOrThrow({
        where: { tenant_id_id: { tenant_id: tenantId, id: free.id } },
      });
      assert.equal(current.name, free.name);
      assert.equal(current.is_active, true);
    });
  }

  assert.equal((await accountService.delete(organization, free.id)).isActive, false);
  assert.deepEqual(
    await admin.financialAccount.findMany({ where: tenant, orderBy: { name: "asc" }, select: { name: true, is_active: true } }),
    [
      { name: "Caixa do pátio", is_active: true },
      { name: "Conta compartilhada", is_active: true },
      { name: "Conta livre", is_active: false },
    ],
  );
});
