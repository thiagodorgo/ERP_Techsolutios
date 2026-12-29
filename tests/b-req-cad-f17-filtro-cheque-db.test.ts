import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// -----------------------------------------------------------------------------------------------
// B-REQUISITOS-CADASTROS · F17 (CA-F17-FILTRO) — prova -db do filtro "Cheques sem bom-para"
// (emenda-B-REQUISITOS-CADASTROS-F17-2812) no Postgres real: o MESMO predicado do repositório em
// memória (due_date IS NULL e is_sight IS DISTINCT FROM TRUE, na forma OR explícita do Prisma) alimenta
// o findMany paginado e o count do GET. A releitura da semente confirma que as regras do banco
// aceitam o legado e conservam tanto is_sight nulo quanto falso.
// -----------------------------------------------------------------------------------------------

test("T-F17-FILTRO-db · GET com missing_settlement filtra antes de paginar/contar no Postgres; legado nulo entra; filtros combinados mantêm o alcance atual", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL obrigatório");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { RlsPrismaChequeRepository } = await import("../src/modules/cheques/cheque-prisma.repository.js");
  const { ChequeService } = await import("../src/modules/cheques/cheque.service.js");
  const db = createPrismaClient(connectionString);
  const tenant = await db.tenant.create({ data: { name: "Teste filtro F17", slug: `f17-${randomUUID()}` } });
  try {
    const account = await withTenantRls(db, tenant.id, (tx) => tx.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta" } }));
    const reader = { findAccount: async () => ({ id: account.id, name: "Conta", currency: "BRL", isActive: true, openingBalance: 0 }) };
    const service = new ChequeService(new RlsPrismaChequeRepository(db), reader);
    const actor = { tenantId: tenant.id, userId: randomUUID(), roles: [], permissions: [] };

    // Formas atuais pelo serviço: à vista (sem data, is_sight=true) e pré-datado (com bom-para).
    const sight = await service.create(actor, { account_id: account.id, direction: "received", cheque_number: "V1", bank: "Banco", amount: 100, is_sight: true });
    const dated = await service.create(actor, { account_id: account.id, direction: "received", cheque_number: "P1", bank: "Banco", amount: 200, due_date: "2027-01-05" });
    assert.equal(sight.isSight, true);
    assert.ok(dated.dueDate, "o pré-datado nasce com data de bom para");

    // A semente nula ou falsa deve passar pelas regras atuais e permanecer igual na leitura.
    const legacy = await withTenantRls(db, tenant.id, async (tx) => {
      const ids: string[] = [];
      for (const [chequeNumber, isSight] of [["L1", null], ["L2", null], ["L3", false]] as const) {
        const cheque = await tx.cheque.create({
          data: {
            tenant_id: tenant.id,
            account_id: account.id,
            direction: "received",
            cheque_number: chequeNumber,
            bank: "Banco",
            amount: 100,
            due_date: null,
            is_sight: isSight,
          },
          select: { id: true, due_date: true, is_sight: true },
        });
        assert.equal(cheque.due_date, null);
        assert.equal(cheque.is_sight, isSight);
        ids.push(cheque.id);
      }
      return ids;
    });
    const seeded = await withTenantRls(db, tenant.id, (tx) => tx.cheque.findMany({
      where: { id: { in: legacy } },
      orderBy: { cheque_number: "asc" },
      select: { due_date: true, is_sight: true },
    }));
    assert.deepEqual(seeded, [
      { due_date: null, is_sight: null },
      { due_date: null, is_sight: null },
      { due_date: null, is_sight: false },
    ]);

    // Sem filtro: a consulta atual devolve as 5 linhas do escopo (o mesmo alcance de hoje).
    assert.equal((await service.list(actor, {})).total, 5);

    // Com filtro: só o legado (sem data e sem indicação positiva de à vista), contado antes da paginação.
    const filtered = await service.list(actor, { missing_settlement: "true" });
    assert.equal(filtered.total, 3);
    assert.deepEqual(filtered.items.map((cheque) => cheque.id).sort(), [...legacy].sort());

    // Página posterior: total real e página composta sobre o conjunto JÁ filtrado.
    const page = await service.list(actor, { missing_settlement: "true", limit: 2, offset: 2 });
    assert.equal(page.total, 3, "o count usa o mesmo WHERE do findMany paginado");
    assert.equal(page.items.length, 1);

    // Filtros combinados seguem valendo; false mantém a consulta atual.
    assert.equal((await service.list(actor, { missing_settlement: "true", direction: "received", status: "registered", account_id: account.id })).total, 3);
    assert.equal((await service.list(actor, { missing_settlement: "true", direction: "issued" })).total, 0);
    assert.equal((await service.list(actor, { missing_settlement: "false" })).total, 5);

    // GET de verdade no banco: o parâmetro atravessa a rota, o gate atual aceita o mesmo papel de hoje
    // e a resposta carrega o total do conjunto filtrado (findMany + count sob o mesmo WHERE).
    const express = (await import("express")).default;
    const { createChequeRouter } = await import("../src/modules/cheques/cheque.routes.js");
    const app = express();
    app.use(express.json());
    app.use(createChequeRouter(async () => service));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/cheques`;
      const headers = { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": actor.userId, "x-role": "tenant_admin" };
      const filters = `account_id=${account.id}&direction=received&status=registered`;
      const response = await fetch(`${url}?${filters}&missing_settlement=true&limit=2&offset=2`, { headers });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { items: Array<{ id: string; dueDate: string | null; isSight: boolean | null }>; pagination: { total: number; limit: number; offset: number } };
      assert.equal(body.pagination.total, 3);
      assert.equal(body.items.length, 1);
      for (const item of body.items) {
        assert.ok(legacy.includes(item.id));
        assert.equal(item.dueDate, null, "toda linha filtrada não tem data de bom para");
        assert.notEqual(item.isSight, true, "nenhuma linha com indicação positiva de à vista entra no filtro");
      }
      const excluded = await fetch(`${url}?account_id=${account.id}&direction=issued&status=registered&missing_settlement=true`, { headers });
      assert.equal(excluded.status, 200);
      assert.equal(((await excluded.json()) as { pagination: { total: number } }).pagination.total, 0);
      const plain = await fetch(`${url}?${filters}`, { headers });
      assert.equal(plain.status, 200);
      assert.equal(((await plain.json()) as { pagination: { total: number } }).pagination.total, 5, "o GET sem filtro mantém o alcance atual");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  } finally {
    await withTenantRls(db, tenant.id, async (tx) => {
      await tx.cheque.deleteMany({ where: { tenant_id: tenant.id } });
      await tx.financialAccount.deleteMany({ where: { tenant_id: tenant.id } });
    });
    await db.tenant.delete({ where: { id: tenant.id } });
    await db.$disconnect();
  }
});
