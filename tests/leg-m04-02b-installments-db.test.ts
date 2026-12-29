import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

// B-LEG-M04-02b (§6.2, suíte -db) — o lançamento em parcelas no PostgreSQL real: as N parcelas e o
// lançamento gravados com os valores exatos (T-B1), a chave contra duplicidade em replay e conflito
// e o escopo por organização (T-B7), a ATOMICIDADE por falha injetada na parcela 3 — 0 títulos, 0
// lançamento, 0 pessoa nova (T-B9), a origem e a forma validadas CONTRA O BANCO (T-B12), o CHECK e o
// UNIQUE cobrados por inserção direta (T-B13) e o next-document por organização e direção (T-B14).
// A barreira de concorrência (T-B8/T-B8b/T-B10) está na suíte -concurrency-db; o drill da migração
// (T-B15) está na suíte -migration-drill-db.

const PERMISSIONS = [
  "financial_titles:read",
  "financial_titles:create",
  "financial_titles:update",
  "financial_titles:delete",
  "customers:read",
  "customers:create",
  "suppliers:read",
  "suppliers:create",
] as const;

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("Lançamento em parcelas no PostgreSQL exige DATABASE_URL e base migrada", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("T-B1 (db): 1.000,00 em 3 grava 3 parcelas e UM lançamento, com 333,33/333,33/333,34 no banco", async () => {
    await withHarness("b1", async (h, s) => {
      const result = await h.titleService.createInstallments(s.actor, {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente parcelado",
        document: "1001",
        issue_date: "2027-01-10",
        total_amount: "1000.00",
        installments: { count: 3, first_due_date: "2027-01-31" },
        client_action_id: randomUUID(),
      });
      assert.equal(result.replayed, false);
      assert.equal(result.titles.length, 3);

      const rows = await h.titlesOf(s.tenantId);
      assert.equal(rows.length, 3);
      assert.deepEqual(
        rows.map((row) => row.amount),
        ["333.33", "333.33", "333.34"],
        "a última parcela fecha a conta ao centavo, gravada como numeric(12,2)",
      );
      assert.deepEqual(
        rows.map((row) => row.installment_number),
        [1, 2, 3],
      );
      assert.deepEqual(
        rows.map((row) => row.installment_total),
        [3, 3, 3],
      );
      assert.deepEqual([...new Set(rows.map((row) => row.launch_id))], [result.launch.id], "as três apontam para o mesmo lançamento");
      assert.deepEqual([...new Set(rows.map((row) => row.document))], ["1001"], "mesmo documento nas três");
      assert.deepEqual(
        rows.map((row) => row.due_day),
        ["2027-01-31", "2027-02-28", "2027-03-31"],
        "vencimentos mensais a partir do dia da primeira parcela",
      );
      assert.deepEqual(
        rows.map((row) => row.client_action_id),
        [null, null, null],
        "a chave mora no lançamento, não no título",
      );
      assert.equal(
        rows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0),
        100000,
        "Σ parcelas == total em centavos",
      );

      const launches = await h.launchesOf(s.tenantId);
      assert.equal(launches.length, 1);
      assert.equal(launches[0]!.installments_count, 3);
      assert.equal(launches[0]!.total_amount, "1000.00");
      assert.equal(launches[0]!.direction, "receivable");
      assert.equal(launches[0]!.created_by, s.userId);
      assert.match(launches[0]!.request_fingerprint, /^[0-9a-f]{64}$/, "impressão digital em sha-256 hex");
    });
  });

  test("T-B7 (db): mesma chave e mesmo pedido -> replay com os mesmos ids; pedido diferente -> 409 e nada novo", async () => {
    await withHarness("b7", async (h, s) => {
      const clientActionId = randomUUID();
      const body = {
        account_id: s.accountId,
        direction: "payable",
        party_type: "supplier",
        party_name: "Fornecedor replay",
        document: "777",
        issue_date: "2027-01-10",
        total_amount: "900.00",
        installments: { count: 3, first_due_date: "2027-02-10" },
        client_action_id: clientActionId,
      };

      const first = await h.titleService.createInstallments(s.actor, body);
      assert.equal(first.replayed, false);

      const replay = await h.titleService.createInstallments(s.actor, body);
      assert.equal(replay.replayed, true, "repetição do mesmo pedido -> replay");
      assert.equal(replay.launch.id, first.launch.id, "o MESMO lançamento");
      assert.deepEqual(
        replay.titles.map((title) => title.id),
        first.titles.map((title) => title.id),
        "os MESMOS títulos, na mesma ordem",
      );
      assert.equal((await h.titlesOf(s.tenantId)).length, 3, "3 títulos no banco, não 6");
      assert.equal((await h.launchesOf(s.tenantId)).length, 1, "1 lançamento no banco");

      // E1-2 — padrão omitido × explícito: o mesmo pedido normalizado devolve o mesmo lançamento.
      const explicit = await h.titleService.createInstallments(s.actor, {
        ...body,
        installments: { count: 3, first_due_date: "2027-02-10", interval_months: 1 },
      });
      assert.equal(explicit.replayed, true, "interval_months explícito = omitido");
      assert.equal(explicit.launch.id, first.launch.id);

      await assert.rejects(
        () => h.titleService.createInstallments(s.actor, { ...body, total_amount: "900.01" }),
        (error: unknown) => domain(error, 409, "client_action_conflict"),
        "mesma chave com um centavo a mais -> 409",
      );
      assert.equal((await h.titlesOf(s.tenantId)).length, 3, "o conflito não gravou título");
      assert.equal((await h.launchesOf(s.tenantId)).length, 1, "o conflito não gravou lançamento");

      // A17 — a mesma chave em OUTRA organização não colide: o escopo é organização + ator + chave.
      const other = await seedTenant(h, "b7-outra");
      const crossTenant = await h.titleService.createInstallments(other.actor, { ...body, account_id: other.accountId });
      assert.equal(crossTenant.replayed, false, "outra organização lança com a mesma chave");
      assert.notEqual(crossTenant.launch.id, first.launch.id);
      assert.equal((await h.launchesOf(other.tenantId)).length, 1);
    });
  });

  test("T-B9 (db): falha injetada na parcela 3 desfaz TUDO — 0 títulos, 0 lançamento, 0 pessoa nova", async () => {
    await withHarness("b9", async (h, s) => {
      const customersBefore = await h.countCustomers(s.tenantId);
      await h.client.$executeRawUnsafe(
        `CREATE OR REPLACE FUNCTION m04_02b_fail_third_installment() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           IF NEW.installment_number = 3 THEN
             RAISE EXCEPTION 'falha injetada na parcela 3';
           END IF;
           RETURN NEW;
         END;
         $fn$`,
      );
      await h.client.$executeRawUnsafe(
        `CREATE TRIGGER m04_02b_fail_third BEFORE INSERT ON financial_titles FOR EACH ROW WHEN (NEW.tenant_id = '${s.tenantId}'::uuid) EXECUTE FUNCTION m04_02b_fail_third_installment()`,
      );
      try {
        await assert.rejects(
          () =>
            h.titleService.createInstallments(s.actor, {
              account_id: s.accountId,
              direction: "receivable",
              party_type: "customer",
              party: { name: `Cliente injetado ${s.mark}`, document: "52998224725", phone: "11999990000" },
              document: "909",
              issue_date: "2027-01-10",
              total_amount: "1000.00",
              installments: { count: 3, first_due_date: "2027-01-31" },
              client_action_id: randomUUID(),
            }),
          (error: unknown) => /falha injetada na parcela 3/.test(String((error as { message?: string }).message ?? error)),
        );
        assert.equal((await h.titlesOf(s.tenantId)).length, 0, "nenhum título sobrevive");
        assert.equal((await h.launchesOf(s.tenantId)).length, 0, "o lançamento da chave também volta");
        assert.equal(await h.countCustomers(s.tenantId), customersBefore, "a pessoa do cadastro rápido volta junto");
      } finally {
        await h.client.$executeRawUnsafe(`DROP TRIGGER IF EXISTS m04_02b_fail_third ON financial_titles`);
        await h.client.$executeRawUnsafe(`DROP FUNCTION IF EXISTS m04_02b_fail_third_installment()`);
      }
      // Sem o gatilho, o mesmo pedido lança normalmente (a suíte não deixou resíduo).
      const after = await h.titleService.createInstallments(s.actor, {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente pós-falha",
        document: "910",
        issue_date: "2027-01-10",
        total_amount: "1000.00",
        installments: { count: 3, first_due_date: "2027-01-31" },
        client_action_id: randomUUID(),
      });
      assert.equal(after.titles.length, 3);
    });
  });

  test("T-B12 (db): origem e forma validadas CONTRA O BANCO; source_type/source_id intactos", async () => {
    await withHarness("b12", async (h, s) => {
      const foreign = await seedTenant(h, "b12-outra");
      const globalOrigin = await h.client.financialCategory.create({
        data: { tenant_id: null, kind: "ORIGEM", name: `Origem global ${s.mark}`, is_active: true },
      });
      h.globalCategoryIds.push(globalOrigin.id);
      const inactiveOrigin = await h.withTenantRls(h.client, s.tenantId, (tx: any) =>
        tx.financialCategory.create({ data: { tenant_id: s.tenantId, kind: "ORIGEM", name: `Origem inativa ${s.mark}`, is_active: false } }),
      );
      const foreignOrigin = await h.withTenantRls(h.client, foreign.tenantId, (tx: any) =>
        tx.financialCategory.create({ data: { tenant_id: foreign.tenantId, kind: "ORIGEM", name: `Origem de fora ${s.mark}`, is_active: true } }),
      );
      const inactiveForm = await h.withTenantRls(h.client, s.tenantId, (tx: any) =>
        tx.documentType.create({ data: { tenant_id: s.tenantId, name: `Pix inativo ${s.mark}`, short_name: `PIXI-${s.mark.slice(0, 6)}`, payment_method: "pix", is_active: false } }),
      );
      const foreignForm = await h.withTenantRls(h.client, foreign.tenantId, (tx: any) =>
        tx.documentType.create({ data: { tenant_id: foreign.tenantId, name: `Forma de fora ${s.mark}`, short_name: `FORA-${s.mark.slice(0, 6)}`, payment_method: "cash", is_active: true } }),
      );

      const base = {
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente origem",
        amount: 250,
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      };

      for (const [label, originCategoryId] of [
        ["HISTORICO na origem", s.historicCategoryId],
        ["origem inativa", inactiveOrigin.id],
        ["origem de outra organização", foreignOrigin.id],
      ] as const) {
        await assert.rejects(
          () => h.titleService.create(s.actor, { ...base, origin_category_id: originCategoryId }),
          (error: unknown) => domain(error, 400, "invalid_origin_category_reference"),
          label,
        );
      }
      for (const [label, documentTypeId] of [
        ["forma inativa", inactiveForm.id],
        ["forma de outra organização", foreignForm.id],
      ] as const) {
        await assert.rejects(
          () => h.titleService.create(s.actor, { ...base, document_type_id: documentTypeId }),
          (error: unknown) => domain(error, 400, "invalid_document_type_reference"),
          label,
        );
      }
      assert.equal((await h.titlesOf(s.tenantId)).length, 0, "nada gravado nos casos recusados");

      const accepted = await h.titleService.create(s.actor, {
        account_id: s.accountId,
        ...base,
        origin_category_id: s.originCategoryId,
        document_type_id: s.documentTypeId,
        financial_category_id: s.historicCategoryId,
      });
      const row = (await h.client.$queryRawUnsafe(
        `SELECT origin_category_id::text, document_type_id::text, financial_category_id::text, source_type, source_id::text
           FROM financial_titles WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        s.tenantId,
        accepted.id,
      )) as Array<Record<string, unknown>>;
      assert.equal(row[0]!.origin_category_id, s.originCategoryId);
      assert.equal(row[0]!.document_type_id, s.documentTypeId);
      assert.equal(row[0]!.financial_category_id, s.historicCategoryId, "histórico continua aceitando categoria HISTORICO");
      assert.equal(row[0]!.source_type, null, "a origem automática do ERP não é tocada");
      assert.equal(row[0]!.source_id, null, "source_id intacto");

      const global = await h.titleService.create(s.actor, { account_id: s.accountId, ...base, origin_category_id: globalOrigin.id });
      assert.equal(global.originCategoryId, globalOrigin.id, "categoria global ORIGEM é aceita");
    });
  });

  test("T-B13 (db): CHECK e UNIQUE cobrados por inserção direta — parcela 4/3, sem lançamento e número repetido", async () => {
    await withHarness("b13", async (h, s) => {
      const launch = await h.withTenantRls(h.client, s.tenantId, (tx: any) =>
        tx.$queryRawUnsafe(
          `INSERT INTO financial_title_launches
             (tenant_id, direction, installments_count, total_amount, currency, client_action_id, request_fingerprint, created_by)
           VALUES ($1::uuid, 'receivable', 3, 30.00, 'BRL', $2, $3, $4::uuid) RETURNING id`,
          s.tenantId,
          `b13-${randomUUID()}`,
          "0".repeat(64),
          s.userId,
        ),
      );
      const launchId = (launch as Array<{ id: string }>)[0]!.id;

      await assert.rejects(
        h.insertInstallment(s.tenantId, launchId, 4, 3),
        (error: unknown) => String(error).includes("financial_titles_installment_chk"),
        "parcela 4/3 recusada pelo CHECK",
      );
      await assert.rejects(
        h.client.$executeRawUnsafe(
          `INSERT INTO financial_titles
             (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date,
              paid_amount, status, competencia, installment_number, installment_total)
           VALUES ($1::uuid, 'receivable', 'customer', 'Sem lançamento', 10, 'BRL', now(), now(), 0, 'open', '2027-01', 1, 3)`,
          s.tenantId,
        ),
        (error: unknown) => String(error).includes("financial_titles_installment_chk"),
        "parcela sem lançamento recusada pelo CHECK",
      );
      await h.insertInstallment(s.tenantId, launchId, 1, 3);
      await assert.rejects(
        h.insertInstallment(s.tenantId, launchId, 1, 3),
        (error: unknown) => String(error).includes("financial_titles_tenant_launch_installment_key"),
        "número repetido no mesmo lançamento recusado pelo UNIQUE",
      );
      assert.equal((await h.titlesOf(s.tenantId)).length, 1, "só a parcela válida foi gravada");
    });
  });

  test("T-B14 (db): next-document ignora documento não numérico, excluídos e outra organização", async () => {
    await withHarness("b14", async (h, s) => {
      const empty = await h.titleService.nextDocument(s.actor, { direction: "receivable" });
      assert.equal(empty.suggestion, "1", "sem nenhum título -> 1");

      for (const document of ["12", "1234", "NF-12", "0007"]) {
        await h.titleService.create(s.actor, {
          account_id: s.accountId,
          direction: "receivable",
          party_type: "customer",
          party_name: "Cliente documento",
          amount: 10,
          due_date: "2027-03-10",
          issue_date: "2027-01-10",
          document,
        });
      }
      await h.titleService.create(s.actor, {
        account_id: s.accountId,
        direction: "payable",
        party_type: "supplier",
        party_name: "Fornecedor documento",
        amount: 10,
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
        document: "8888",
      });
      const other = await seedTenant(h, "b14-outra");
      await h.titleService.create(other.actor, {
        account_id: other.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente de fora",
        amount: 10,
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
        document: "999999",
      });

      assert.equal((await h.titleService.nextDocument(s.actor, { direction: "receivable" })).suggestion, "1235", "maior numérico + 1, ignorando NF-12 e 0007");
      assert.equal((await h.titleService.nextDocument(s.actor, { direction: "payable" })).suggestion, "8889", "por direção");
      assert.equal((await h.titleService.nextDocument(other.actor, { direction: "receivable" })).suggestion, "1000000", "por organização");

      const listed = await h.titleService.list(s.actor, { direction: "receivable", limit: 100 });
      const biggest = listed.items.find((item) => item.document === "1234");
      assert.ok(biggest, "o título 1234 existe");
      await h.titleService.delete(s.actor, biggest.id);
      assert.equal((await h.titleService.nextDocument(s.actor, { direction: "receivable" })).suggestion, "13", "excluídos não contam");

      await assert.rejects(
        () => h.titleService.nextDocument({ ...s.actor, permissions: ["financial_payables:create"] }, { direction: "receivable" }),
        (error: unknown) => domain(error, 403, "direction_forbidden"),
        "a sugestão cobra o lado",
      );
    });
  });
}

// ---------- harness (molde de tests/financial-title-invariants-db.test.ts) ----------

type TitleRow = {
  amount: string;
  launch_id: string | null;
  installment_number: number | null;
  installment_total: number | null;
  document: string | null;
  due_day: string;
  client_action_id: string | null;
};

type LaunchRow = {
  id: string;
  installments_count: number;
  total_amount: string;
  direction: string;
  created_by: string;
  request_fingerprint: string;
};

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type Seed = Awaited<ReturnType<typeof seedTenant>>;

async function bootstrap(connection: string) {
  const [{ createCensusPrismaClient }, { env }, { withTenantRls }, titles] = await Promise.all([
    import("./helpers/census-db.js"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-titles/index.js"),
  ]);
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  const client = createCensusPrismaClient(connection);
  return {
    client,
    withTenantRls,
    titleService: await titles.createDefaultFinancialTitleService(),
    tenantIds: [] as string[],
    globalCategoryIds: [] as string[],
    async titlesOf(tenantId: string): Promise<TitleRow[]> {
      return (await client.$queryRawUnsafe(
        `SELECT amount::text AS amount, launch_id::text AS launch_id, installment_number, installment_total,
                document, to_char(due_date AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS due_day, client_action_id
           FROM financial_titles WHERE tenant_id = $1::uuid ORDER BY installment_number NULLS LAST, created_at`,
        tenantId,
      )) as TitleRow[];
    },
    async launchesOf(tenantId: string): Promise<LaunchRow[]> {
      return (await client.$queryRawUnsafe(
        `SELECT id::text AS id, installments_count, total_amount::text AS total_amount, direction,
                created_by::text AS created_by, request_fingerprint
           FROM financial_title_launches WHERE tenant_id = $1::uuid ORDER BY created_at`,
        tenantId,
      )) as LaunchRow[];
    },
    async countCustomers(tenantId: string): Promise<number> {
      const rows = (await client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM customers WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>;
      return rows[0]!.n;
    },
    async insertInstallment(tenantId: string, launchId: string, number: number, total: number): Promise<void> {
      await client.$executeRawUnsafe(
        `INSERT INTO financial_titles
           (tenant_id, direction, party_type, party_name, amount, currency, issue_date, due_date,
            paid_amount, status, competencia, launch_id, installment_number, installment_total)
         VALUES ($1::uuid, 'receivable', 'customer', 'Parcela direta', 10, 'BRL', now(), now(), 0, 'open', '2027-01', $2::uuid, $3, $4)`,
        tenantId,
        launchId,
        number,
        total,
      );
    },
  };
}

async function withHarness(tag: string, work: (h: Harness, seed: Seed) => Promise<void>) {
  const h = await bootstrap(connectionString!);
  try {
    await work(h, await seedTenant(h, tag));
  } finally {
    await teardown(h);
  }
}

async function seedTenant(h: Harness, tag: string) {
  const mark = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await h.client.tenant.create({
    data: { name: `M0402b ${mark}`, slug: `m0402b-${mark}`, modules: [...TODOS_OS_MODULOS] },
  });
  h.tenantIds.push(tenant.id);
  const user = await h.withTenantRls(h.client, tenant.id, (tx: any) =>
    tx.user.create({ data: { tenant_id: tenant.id, name: "Financeiro 02b", email: `m0402b-${mark}@example.com` } }),
  );
  await concederOrganizacao(h.client, tenant.id, user.id); // B-SEG-FINANCEIRO-PATIO: título sem pátio só para quem vê a organização
  const origin = await h.withTenantRls(h.client, tenant.id, (tx: any) =>
    tx.financialCategory.create({ data: { tenant_id: tenant.id, kind: "ORIGEM", name: `Origem ${mark}`, is_active: true } }),
  );
  const historic = await h.withTenantRls(h.client, tenant.id, (tx: any) =>
    tx.financialCategory.create({ data: { tenant_id: tenant.id, kind: "HISTORICO", name: `Historico ${mark}`, is_active: true } }),
  );
  const form = await h.withTenantRls(h.client, tenant.id, (tx: any) =>
    tx.documentType.create({
      data: { tenant_id: tenant.id, name: `Boleto ${mark}`, short_name: `BOL-${mark.slice(0, 8)}`, payment_method: "boleto", is_active: true },
    }),
  );
  const account = await h.withTenantRls(h.client, tenant.id, (tx) =>
    tx.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta prevista", kind: "bank", currency: "BRL" } }),
  );
  return {
    tenantId: tenant.id,
    userId: user.id,
    mark,
    accountId: account.id,
    originCategoryId: origin.id,
    historicCategoryId: historic.id,
    documentTypeId: form.id,
    actor: { tenantId: tenant.id, userId: user.id, roles: [] as string[], permissions: [...PERMISSIONS] },
  };
}

async function teardown(h: Harness) {
  try {
    for (const tenantId of h.tenantIds) {
      // B-LEG-M04-02c: o histórico (financial_title_changes) é só-inserção (gatilho) e tem FK
      // RESTRICT composta para financial_titles: apagar as linhas da organização ANTES dos títulos.
      await h.client.$transaction([
        h.client.$executeRawUnsafe("alter table financial_title_changes disable trigger financial_title_changes_block_mutation"),
        h.client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId),
        h.client.$executeRawUnsafe("alter table financial_title_changes enable trigger financial_title_changes_block_mutation"),
      ]);
      await h.client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenantId);
      // A tabela de lançamentos é SÓ-INSERÇÃO (gatilho). A limpeza da suíte desliga o gatilho numa
      // transação única, apaga SÓ as linhas desta organização e religa — precedente:
      // tests/auth-identity-link-events-db.test.ts (o guard 10c cobra DISABLE TRIGGER apenas em src/**).
      await h.client.$transaction([
        h.client.$executeRawUnsafe("alter table financial_title_launches disable trigger financial_title_launches_block_mutation"),
        h.client.$executeRawUnsafe("delete from financial_title_launches where tenant_id=$1::uuid", tenantId),
        h.client.$executeRawUnsafe("alter table financial_title_launches enable trigger financial_title_launches_block_mutation"),
      ]);
      await h.client.$executeRawUnsafe("delete from document_types where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from financial_categories where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from financial_period_closes where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from customers where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from suppliers where tenant_id=$1::uuid", tenantId);
      await limparMontagem(h.client, tenantId);
      await h.client.$executeRawUnsafe("delete from users where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
    }
    for (const categoryId of h.globalCategoryIds) {
      await h.client.$executeRawUnsafe("delete from financial_categories where id=$1::uuid and tenant_id is null", categoryId);
    }
  } finally {
    await h.client.$disconnect();
  }
}

function domain(error: unknown, statusCode: number, reason: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { statusCode?: unknown }).statusCode === statusCode &&
    (error as { reason?: unknown }).reason === reason
  );
}