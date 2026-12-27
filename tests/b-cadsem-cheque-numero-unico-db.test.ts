import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaChequeRepository, RlsPrismaChequeRepository } from "../src/modules/cheques/cheque-prisma.repository.js";
import { setTenantRlsContext, withTenantRls } from "../src/database/rls.js";
import { buildApplicationName, withApplicationName, waitForOwnBlockedStatement, assertApplicationNamePropagated, captureSettled } from "./helpers/pg-barrier.js";

const connection = process.env.DATABASE_URL;
test("índice real e trava serializam criações e reservam números excluídos", async () => {
  assert.ok(connection, "DATABASE_URL é obrigatório");
  const name = buildApplicationName("cadsem-cheque");
  const client = createPrismaClient(withApplicationName(connection, name));
  const tenant = await client.tenant.create({ data: { name: "Teste de cheque", slug: `cheque-${randomUUID()}` } });
  const account = await withTenantRls(client, tenant.id, tx => tx.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta" } }));
  const input = { tenantId: tenant.id, accountId: account.id, direction: "received", chequeNumber: "10", bank: "Banco", amount: 100, currency: "BRL", isSight: true };
  const repository = new RlsPrismaChequeRepository(client);
  let release!: () => void;
  let inserted!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const ready = new Promise<void>(r => { inserted = r; });
  try {
    await assertApplicationNamePropagated(client, name);
    const winner = captureSettled(client.$transaction(async tx => {
      await setTenantRlsContext(tx, tenant.id);
      const result = await new PrismaChequeRepository(tx).create(input);
      inserted(); await gate; return result;
    }, { timeout: 30000 }));
    await Promise.race([ready, winner.then(result => { throw new Error(`primeira transação terminou cedo: ${JSON.stringify(result)}`); })]);
    const loser = captureSettled(repository.create(input));
    try { await waitForOwnBlockedStatement(client, { applicationName: name, fragment: "pg_advisory_xact_lock", label: "cadastro concorrente" }); }
    finally { release(); }
    const first = await winner, second = await loser;
    assert.equal(first.status, "fulfilled");
    assert.equal(second.status, "rejected");
    if (second.status === "rejected") assert.deepEqual([second.reason.statusCode, second.reason.reason], [409,"cheque_number_exists"]);
    // Um escritor externo não usa a trava: o índice ainda vence a corrida e a API precisa traduzir o conflito.
    let releaseRaw!: () => void;
    let rawReady!: () => void;
    const rawGate = new Promise<void>(r => { releaseRaw = r; });
    const rawInserted = new Promise<void>(r => { rawReady = r; });
    const external = captureSettled(client.$transaction(async tx => {
      await setTenantRlsContext(tx, tenant.id);
      await tx.cheque.create({ data: { tenant_id: tenant.id, account_id: account.id, direction: "received", cheque_number: "raw-race", bank: "B", amount: 100 } });
      rawReady(); await rawGate;
    }, { timeout: 30000 }));
    await Promise.race([rawInserted, external.then(result => { throw new Error(`escrita externa terminou cedo: ${JSON.stringify(result)}`); })]);
    const raced = captureSettled(repository.create({ ...input, chequeNumber: "raw-race" }));
    try { await waitForOwnBlockedStatement(client, { applicationName: name, fragment: "INSERT", label: "índice concorrente" }); }
    finally { releaseRaw(); }
    assert.equal((await external).status, "fulfilled");
    const conflict = await raced;
    assert.equal(conflict.status, "rejected");
    if (conflict.status === "rejected") assert.deepEqual([conflict.reason.statusCode, conflict.reason.reason], [409, "cheque_number_exists"], String(conflict.reason));
    const rows = await withTenantRls(client, tenant.id, tx => tx.cheque.findMany({ where: { tenant_id: tenant.id, cheque_number: "10" } }));
    assert.equal(rows.length, 1); assert.equal(rows[0]?.is_sight, true); assert.equal(rows[0]?.due_date, null);
    await withTenantRls(client, tenant.id, tx => tx.cheque.update({ where: { id: rows[0]!.id }, data: { deleted_at: new Date() } }));
    await assert.rejects(() => repository.create(input), { statusCode: 409, reason: "cheque_number_exists" });
    await assert.rejects(() => withTenantRls(client, tenant.id, tx => tx.cheque.create({ data: { tenant_id: tenant.id, account_id: account.id, direction: "received", cheque_number: "new", bank: "B", amount: 10 } }).then(() => tx.cheque.create({ data: { tenant_id: tenant.id, account_id: account.id, direction: "received", cheque_number: "new", bank: "B", amount: 10 } }))), (error: any) => error.code === "P2002");
  } finally {
    release();
    await withTenantRls(client, tenant.id, async tx => { await tx.cheque.deleteMany({ where: { tenant_id: tenant.id } }); await tx.financialAccount.deleteMany({ where: { tenant_id: tenant.id } }); });
    await client.tenant.delete({ where: { id: tenant.id } });
    await client.$disconnect();
  }
});
