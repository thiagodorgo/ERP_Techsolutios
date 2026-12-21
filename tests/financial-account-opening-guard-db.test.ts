import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("guarda do saldo de abertura exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  async function fixture() {
    const [{ createPrismaClient }, rls, accountModule, accountRepository] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/database/rls.js"),
      import("../src/modules/financial-accounts/index.js"),
      import("../src/modules/financial-accounts/financial-account-prisma.repository.js"),
    ]);
    const client = createPrismaClient(connectionString!);
    const tag = `m0404f2-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const tenant = await client.tenant.create({ data: { name: `Organização ${tag}`, slug: tag, modules: ["finance"] } });
    const actor = { tenantId: tenant.id, userId: randomUUID(), roles: ["finance"], permissions: ["financial_accounts:update"] };
    const repository = new accountRepository.RlsPrismaFinancialAccountRepository(client);
    const service = new accountModule.FinancialAccountService(repository);

    async function account(name: string, openingBalance = 100) {
      return rls.withTenantRls(client, tenant.id, (tx: any) =>
        tx.financialAccount.create({
          data: { tenant_id: tenant.id, name, currency: "BRL", opening_balance: openingBalance, is_active: true },
        }),
      );
    }

    async function entry(accountId: string, deleted = false) {
      return rls.withTenantRls(client, tenant.id, (tx: any) =>
        tx.financialEntry.create({
          data: {
            tenant_id: tenant.id,
            account_id: accountId,
            direction: "in",
            amount: 10,
            currency: "BRL",
            payment_method: "pix",
            occurred_at: new Date("2026-12-21T12:00:00.000Z"),
            competencia: "2026-12",
            deleted_at: deleted ? new Date() : null,
          },
        }),
      );
    }

    async function cleanup() {
      await client.$executeRawUnsafe("delete from financial_entries where tenant_id=$1::uuid", tenant.id);
      await client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenant.id);
      await client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenant.id);
      await client.$disconnect();
    }

    return { client, tenant, actor, service, account, entry, cleanup };
  }

  test("T15b-db lançamento apagado trava PATCH e erro não grava", async () => {
    const f = await fixture();
    try {
      const account = await f.account("Histórico DB");
      const deleted = await f.entry(account.id, true);
      assert.ok(deleted.deleted_at);
      const before = await f.client.financialAccount.findUniqueOrThrow({ where: { id: account.id } });
      await assert.rejects(
        () => f.service.update(f.actor, account.id, { opening_balance: 200 }),
        (error: any) => error.statusCode === 422 && error.reason === "account_has_movements",
      );
      const after = await f.client.financialAccount.findUniqueOrThrow({ where: { id: account.id } });
      assert.equal(after.opening_balance.toString(), before.opening_balance.toString());
      assert.equal(after.updated_at.getTime(), before.updated_at.getTime());
    } finally {
      await f.cleanup();
    }
  });

  test("T15c-db guarda filtra por conta e ajuste reservado continua aceito", async () => {
    const f = await fixture();
    try {
      const withHistory = await f.account("Com histórico DB");
      const clean = await f.account("Sem histórico DB");
      await f.entry(withHistory.id, true);
      const updated = await f.service.update(f.actor, clean.id, { opening_balance: 200 });
      assert.equal(updated.openingBalance, 200);

      const entriesBefore = await f.client.financialEntry.count({ where: { tenant_id: f.tenant.id, account_id: withHistory.id } });
      const { PrismaFinancialEntryRepository } = await import("../src/modules/financial-entries/financial-entry-prisma.repository.js");
      const { withTenantRls } = await import("../src/database/rls.js");
      await withTenantRls(f.client, f.tenant.id, (tx: any) =>
        new PrismaFinancialEntryRepository(tx).create({
          tenantId: f.tenant.id,
          accountId: withHistory.id,
          direction: "in",
          amount: 50,
          currency: "BRL",
          paymentMethod: "pix",
          occurredAt: new Date("2026-12-21T13:00:00.000Z"),
          competencia: "2026-12",
          reserveAccount: true,
        }),
      );
      const entriesAfter = await f.client.financialEntry.count({ where: { tenant_id: f.tenant.id, account_id: withHistory.id } });
      assert.equal(entriesAfter, entriesBefore + 1);
      assert.equal((await f.client.financialAccount.findUniqueOrThrow({ where: { id: withHistory.id } })).opening_balance.toString(), "100");
    } finally {
      await f.cleanup();
    }
  });
}
