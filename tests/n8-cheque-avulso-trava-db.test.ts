import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPgAdapter, createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaChequeRepository } from "../src/modules/cheques/cheque-prisma.repository.js";
import { ChequeService } from "../src/modules/cheques/cheque.service.js";
import type { Cheque, ChequeActorContext } from "../src/modules/cheques/cheque.types.js";
import { RlsPrismaAccountReader, RlsPrismaFinancialYardAccess } from "../src/modules/financial-entries/financial-entry-prisma.repository.js";
import { PrismaFinancialUnitOfWork } from "../src/modules/financial-uow/financial-uow-prisma.js";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

function createService(client: PrismaClient): ChequeService {
  return new ChequeService(
    new RlsPrismaChequeRepository(client),
    new RlsPrismaAccountReader(client),
    async () => new PrismaFinancialUnitOfWork(client),
    undefined,
    new RlsPrismaFinancialYardAccess(client),
  );
}

test("T-N8-DB: dois clears avulsos esperam na leitura travada e só um lança", { timeout: 60_000 }, async (t) => {
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "DATABASE_URL deve apontar para o banco migrado da suíte.");
  const applicationNames = [buildApplicationName("n8-cheque-a"), buildApplicationName("n8-cheque-b")] as const;
  const clients = applicationNames.map((applicationName) => new PrismaClient({
    adapter: createPgAdapter(withApplicationName(connection, applicationName)),
    transactionOptions: { timeout: 30_000 },
  }));
  const [client] = clients;
  assert.ok(client);
  t.after(async () => { await Promise.all(clients.map((peer) => peer.$disconnect())); });

  await Promise.all(clients.map((peer, index) => assertApplicationNamePropagated(peer, applicationNames[index]!)));

  const suffix = randomUUID();
  const tenant = await client.tenant.create({ data: { name: "Cheque avulso", slug: `n8-cheque-${suffix}` } });
  const tenantId = tenant.id;
  const actor: ChequeActorContext = {
    tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_entries:create"],
  };
  try {
    await concederOrganizacao(client, tenantId, actor.userId);
    const cheque = await withTenantRls(client, tenantId, async (tx) => {
      const account = await tx.financialAccount.create({
        data: { tenant_id: tenantId, name: "Conta de cheque", kind: "cash", currency: "BRL", is_active: true },
      });
      return tx.cheque.create({
        data: {
          tenant_id: tenantId, account_id: account.id, direction: "received",
          cheque_number: "8001", bank: "Banco", amount: 125, currency: "BRL", status: "deposited",
        },
      });
    });

    const attempts: { settled?: Promise<PromiseSettledResult<Cheque>[]> } = {};
    try {
      await withTenantRls(client, tenantId, async (tx) => {
        // A linha continua visível como deposited até soltar a trava da montagem.
        await tx.$queryRaw`SELECT id FROM cheques WHERE tenant_id = ${tenantId}::uuid AND id = ${cheque.id}::uuid FOR UPDATE`;
        attempts.settled = Promise.allSettled(clients.map((peer) => createService(peer).clear(actor, cheque.id)));
        await Promise.all(applicationNames.map((applicationName) => waitForOwnBlockedStatement(client, {
          applicationName,
          fragment: "SELECT id FROM cheques",
          label: "compensação bloqueada na leitura do cheque",
        })));
      });
    } finally {
      await attempts.settled;
    }
    const outcomes = await attempts.settled;
    assert.ok(outcomes);

    const winners = outcomes.filter((outcome) => outcome.status === "fulfilled");
    const losers = outcomes.filter((outcome) => outcome.status === "rejected");
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0]?.reason.statusCode, 409);
    assert.equal(losers[0]?.reason.reason, "transition_conflict");

    await withTenantRls(client, tenantId, async (tx) => {
      const persisted = await tx.cheque.findFirstOrThrow({ where: { tenant_id: tenantId, id: cheque.id } });
      const entries = await tx.financialEntry.findMany({ where: { tenant_id: tenantId } });
      assert.equal(persisted.status, "cleared");
      assert.equal(entries.length, 1);
      assert.equal(entries[0]?.id, persisted.cleared_entry_id);
      assert.equal(entries[0]?.id, winners[0]?.value.clearedEntryId);
      assert.equal(entries[0]?.category, "cheque_clearing");
      assert.equal(entries[0]?.amount.toNumber(), 125);
    });
  } finally {
    await withTenantRls(client, tenantId, async (tx) => {
      await tx.cheque.deleteMany({ where: { tenant_id: tenantId } });
      await tx.financialEntry.deleteMany({ where: { tenant_id: tenantId } });
      await limparMontagem(tx, tenantId);
      await tx.financialAccount.deleteMany({ where: { tenant_id: tenantId } });
      await tx.user.deleteMany({ where: { tenant_id: tenantId } });
    });
    await client.branch.deleteMany({ where: { tenant_id: tenantId } });
    await client.tenant.delete({ where: { id: tenantId } });
  }
});

test("T-N9-DB: 20 compensações avulsas simultâneas gravam com o pool padrão", { timeout: 60_000 }, async (t) => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL deve apontar para o banco migrado da suíte.");
  const client = createPrismaClient(connectionString);
  t.after(() => client.$disconnect());

  const { id: tenantId } = await client.tenant.create({
    data: { name: "Compensações avulsas", slug: `n9-cheque-${randomUUID()}` },
  });
  const actor: ChequeActorContext = {
    tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_entries:create"],
  };
  const count = 20;
  try {
    await concederOrganizacao(client, tenantId, actor.userId);
    const { account, yard, cheques } = await withTenantRls(client, tenantId, async (tx) => {
      const account = await tx.financialAccount.create({
        data: { tenant_id: tenantId, name: "Conta de compensação", kind: "cash", currency: "BRL", is_active: true },
      });
      const yard = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: await insertFilialSql(tx, tenantId), name: "Pátio de compensação", address: "Pátio", financial_account_id: account.id },
      });
      const cheques = await tx.cheque.createManyAndReturn({
        data: Array.from({ length: count }, (_, index) => ({
          tenant_id: tenantId, yard_id: yard.id, account_id: account.id, direction: "received",
          cheque_number: String(index + 1), bank: "Banco", amount: 125, currency: "BRL", status: "deposited",
        })),
      });
      return { account, yard, cheques };
    });

    const service = createService(client);
    const attempts = await Promise.allSettled(cheques.map(({ id }) => service.clear(actor, id)));
    const failures = attempts.flatMap((attempt) => attempt.status === "rejected" ? [String(attempt.reason)] : []);
    assert.equal(failures.length, 0, `${count - failures.length}/${count} compensações confirmadas: ${failures[0] ?? ""}`);

    await withTenantRls(client, tenantId, async (tx) => {
      const persisted = await tx.cheque.findMany({ where: { tenant_id: tenantId } });
      const entries = await tx.financialEntry.findMany({ where: { tenant_id: tenantId } });
      assert.equal(persisted.length, count);
      assert.equal(entries.length, count);
      assert.deepEqual(
        new Set(persisted.map((cheque) => cheque.cleared_entry_id)),
        new Set(entries.map((entry) => entry.id)),
      );
      for (const cheque of persisted) assert.equal(cheque.status, "cleared");
      for (const entry of entries) {
        assert.equal(entry.account_id, account.id);
        assert.equal(entry.yard_id, yard.id);
        assert.equal(entry.category, "cheque_clearing");
        assert.equal(entry.direction, "in");
        assert.equal(entry.amount.toNumber(), 125);
      }
    });
  } finally {
    await withTenantRls(client, tenantId, async (tx) => {
      await tx.cheque.deleteMany({ where: { tenant_id: tenantId } });
      await tx.financialEntry.deleteMany({ where: { tenant_id: tenantId } });
      await limparMontagem(tx, tenantId);
      await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
      await tx.financialAccount.deleteMany({ where: { tenant_id: tenantId } });
      await tx.user.deleteMany({ where: { tenant_id: tenantId } });
    });
    await client.branch.deleteMany({ where: { tenant_id: tenantId } });
    await client.tenant.delete({ where: { id: tenantId } });
  }
});
