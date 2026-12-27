import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PrismaFinancialAccountRepository, RlsPrismaFinancialAccountRepository } from "../src/modules/financial-accounts/financial-account-prisma.repository.js";
import { InMemoryFinancialAccountRepository, type FinancialAccountWriteCheck } from "../src/modules/financial-accounts/financial-account.repository.js";
import { FinancialAccountService } from "../src/modules/financial-accounts/financial-account.service.js";
import type { FinancialAccountActorContext } from "../src/modules/financial-accounts/financial-account.types.js";
import type { FinancialYardAccess } from "../src/modules/financial-entries/financial-entry.repository.js";

const actor: FinancialAccountActorContext = {
  tenantId: randomUUID(),
  userId: randomUUID(),
  roles: [],
  permissions: [],
};

for (const operation of ["update", "delete"] as const) {
  test(`N7 memória: ${operation} preserva a conta quando a conferência da escrita recusa`, async () => {
    const repository = new InMemoryFinancialAccountRepository();
    const account = await new FinancialAccountService(repository).create(actor, { name: "Caixa" });
    let checks = 0;
    const yardAccess: Pick<FinancialYardAccess, "accountReach"> = {
      accountReach: async () => ({
        organizationWide: false,
        reachable: new Set([account.id]),
        consolidated: new Set(++checks === 1 ? [account.id] : []),
      }),
    };
    const service = new FinancialAccountService(repository, yardAccess);

    await assert.rejects(
      () => operation === "update" ? service.update(actor, account.id, { name: "Caixa revisado" }) : service.delete(actor, account.id),
      { statusCode: 403, reason: "account_scope_forbidden" },
    );
    assert.equal(checks, 2);
    assert.deepEqual(await repository.findById(actor.tenantId, account.id), account);
  });

  test(`N7 Prisma: ${operation} executa a conferência após a trava e antes da gravação`, async () => {
    const id = randomUUID();
    const denied = new Error("conferência recusou");
    const steps: string[] = [];
    const repository = new PrismaFinancialAccountRepository({
      $queryRaw: async (query: { readonly sql: string }) => {
        if (query.sql.includes("FOR UPDATE")) {
          steps.push("trava");
          return [{ id }];
        }
        return [{ found: false }];
      },
      yard: { findFirst: async () => null },
      financialAccount: {
        updateManyAndReturn: async () => {
          steps.push("gravação");
          return [];
        },
      },
    } as never);
    const check = async () => {
      steps.push("conferência");
      throw denied;
    };

    await assert.rejects(
      () => operation === "update"
        ? repository.update({ tenantId: actor.tenantId, financialAccountId: id, name: "Caixa revisado" }, check)
        : repository.softDelete(actor.tenantId, id, actor.userId, check),
      denied,
    );
    assert.deepEqual(steps, ["trava", "conferência"]);
  });

  test(`N7 Prisma: ${operation} lê alcance com o cliente da transação de escrita`, async () => {
    const id = randomUUID();
    const steps: string[] = [];
    const tx = {
      $executeRaw: async () => { steps.push("contexto"); },
      $queryRaw: async (query: { readonly sql: string } | TemplateStringsArray) => {
        if ("sql" in query && query.sql.includes("FOR UPDATE")) {
          steps.push("trava");
          return [{ id }];
        }
        assert.ok(Array.isArray(query));
        assert.match(query.join(""), /FROM financial_account_yards/);
        steps.push("vínculos");
        return [];
      },
      financialEntry: {
        groupBy: async () => {
          steps.push("lançamentos");
          return [];
        },
      },
    };
    const repository = new RlsPrismaFinancialAccountRepository({
      $transaction: async (work: (client: typeof tx) => Promise<unknown>, options: { isolationLevel: string }) => {
        assert.equal(options.isolationLevel, "ReadCommitted");
        return work(tx);
      },
    } as never);
    const denied = new Error("recusa após a leitura transacional");
    const check: FinancialAccountWriteCheck = async (readReach) => {
      assert.ok(readReach);
      const reach = await readReach({ tenantId: actor.tenantId, userId: "sem-usuário" });
      assert.equal(reach.organizationWide, false);
      assert.equal(reach.reachable.size, 0);
      throw denied;
    };

    await assert.rejects(
      () => operation === "update"
        ? repository.update({ tenantId: actor.tenantId, financialAccountId: id, name: "Caixa revisado" }, check)
        : repository.softDelete(actor.tenantId, id, actor.userId, check),
      denied,
    );
    assert.deepEqual(steps, ["contexto", "trava", "vínculos", "lançamentos"]);
  });
}
