import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

// B-LEG-M04-04 F1 — o que só o PostgreSQL REAL prova para o extrato (A2/G-2): RLS (statement só
// vê linhas da organização, M3), ordenação `occurred_at ASC, id ASC` estável sob empate, saldo
// corrente sob paginação SEM reset de página (T7b; M21), `closing_balance_cents` coerente com
// `ordering=desc` (T7c; M24/M25), `total == N` devolvido por COUNT separado mesmo em página vazia
// (T7d; E-1) e atomicidade de leitura (T8). Molde do arnês: tests/leg-m04-03a-lists-db.test.ts e
// tests/financial-entry-reverse-restore-db.test.ts.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("extrato (banco real) exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const importacoes = () =>
    Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/database/rls.js"),
      import("../src/config/business-time.js"),
      import("../src/modules/financial-entries/index.js"),
    ]);

  type Ator = {
    readonly tenantId: string;
    readonly userId: string;
    readonly roles: readonly string[];
    readonly permissions: readonly string[];
  };

  // B-J4: o extrato só sai a quem alcança o dinheiro; o ator de cada organização nasce com ela, com a concessão.
  const atores = new Map<string, string>();
  function atorDe(tenantId: string): Ator {
    return { tenantId, userId: atores.get(tenantId) ?? randomUUID(), roles: ["finance"], permissions: ["financial_entries:read"] };
  }

  async function criarOrganizacao(client: any, tag: string) {
    const marca = `m0404a-${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const tenant = await client.tenant.create({
      data: { name: `Organização M04 04a ${marca}`, slug: marca, modules: ["dashboard", "finance"] },
    });
    const userId = randomUUID();
    atores.set(tenant.id, userId);
    await concederOrganizacao(client, tenant.id, userId); // D-DONO-2112, item 17
    return { tenantId: tenant.id as string, marca };
  }

  async function criarConta(client: any, rls: any, tenantId: string, marca: string, openingBalance = 0) {
    const id = randomUUID();
    await rls.withTenantRls(client, tenantId, (tx: any) =>
      tx.financialAccount.create({
        data: { id, tenant_id: tenantId, name: `Caixa ${marca}`, opening_balance: openingBalance, currency: "BRL", is_active: true },
      }),
    );
    return id;
  }

  type SementeLancamento = {
    readonly id?: string;
    readonly amount: number;
    readonly direction?: "in" | "out";
    readonly occurredAt: Date;
    readonly paymentMethod?: string;
    readonly category?: string;
    readonly deleted?: boolean;
  };

  async function semearLancamento(client: any, rls: any, tempo: any, tenantId: string, accountId: string, semente: SementeLancamento) {
    const id = semente.id ?? randomUUID();
    await rls.withTenantRls(client, tenantId, (tx: any) =>
      tx.financialEntry.create({
        data: {
          id,
          tenant_id: tenantId,
          account_id: accountId,
          direction: semente.direction ?? "in",
          amount: semente.amount,
          currency: "BRL",
          payment_method: semente.paymentMethod ?? "pix",
          category: semente.category ?? null,
          occurred_at: semente.occurredAt,
          competencia: tempo.deriveCompetencia(semente.occurredAt),
          deleted_at: semente.deleted ? new Date() : null,
        },
      }),
    );
    return id;
  }

  // Cinco lançamentos +100,−30,+50,+20,−10 → saldos cronológicos [100, 70, 120, 140, 130]
  // (account_balance = 130). Instantes distintos para a ordem ser determinística.
  async function semearCinco(client: any, rls: any, tempo: any, tenantId: string, accountId: string) {
    const seq: SementeLancamento[] = [
      { amount: 100, direction: "in", occurredAt: new Date("2026-05-01T12:00:00.000Z") },
      { amount: 30, direction: "out", occurredAt: new Date("2026-05-02T12:00:00.000Z") },
      { amount: 50, direction: "in", occurredAt: new Date("2026-05-03T12:00:00.000Z") },
      { amount:20, direction: "in", occurredAt: new Date("2026-05-04T12:00:00.000Z") },
      { amount:10, direction: "out", occurredAt: new Date("2026-05-05T12:00:00.000Z") },
    ];
    for (const semente of seq) {
      await semearLancamento(client, rls, tempo, tenantId, accountId, semente);
    }
  }

  async function limparOrganizacao(client: any, tenantId: string) {
    await client.$executeRawUnsafe("delete from financial_entries where tenant_id=$1::uuid", tenantId);
    await limparMontagem(client, tenantId);
    await client.$executeRawUnsafe("delete from users where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
  }

  test("T7-db: RLS e ordenação estável sob empate; statement só vê linhas do tenant", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const a = await criarOrganizacao(client, "rls");
    const b = await criarOrganizacao(client, "rlsb");
    try {
      const contaA = await criarConta(client, rls, a.tenantId, a.marca);
      const contaB = await criarConta(client, rls, b.tenantId, b.marca);

      // Empate de occurred_at: a ordem cai no tie-break por id. Ids escolhidos para ordenar.
      const instante = new Date("2026-05-10T12:00:00.000Z");
      const id1 = "00000000-0000-0000-0000-000000000001";
      const id2 = "00000000-0000-0000-0000-000000000002";
      await semearLancamento(client, rls, tempo, a.tenantId, contaA, { id: id1, amount: 10, occurredAt: instante });
      await semearLancamento(client, rls, tempo, a.tenantId, contaA, { id: id2, amount: 20, occurredAt: instante });
      await semearLancamento(client, rls, tempo, b.tenantId, contaB, { amount: 999, occurredAt: instante });

      const resultado = await (await fin.createDefaultFinancialEntryService()).statement(atorDe(a.tenantId), contaA, {});
      assert.equal(resultado.total, 2, "a linha da organização B não vaza para A (M3)");
      assert.deepEqual(
        resultado.items.map((item: any) => item.entry.id),
        [id1, id2],
        "empate de occurred_at resolvido por id ASC estável",
      );
      assert.deepEqual(
        resultado.items.map((item: any) => item.saldoCorrenteCents),
        [1000, 3000],
        "saldo corrente acumula na ordem occurred_at+id",
      );
      assert.equal(resultado.accountBalanceCents, 3000);
      assert.equal(resultado.closingBalanceCents, 3000);

      // Conta de outra organização sob o ator de B nunca devolve a conta de A (404, nunca vazamento).
      const FinError = (fin as any).FinancialEntryError;
      await assert.rejects(
        async () => (await fin.createDefaultFinancialEntryService()).statement(atorDe(b.tenantId), contaA, {}),
        (e: unknown) => e instanceof FinError && e.statusCode === 404 && e.reason === "account_not_found",
      );
    } finally {
      await limparOrganizacao(client, b.tenantId);
      await limparOrganizacao(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("T7b-db: offset>0 mantém o acumulado; closing é o saldo da última linha EXIBIDA (≠ account_balance)", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId } = await criarOrganizacao(client, "t7b");
    try {
      const conta = await criarConta(client, rls, tenantId, "t7b");
      await semearCinco(client, rls, tempo, tenantId, conta);

      const resultado = await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, { limit: 2, offset: 2 });
      const print = await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, { print: "true", limit: 2, offset: 2 });
      assert.equal(print.items.length, 5);
      assert.equal(print.closingBalanceCents, print.items[4]!.saldoCorrenteCents);
      assert.equal(resultado.total, 5, "total do recorte independente da paginação");
      assert.deepEqual(
        resultado.items.map((item: any) => item.saldoCorrenteCents),
        [12000, 14000],
        "a primeira linha devolvida já carrega o acumulado das 2 anteriores (M21)",
      );
      assert.equal(resultado.closingBalanceCents, 14000, "closing == saldo da última linha exibida (G-2)");
      assert.equal(resultado.accountBalanceCents, 13000, "saldo COMPLETO da conta, campo separado (M26)");
      assert.notEqual(resultado.closingBalanceCents, resultado.accountBalanceCents, "página intermediária: closing(140) != account_balance(130)");
      assert.equal(resultado.totals.inflowCents, 17000);
      assert.equal(resultado.totals.outflowCents, 4000);
      assert.equal(resultado.totals.netCents, 13000);
      assert.equal(resultado.totals.count, 5);
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });


  test("P-EXTRATO-RETRATO-db: recusa página quando uma linha mudou sem alterar a quantidade ou os totais", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId } = await criarOrganizacao(client, "retrato");
    try {
      const conta = await criarConta(client, rls, tenantId, "retrato");
      const primeiro = await semearLancamento(client, rls, tempo, tenantId, conta, {
        amount: 50, occurredAt: new Date("2026-05-01T12:00:00.000Z"),
      });
      await semearLancamento(client, rls, tempo, tenantId, conta, {
        amount: 30, occurredAt: new Date("2026-05-02T12:00:00.000Z"),
      });
      const service = await fin.createDefaultFinancialEntryService();
      const actor = atorDe(tenantId);
      const first = await service.statement(actor, conta, { limit: 1 });
      assert.ok(first.snapshot);
      await rls.withTenantRls(client, tenantId, (tx) =>
        tx.financialEntry.update({ where: { id: primeiro }, data: { description: "Descrição atualizada" } }),
      );
      await assert.rejects(
        service.statement(actor, conta, { limit: 1, offset: 1, snapshot: first.snapshot }),
        (error: unknown) => error instanceof fin.FinancialEntryError && error.reason === "statement_snapshot_changed",
      );
      const fresh = await service.statement(actor, conta, { limit: 1 });
      assert.deepEqual(fresh.totals, first.totals);
      assert.equal(fresh.items[0]?.entry.description, "Descrição atualizada");
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  test("07d-db: trava de impressão considera o total do recorte acima da página SQL", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId } = await criarOrganizacao(client, "print-limit");
    try {
      const accountId = await criarConta(client, rls, tenantId, "print-limit", 5);
      const occurredAt = new Date("2026-05-01T12:00:00.000Z");
      const data = {
        tenant_id: tenantId,
        account_id: accountId,
        direction: "in",
        amount: 1,
        currency: "BRL",
        payment_method: "pix",
        occurred_at: occurredAt,
        competencia: tempo.deriveCompetencia(occurredAt),
      };
      await rls.withTenantRls(client, tenantId, (tx) => tx.financialEntry.createMany({
        data: Array.from({ length: 2_000 }, () => data),
      }));

      const actor = atorDe(tenantId);
      const service = await fin.createDefaultFinancialEntryService();
      const printed = await service.statement(actor, accountId, { print: "true" });
      assert.equal(printed.items.length, 2_000);
      assert.equal(printed.closingBalanceCents, 200_500);

      await semearLancamento(client, rls, tempo, tenantId, accountId, { amount: 1, occurredAt });
      await assert.rejects(
        service.statement(actor, accountId, { print: "true" }),
        (error: unknown) => error instanceof fin.FinancialEntryError && error.statusCode === 422 && error.reason === "statement_print_limit",
      );
      const page = await service.statement(actor, accountId, { limit: 1 });
      assert.equal(page.items.length, 1);
      assert.equal(page.total, 2_001);
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  test("T7c-db: ordering=desc coerente — closing segue a última linha VISÍVEL", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId } = await criarOrganizacao(client, "t7c");
    try {
      const conta = await criarConta(client, rls, tenantId, "t7c");
      await semearCinco(client, rls, tempo, tenantId, conta);

      const resultado = await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, { ordering: "desc", limit: 2, offset: 0 });
      assert.equal(resultado.total, 5);
      // Array desc = [linha5 (saldo 130), linha4 (saldo 140)]; cada linha mantém seu acumulado cronológico.
      assert.deepEqual(
        resultado.items.map((item: any) => item.saldoCorrenteCents),
        [13000, 14000],
        "desc inverte SÓ a exibição; o saldo de cada linha continua o acumulado cronológico",
      );
      assert.equal(resultado.closingBalanceCents, 14000, "closing == items[last] == 140 na ordem pedida (M25)");
      assert.equal(resultado.accountBalanceCents, 13000);
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  test("T7d-db: página vazia devolve total == N por COUNT separado (E-1)", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId } = await criarOrganizacao(client, "t7d");
    try {
      const conta = await criarConta(client, rls, tenantId, "t7d");
      await semearCinco(client, rls, tempo, tenantId, conta);

      const resultado = await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, { limit: 2, offset: 10 });
      assert.equal(resultado.items.length, 0, "offset além do conjunto → página vazia");
      assert.equal(resultado.total, 5, "total devolvido mesmo sem linhas (never COUNT(*) OVER())");
      assert.equal(resultado.closingBalanceCents, 0, "página vazia: saldo no limite inferior == opening (sem `from`)");
      assert.equal(resultado.accountBalanceCents, 13000, "saldo completo segue independente da página");
      assert.equal(resultado.totals.count, 5, "totais do recorte não são zoados pela paginação");
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  test("T7e-db: saldo de abertura entra no saldo por linha e no fechamento (G-1)", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId } = await criarOrganizacao(client, "t7e");
    try {
      // Abertura R$ 1.000,05 (100005 centavos) + cinco lançamentos +100,−30,+50,+20,−10 → líquido 13000.
      const conta = await criarConta(client, rls, tenantId, "t7e", 1000.05);
      await semearCinco(client, rls, tempo, tenantId, conta);

      // Página asc sem recorte que alcança o fim: closing == account_balance == opening + Σin − Σout.
      const resultado = await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, {});
      assert.equal(resultado.openingBalanceCents, 100005, "abertura em centavos");
      assert.deepEqual(
        resultado.items.map((item: any) => item.saldoCorrenteCents),
        [110005, 107005, 112005, 114005, 113005],
        "saldo por linha = abertura + acumulado cronológico (G-1)",
      );
      assert.equal(resultado.closingBalanceCents, 113005, "closing = abertura + entradas − saídas");
      assert.equal(resultado.accountBalanceCents, 113005, "account_balance == saldo completo da conta");
      assert.equal(resultado.closingBalanceCents, resultado.accountBalanceCents, "última página asc alcança o fim (T1)");

      // Paginação intermediária: a abertura entra em TODA linha devolvida, inclusive a primeira da página.
      const pagina = await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, { limit: 2, offset: 2 });
      assert.deepEqual(
        pagina.items.map((item: any) => item.saldoCorrenteCents),
        [112005, 114005],
        "offset não zera a abertura nem o acumulado (T7b)",
      );
      assert.equal(pagina.closingBalanceCents, 114005, "closing da página == último saldo exibido");
      assert.equal(pagina.accountBalanceCents, 113005, "saldo completo separado (≠ closing da página)");
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  test("T8-db: leitura de extrato não escreve (estado idêntico antes/depois)", async () => {
    const [conexao, rls, tempo, fin] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId } = await criarOrganizacao(client, "t8");
    try {
      const conta = await criarConta(client, rls, tenantId, "t8", 42.5);
      await semearCinco(client, rls, tempo, tenantId, conta);

      const snapshot = async () => {
        const contas = await client.$queryRawUnsafe(
          "select id, opening_balance::text as opening_balance, updated_at::text as updated_at, is_active from financial_accounts where tenant_id=$1::uuid order by id",
          tenantId,
        );
        const lancamentos = await client.$queryRawUnsafe(
          "select id, amount::text as amount, direction, deleted_at::text as deleted_at, updated_at::text as updated_at from financial_entries where tenant_id=$1::uuid order by id",
          tenantId,
        );
        return { contas, lancamentos };
      };

      const antes = await snapshot();
      await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, {});
      await (await fin.createDefaultFinancialEntryService()).statement(atorDe(tenantId), conta, { ordering: "desc", limit: 1, offset: 4 });
      const depois = await snapshot();

      assert.deepEqual(depois, antes, "statement é read-only: nenhuma linha criada/alterada");
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });
}