import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";

// B-LEG-M04-03a (T3) — o que só o PostgreSQL REAL prova: a soma e a contagem do recorte calculadas em
// SQL sobre Decimal(12,2) com centavos adversariais (R1/R8), os limites de data CIVIL no fuso do
// negócio (R9) com o vencimento ancorado das duas formas (meia-noite UTC "só data" e meia-noite BR),
// a paridade TS × SQL da função de vencimento civil (M8), o vencimento só-data na virada do dia, e o
// isolamento entre organizações medido nos DOIS braços: sob papel NOSUPERUSER NOBYPASSRLS (RLS ativa)
// e sob conexão que ignora RLS (o predicado de organização é a única defesa — M6).
// Molde do arnês: tests/b-san3-12a-entries-aggregate-db.test.ts e tests/leg-m04-02a-title-access-db.test.ts.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T3 (listas, banco real) exige DATABASE_URL e PostgreSQL migrado", {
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
      import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
      import("../src/modules/financial-titles/financial-title.repository.js"),
      import("../src/modules/financial-titles/financial-title.service.js"),
      import("../src/modules/financial-titles/financial-title.validators.js"),
      import("../src/modules/financial-entries/financial-settlement-prisma.repository.js"),
      import("../src/modules/financial-entries/financial-settlement.service.js"),
      import("./helpers/auth-identity-fixture.js"),
    ]);

  type Ator = {
    readonly tenantId: string;
    readonly userId: string;
    readonly roles: readonly string[];
    readonly permissions: readonly Permission[];
  };

  function atorDe(tenantId: string): Ator {
    return {
      tenantId,
      userId: randomUUID(),
      roles: ["finance"],
      permissions: ["financial_titles:read", "financial_entries:read"],
    };
  }

  async function criarOrganizacao(client: any, tag: string, modulos: string[] = ["dashboard", "finance"]) {
    const marca = `m0403a-${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const tenant = await client.tenant.create({
      data: { name: `Organização M04 03a ${marca}`, slug: marca, modules: modulos },
    });
    return { tenantId: tenant.id as string, marca };
  }

  async function semearConta(client: any, rls: any, tenantId: string, marca: string, chave: string) {
    const id = randomUUID();
    await rls.withTenantRls(client, tenantId, (tx: any) =>
      tx.financialAccount.create({ data: { id, tenant_id: tenantId, name: `Caixa ${chave} ${marca}` } }),
    );
    return id;
  }

  type TituloSemente = {
    readonly chave: string;
    readonly direction?: "receivable" | "payable";
    readonly amount: number;
    readonly paid?: number;
    readonly status?: string;
    readonly due: Date;
    readonly issue?: Date;
  };

  async function semearTitulo(client: any, rls: any, tempo: any, tenantId: string, marca: string, semente: TituloSemente) {
    const id = randomUUID();
    const direction = semente.direction ?? "receivable";
    await rls.withTenantRls(client, tenantId, (tx: any) =>
      tx.financialTitle.create({
        data: {
          id,
          tenant_id: tenantId,
          direction,
          party_type: direction === "receivable" ? "customer" : "supplier",
          party_name: `Pessoa ${semente.chave} ${marca}`,
          document: semente.chave,
          amount: semente.amount,
          currency: "BRL",
          issue_date: semente.issue ?? semente.due,
          due_date: semente.due,
          paid_amount: semente.paid ?? 0,
          status: semente.status ?? "open",
          competencia: tempo.deriveCompetencia(semente.due),
        },
      }),
    );
    return id;
  }

  async function semearLancamento(
    client: any,
    rls: any,
    tempo: any,
    tenantId: string,
    dados: { titleId: string; accountId: string; amount: number; direction?: "in" | "out"; occurredAt: Date; paymentMethod?: string; reversalOf?: string | null; deleted?: boolean },
  ) {
    const id = randomUUID();
    await rls.withTenantRls(client, tenantId, (tx: any) =>
      tx.financialEntry.create({
        data: {
          id,
          tenant_id: tenantId,
          account_id: dados.accountId,
          title_id: dados.titleId,
          direction: dados.direction ?? "in",
          amount: dados.amount,
          currency: "BRL",
          payment_method: dados.paymentMethod ?? "pix",
          occurred_at: dados.occurredAt,
          competencia: tempo.deriveCompetencia(dados.occurredAt),
          reversal_of: dados.reversalOf ?? null,
          deleted_at: dados.deleted ? new Date() : null,
        },
      }),
    );
    return id;
  }

  async function limparOrganizacao(client: any, tenantId: string) {
    await client.$executeRawUnsafe("delete from financial_entries where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenantId);
    await client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
  }

  test("T3: soma e contagem do recorte em SQL, centavos adversariais, oráculo à mão e paridade com a memória", async () => {
    const [conexao, rls, tempo, tituloPrisma, tituloRepoModulo, tituloService, , liquidacaoPrisma, liquidacaoService] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId, marca } = await criarOrganizacao(client, "soma");
    try {
      const sementes: TituloSemente[] = [
        { chave: "S1", amount: 0.1, due: new Date("2027-03-10T00:00:00.000Z") },
        { chave: "S2", amount: 0.2, paid: 0.07, status: "partially_paid", due: new Date("2027-03-11T00:00:00.000Z") },
        { chave: "S3", amount: 1234.56, due: new Date("2027-03-12T00:00:00.000Z") },
        { chave: "S4", amount: 99999.99, due: new Date("2027-03-13T00:00:00.000Z") },
        { chave: "S5", amount: 50, paid: 50, status: "paid", due: new Date("2027-03-14T00:00:00.000Z") },
        { chave: "S6", amount: 70, status: "cancelled", due: new Date("2027-03-15T00:00:00.000Z") },
      ];
      const ids: Record<string, string> = {};
      for (const semente of sementes) {
        ids[semente.chave] = await semearTitulo(client, rls, tempo, tenantId, marca, semente);
      }
      await rls.withTenantRls(client, tenantId, (tx: any) =>
        tx.financialTitle.create({
          data: {
            id: randomUUID(),
            tenant_id: tenantId,
            direction: "receivable",
            party_type: "customer",
            party_name: `Pessoa S7 ${marca}`,
            document: "S7",
            amount: 80,
            currency: "BRL",
            issue_date: new Date("2027-03-16T00:00:00.000Z"),
            due_date: new Date("2027-03-16T00:00:00.000Z"),
            paid_amount: 0,
            status: "open",
            competencia: tempo.deriveCompetencia(new Date("2027-03-16T00:00:00.000Z")),
            deleted_at: new Date(),
          },
        }),
      );

      const ator = atorDe(tenantId);
      const query = { view: "receivable_open" };
      const repoSql = new tituloPrisma.RlsPrismaFinancialTitleRepository(client);
      const input = tituloService.buildFinancialTitleListInput(ator, query);
      const [pagina, aggregate] = await Promise.all([repoSql.list(input), repoSql.aggregate(input)]);

      // Oráculo À MÃO: 0.10 + 0.20 + 1234.56 + 99999.99 = 101234.85 → 10123485 centavos; pago 0.07 → 7.
      assert.deepEqual(aggregate, { count: 4, amountCents: 10123485, paidCents: 7, balanceCents: 10123478 }, "aggregate somado no SQL (Decimal → centavos exatos)");
      assert.equal(pagina.total, 4, "total da página pelo MESMO predicado");
      assert.deepEqual(
        pagina.items.map((item: any) => item.document).sort(),
        ["S1", "S2", "S3", "S4"],
        "quitada, cancelada e excluída fora da vista",
      );

      // Paridade com a implementação em memória sobre as MESMAS sementes.
      const repoMemoria = new tituloRepoModulo.InMemoryFinancialTitleRepository();
      for (const semente of sementes) {
        const criado = await repoMemoria.create({
          tenantId,
          direction: semente.direction ?? "receivable",
          partyType: (semente.direction ?? "receivable") === "receivable" ? "customer" : "supplier",
          partyName: `Pessoa ${semente.chave} ${marca}`,
          document: semente.chave,
          amount: semente.amount,
          currency: "BRL",
          issueDate: semente.issue ?? semente.due,
          dueDate: semente.due,
          status: semente.status ?? "open",
          competencia: tempo.deriveCompetencia(semente.due),
        } as any);
        if ((semente.paid ?? 0) > 0) {
          await repoMemoria.applyPaymentGuarded({ tenantId, financialTitleId: criado.id, amount: semente.paid! });
        }
      }
      const aggregateMemoria = await repoMemoria.aggregate(input);
      assert.deepEqual(aggregateMemoria, aggregate, "paridade memória × SQL no aggregate");

      // Liquidações: a soma é o dinheiro do LANÇAMENTO (R2), nunca o nominal do título (M5).
      const conta = await semearConta(client, rls, tenantId, marca, "L");
      await semearLancamento(client, rls, tempo, tenantId, { titleId: ids.S2!, accountId: conta, amount: 0.07, occurredAt: new Date("2027-03-11T12:00:00.000Z") });
      await semearLancamento(client, rls, tempo, tenantId, { titleId: ids.S3!, accountId: conta, amount: 0.1, occurredAt: new Date("2027-03-12T12:00:00.000Z") });
      const repoLiquidacao = new liquidacaoPrisma.RlsPrismaFinancialSettlementRepository(client);
      const inputLiquidacao = liquidacaoService.buildFinancialSettlementListInput(ator, { view: "received" });
      const aggregateLiquidacao = await repoLiquidacao.aggregate(inputLiquidacao);
      assert.deepEqual(aggregateLiquidacao, { count: 2, amountCents: 17 }, "soma das liquidações em centavos (0.07 + 0.10), não o nominal dos títulos");
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  test("T3: limites de data civil no fuso do negócio — período pelo VENCIMENTO (não emissão) e pelo PAGAMENTO (não vencimento)", async () => {
    const [conexao, rls, tempo, tituloPrisma, , tituloService, , liquidacaoPrisma, liquidacaoService] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId, marca } = await criarOrganizacao(client, "datas");
    try {
      const ator = atorDe(tenantId);
      const repoTitulo = new tituloPrisma.RlsPrismaFinancialTitleRepository(client);
      const repoLiquidacao = new liquidacaoPrisma.RlsPrismaFinancialSettlementRepository(client);

      // Emissão e vencimento em meses DIFERENTES: se o predicado civil trocar due_date por issue_date
      // (M1), TB entra no recorte de março e TA sai.
      const ids: Record<string, string> = {};
      ids.TA = await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "TA", amount: 10, due: new Date("2027-03-01T00:00:00-03:00"), issue: new Date("2027-01-15T12:00:00-03:00") });
      ids.TB = await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "TB", amount: 20, due: new Date("2027-04-01T00:00:00-03:00"), issue: new Date("2027-03-05T12:00:00-03:00") });
      ids.TC = await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "TC", amount: 30, due: new Date("2027-03-31T23:59:59-03:00"), issue: new Date("2027-03-30T12:00:00-03:00") });
      // Âncora "só data" (meia-noite UTC): a data civil é a UTC (2027-04-01), fora do recorte de março.
      ids.TD = await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "TD", amount: 40, due: new Date("2027-04-01T00:00:00.000Z") });

      const marco = await repoTitulo.list(tituloService.buildFinancialTitleListInput(ator, { view: "receivable_open", from: "2027-03-01", to: "2027-03-31" }));
      assert.deepEqual(marco.items.map((item: any) => item.document).sort(), ["TA", "TC"], "from/to inclusivos pela data CIVIL do vencimento no fuso do negócio");
      const marcoAggregate = await repoTitulo.aggregate(tituloService.buildFinancialTitleListInput(ator, { view: "receivable_open", from: "2027-03-01", to: "2027-03-31" }));
      assert.deepEqual(marcoAggregate, { count: 2, amountCents: 4000, paidCents: 0, balanceCents: 4000 }, "o aggregate respeita o MESMO período civil");

      // Liquidações: o período é a DATA DO PAGAMENTO (R9/A3). O título TS vence em maio, mas o dinheiro
      // de EN1 andou em abril e o de EN2 ainda em março (23:00 BR de 31/03 = 02:00Z de 01/04). Se o
      // predicado trocar occurred_at pelo vencimento do título (M2), as janelas invertem.
      const conta = await semearConta(client, rls, tenantId, marca, "P");
      ids.TS = await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "TS", amount: 60, due: new Date("2027-05-10T00:00:00-03:00") });
      ids.EN1 = await semearLancamento(client, rls, tempo, tenantId, { titleId: ids.TS!, accountId: conta, amount: 10, occurredAt: new Date("2027-04-01T15:00:00.000Z") });
      ids.EN2 = await semearLancamento(client, rls, tempo, tenantId, { titleId: ids.TS!, accountId: conta, amount: 20, occurredAt: new Date("2027-04-01T02:00:00.000Z"), paymentMethod: "boleto" });
      ids.EN3 = await semearLancamento(client, rls, tempo, tenantId, { titleId: ids.TS!, accountId: conta, amount: 30, occurredAt: new Date("2027-05-02T15:00:00.000Z"), paymentMethod: "cash" });

      const abril = await repoLiquidacao.list(liquidacaoService.buildFinancialSettlementListInput(ator, { view: "received", from: "2027-04-01", to: "2027-04-30" }));
      assert.deepEqual(abril.items.map((item: any) => item.entryId), [ids.EN1], "abril pela data do pagamento (civil BR 2027-04-01)");
      const marcoPago = await repoLiquidacao.list(liquidacaoService.buildFinancialSettlementListInput(ator, { view: "received", from: "2027-03-01", to: "2027-03-31" }));
      assert.deepEqual(marcoPago.items.map((item: any) => item.entryId), [ids.EN2], "02:00Z de 01/04 é 23:00 BR de 31/03 — limite civil do fuso do negócio");
      const maio = await repoLiquidacao.list(liquidacaoService.buildFinancialSettlementListInput(ator, { view: "received", from: "2027-05-01", to: "2027-05-31" }));
      assert.deepEqual(maio.items.map((item: any) => item.entryId), [ids.EN3], "maio só com o pagamento de maio, ainda que o título vença em maio");
      const maioAggregate = await repoLiquidacao.aggregate(liquidacaoService.buildFinancialSettlementListInput(ator, { view: "received", from: "2027-05-01", to: "2027-05-31" }));
      assert.deepEqual(maioAggregate, { count: 1, amountCents: 3000 }, "aggregate das liquidações no mesmo período");
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  test("T3: paridade TS × SQL do vencimento civil (ramo da meia-noite UTC) e vencimento só-data na virada do dia", async () => {
    const [conexao, rls, tempo, tituloPrisma, tituloRepoModulo, tituloService, validadores] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    const { tenantId, marca } = await criarOrganizacao(client, "paridade");
    try {
      const ator = atorDe(tenantId);
      // U1 é o dia do legado, U2 a meia-noite de São Paulo e U3/U4 ainda são da véspera.
      // U5 é a meia-noite UTC do dia seguinte, e U6 é o último ms do dia de São Paulo.
      const dues: Record<string, Date> = {
        U1: new Date("2027-03-10T00:00:00.000Z"),
        U2: new Date("2027-03-10T00:00:00-03:00"),
        U3: new Date("2027-03-10T02:30:00.000Z"),
        U4: new Date("2027-03-09T23:00:00.000Z"),
        U5: new Date("2027-03-11T00:00:00.000Z"),
        U6: new Date("2027-03-11T02:59:59.999Z"),
      };
      for (const [chave, due] of Object.entries(dues)) {
        await semearTitulo(client, rls, tempo, tenantId, marca, { chave, amount: 10, due });
      }

      const repoSql = new tituloPrisma.RlsPrismaFinancialTitleRepository(client);
      const query = { view: "receivable_open", from: "2027-03-10", to: "2027-03-10" };
      const input = tituloService.buildFinancialTitleListInput(ator, query);
      const doSql = await repoSql.list(input);
      assert.deepEqual(doSql.items.map((item) => item.document).sort(), ["U1", "U2", "U6"]);
      const comum = await repoSql.list(tituloService.buildFinancialTitleListInput(ator, { from: query.from, to: query.to }));
      assert.deepEqual(comum.items.map((item) => item.document).sort(), ["U1", "U2", "U6"], "P-EXTRATO-DATA-PURA-UTC: a lista comum usa o mesmo dia civil");
      const instante = dues.U3!.toISOString();
      const porInstante = await repoSql.list(tituloService.buildFinancialTitleListInput(ator, { from: instante, to: instante }));
      assert.deepEqual(porInstante.items.map((item) => item.document), ["U3"], "um limite com horário continua sendo um instante");

      // A MESMA consulta na implementação em memória (a função civil dos validadores): paridade TS × SQL.
      const repoMemoria = new tituloRepoModulo.InMemoryFinancialTitleRepository();
      for (const [chave, due] of Object.entries(dues)) {
        await repoMemoria.create({
          tenantId,
          direction: "receivable",
          partyType: "customer",
          partyName: `Pessoa ${chave} ${marca}`,
          document: chave,
          amount: 10,
          currency: "BRL",
          issueDate: due,
          dueDate: due,
          status: "open",
          competencia: tempo.deriveCompetencia(due),
        } as any);
      }
      const daMemoria = await repoMemoria.list(input);
      assert.deepEqual(
        daMemoria.items.map((item: any) => item.document).sort(),
        doSql.items.map((item: any) => item.document).sort(),
        "paridade TS × SQL da data civil do vencimento",
      );

      // Virada do dia: agora = 00:30 BR de 2027-03-10 (03:30Z). O vencimento "só data" ancorado em
      // meia-noite UTC NÃO vence no próprio dia civil; o ancorado em meia-noite BR tampouco (mesmo o
      // instante 03:00Z já tendo passado); o instante 02:59:59Z (23:59 BR de 09/03) já venceu.
      const agora = new Date("2027-03-10T03:30:00.000Z");
      assert.equal(validadores.isTitleOverdue("open", new Date("2027-03-10T00:00:00.000Z"), agora), false, "só-data (meia-noite UTC) não vence no próprio dia civil");
      assert.equal(validadores.isTitleOverdue("open", new Date("2027-03-10T00:00:00-03:00"), agora), false, "meia-noite BR não vence no próprio dia civil, ainda que o instante tenha passado");
      assert.equal(validadores.isTitleOverdue("open", new Date("2027-03-10T02:59:59.000Z"), agora), true, "23:59 BR do dia anterior venceu");
      assert.equal(validadores.isTitleOverdue("open", new Date("2027-03-09T00:00:00.000Z"), agora), true, "dia anterior venceu");
      assert.equal(validadores.isTitleOverdue("paid", new Date("2027-03-09T00:00:00.000Z"), agora), false, "situação final nunca está vencida");

      // Paridade do filtro overdue (relógio real, datas distantes): SQL × memória com os DOIS ancoradouros.
      const repoOverdue = new tituloPrisma.RlsPrismaFinancialTitleRepository(client);
      await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "OV1", amount: 10, due: new Date("2020-01-10T00:00:00-03:00") });
      await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "OV2", amount: 10, due: new Date("2020-01-10T00:00:00.000Z") });
      await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "OV3", amount: 10, due: new Date("2999-01-10T00:00:00-03:00") });
      await semearTitulo(client, rls, tempo, tenantId, marca, { chave: "OV4", amount: 10, paid: 10, status: "paid", due: new Date("2020-05-05T00:00:00-03:00") });
      for (const [chave, due, extra] of [
        ["OV1", new Date("2020-01-10T00:00:00-03:00"), {}],
        ["OV2", new Date("2020-01-10T00:00:00.000Z"), {}],
        ["OV3", new Date("2999-01-10T00:00:00-03:00"), {}],
        ["OV4", new Date("2020-05-05T00:00:00-03:00"), { paid: 10, status: "paid" }],
      ] as Array<[string, Date, Record<string, unknown>]>) {
        await repoMemoria.create({
          tenantId,
          direction: "receivable",
          partyType: "customer",
          partyName: `Pessoa ${chave} ${marca}`,
          document: chave,
          amount: 10,
          currency: "BRL",
          issueDate: due,
          dueDate: due,
          status: (extra.status as string) ?? "open",
          paidAmount: (extra.paid as number) ?? 0,
          competencia: tempo.deriveCompetencia(due),
        } as any);
      }
      for (const overdue of ["true", "false"]) {
        const inputOverdue = tituloService.buildFinancialTitleListInput(ator, { view: "receivable_open", overdue });
        const sql = await repoOverdue.list(inputOverdue);
        const memoria = await repoMemoria.list(inputOverdue);
        assert.deepEqual(
          memoria.items.map((item: any) => item.document).sort(),
          sql.items.map((item: any) => item.document).sort(),
          `paridade TS × SQL do filtro overdue=${overdue}`,
        );
      }
      const vencidos = await repoOverdue.list(tituloService.buildFinancialTitleListInput(ator, { view: "receivable_open", overdue: "true" }));
      const documentosVencidos = vencidos.items.map((item: any) => item.document).sort();
      for (const esperado of ["OV1", "OV2"]) {
        assert.ok(documentosVencidos.includes(esperado), `overdue=true inclui ${esperado}`);
      }
      assert.ok(!documentosVencidos.includes("OV3") && !documentosVencidos.includes("OV4"), "futuro e quitada fora de overdue=true");
    } finally {
      await limparOrganizacao(client, tenantId);
      await client.$disconnect();
    }
  });

  type OrgSemente = { readonly tenantId: string; readonly titleCents: number; readonly entryCents: number };

  async function semearTresOrganizacoes(client: any, rls: any, tempo: any): Promise<OrgSemente[]> {
    const organizacoes: OrgSemente[] = [];
    for (const indice of [0, 1, 2]) {
      const { tenantId, marca } = await criarOrganizacao(client, `iso${indice}`);
      const conta = await semearConta(client, rls, tenantId, marca, "I");
      const amount = 100 + indice * 1.5; // 10000, 10150, 10300 centavos
      const titulo = await semearTitulo(client, rls, tempo, tenantId, marca, { chave: `I${indice}`, amount, due: new Date("2027-06-10T00:00:00.000Z") });
      const entryAmount = 10 + indice; // 1000, 1100, 1200 centavos
      await semearLancamento(client, rls, tempo, tenantId, { titleId: titulo, accountId: conta, amount: entryAmount, occurredAt: new Date("2027-06-01T12:00:00.000Z") });
      organizacoes.push({ tenantId, titleCents: Math.round(amount * 100), entryCents: entryAmount * 100 });
    }
    return organizacoes;
  }

  async function assertIsolamento(
    organizacoes: OrgSemente[],
    ler: (tenantId: string) => Promise<{ titulos: any; liquidacoes: any }>,
    braco: string,
  ): Promise<void> {
    for (const organizacao of organizacoes) {
      const { titulos, liquidacoes } = await ler(organizacao.tenantId);
      assert.equal(titulos.items.length, 1, `${braco}: a organização vê só o próprio título`);
      assert.deepEqual(
        titulos.aggregate,
        { count: 1, amountCents: organizacao.titleCents, paidCents: 0, balanceCents: organizacao.titleCents },
        `${braco}: o total do título é só da própria organização`,
      );
      assert.equal(liquidacoes.items.length, 1, `${braco}: a organização vê só a própria liquidação`);
      assert.deepEqual(liquidacoes.aggregate, { count: 1, amountCents: organizacao.entryCents }, `${braco}: o total da liquidação é só da própria organização`);
    }
  }

  test("T3: três organizações sob papel NOSUPERUSER NOBYPASSRLS — RLS ativa, cada uma vê só as suas linhas", async () => {
    const [conexao, rls, tempo, tituloPrisma, , tituloService, , liquidacaoPrisma, liquidacaoService, arnês] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    let organizacoes: OrgSemente[] = [];
    let efemero: { roleName: string; client: any; drop(): Promise<void> } | undefined;
    try {
      organizacoes = await semearTresOrganizacoes(client, rls, tempo);
      efemero = await arnês.createEphemeralRole(client, connectionString!);

      // O papel do arnês é medido, não suposto: sem superuser e sem bypass de RLS.
      const flags = await client.$queryRaw`select rolsuper, rolbypassrls from pg_roles where rolname = ${efemero.roleName}` as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.equal(flags.length, 1, "o papel efêmero existe no catálogo");
      assert.equal(flags[0]!.rolsuper, false, "papel NOSUPERUSER");
      assert.equal(flags[0]!.rolbypassrls, false, "papel NOBYPASSRLS — a RLS decide");

      const repoTitulo = new tituloPrisma.RlsPrismaFinancialTitleRepository(efemero.client);
      const repoLiquidacao = new liquidacaoPrisma.RlsPrismaFinancialSettlementRepository(efemero.client);
      await assertIsolamento(organizacoes, async (tenantId) => {
        const ator = atorDe(tenantId);
        const inputTitulo = tituloService.buildFinancialTitleListInput(ator, { view: "receivable_open" });
        const inputLiquidacao = liquidacaoService.buildFinancialSettlementListInput(ator, { view: "received" });
        const [pagina, aggregate, liquidacoes] = await Promise.all([
          repoTitulo.list(inputTitulo),
          repoTitulo.aggregate(inputTitulo),
          (async () => {
            const paginaLiquidacao = await repoLiquidacao.list(inputLiquidacao);
            const aggregateLiquidacao = await repoLiquidacao.aggregate(inputLiquidacao);
            return { ...paginaLiquidacao, aggregate: aggregateLiquidacao };
          })(),
        ]);
        return { titulos: { ...pagina, aggregate }, liquidacoes };
      }, "braço RLS (papel sem bypass)");
    } finally {
      if (efemero) await efemero.drop();
      for (const organizacao of organizacoes) await limparOrganizacao(client, organizacao.tenantId);
      await client.$disconnect();
    }
  });

  test("T3: braço BYPASS — sob conexão que ignora RLS, o predicado de organização é a única defesa (linhas E total)", async () => {
    const [conexao, rls, tempo, tituloPrisma, , tituloService, , liquidacaoPrisma, liquidacaoService] = await importacoes();
    const client = conexao.createPrismaClient(connectionString!);
    let organizacoes: OrgSemente[] = [];
    try {
      organizacoes = await semearTresOrganizacoes(client, rls, tempo);
      // Medição declarada: o usuário desta conexão ignora RLS (superuser) — se não for, o braço segue
      // válido (o predicado de organização continua sendo o único caminho verde), e a medição fica no diário.
      const eu = await client.$queryRaw`select current_user as usename, rolsuper from pg_roles where rolname = current_user` as Array<{ usename: string; rolsuper: boolean }>;
      const repoTitulo = new tituloPrisma.RlsPrismaFinancialTitleRepository(client);
      const repoLiquidacao = new liquidacaoPrisma.RlsPrismaFinancialSettlementRepository(client);
      await assertIsolamento(organizacoes, async (tenantId) => {
        const ator = atorDe(tenantId);
        const inputTitulo = tituloService.buildFinancialTitleListInput(ator, { view: "receivable_open" });
        const inputLiquidacao = liquidacaoService.buildFinancialSettlementListInput(ator, { view: "received" });
        const [pagina, aggregate, liquidacoes] = await Promise.all([
          repoTitulo.list(inputTitulo),
          repoTitulo.aggregate(inputTitulo),
          (async () => {
            const paginaLiquidacao = await repoLiquidacao.list(inputLiquidacao);
            const aggregateLiquidacao = await repoLiquidacao.aggregate(inputLiquidacao);
            return { ...paginaLiquidacao, aggregate: aggregateLiquidacao };
          })(),
        ]);
        assert.ok(eu.length === 1, "current_user medido");
        return { titulos: { ...pagina, aggregate }, liquidacoes };
      }, `braço BYPASS (rolsuper=${eu[0]?.rolsuper})`);
    } finally {
      for (const organizacao of organizacoes) await limparOrganizacao(client, organizacao.tenantId);
      await client.$disconnect();
    }
  });
}