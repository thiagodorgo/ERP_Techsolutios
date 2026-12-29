import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectAllFulfilled,
  expectRejected,
  waitForOwnAdvisoryWaiters,
  waitForOwnBlockedStatement,
  withApplicationName,
  type SettledOutcome,
} from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

// B-LEG-M04-02b (§6.2, suíte -concurrency-db) — duplo clique e corrida sob Postgres REAL, com
// barreira determinística por application_name (tests/helpers/pg-barrier.ts; NUNCA relógio — sem
// sleep/retry/skip):
// · T-B8  — uma transação do teste insere o lançamento com a chave (tenant, ator, client_action_id)
//   e SEGURA; o claim do serviço (INSERT ... ON CONFLICT DO NOTHING) fica BLOQUEADO nessa linha.
//   (a) commit   -> o serviço devolve replayed, 1 lançamento, 0 título novo;
//   (b) rollback -> o serviço cria 1 lançamento e as N parcelas.
// · T-B8b — E1-2: reenvio com padrão omitido × padrão explícito (interval_months: 1) -> o MESMO
//   lançamento (a fingerprint normaliza os padrões ANTES do hash).
// · T-B10 — o teste segura a trava EXCLUSIVA de período (a mesma expressão de chave do fechamento,
//   src/database/financial-period-lock.ts); o lançamento bloqueia na trava SHARED; o teste fecha o
//   mês e solta -> o re-check DENTRO da transação vê o fechamento: 422 period_closed, 0 linhas
//   (A12/DIN-008); pré-checagem com mês já fechado -> 422 sem tomar trava.
//
// O application_name é carimbado na DATABASE_URL ANTES de qualquer import da aplicação:
// src/database/prisma.ts lê process.env.DATABASE_URL no import, e `node --test` dá um processo por
// arquivo — logo a tag é única por suíte e a barreira só casa statement da PRÓPRIA suíte (B-5).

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
const applicationName = buildApplicationName("m04-replay-chave");
// A tag entra na URL no topo do módulo: withHarness (fora do bloco) também precisa dela.
const stampedConnection = connectionString === undefined ? undefined : withApplicationName(connectionString, applicationName);

if (!connectionString) {
  test("Concorrência de parcelas no PostgreSQL exige DATABASE_URL e base migrada", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  // ANTES de qualquer import da aplicação (todos dinâmicos, no bootstrap).
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";
  process.env.DATABASE_URL = stampedConnection!;

  test("T-B8 (db): barreira do claim — chave não commitada segura o INSERT do serviço; commit devolve replay, rollback cria tudo", async () => {
    await withHarness("b8", async (h, s) => {
      await assertApplicationNamePropagated(h.client, applicationName);
      const key = randomUUID();
      const body = {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente barreira",
        issue_date: "2027-06-10",
        total_amount: "300.00",
        installments: { count: 3, first_due_date: "2027-06-30" },
        client_action_id: key,
      };

      // Fase 1 — a fingerprint REAL deste pedido, obtida pelo próprio serviço (a normalização
      // E1-2 é interna dele; o teste não a reimplementa). Em seguida o tenant volta ao estado
      // vazio: a fase da barreira precisa de uma chave que só existe na transação do teste.
      const seeded = await h.titleService.createInstallments(s.actor, body);
      assert.equal(seeded.replayed, false, "a fase 1 cria o lançamento");
      const seededLaunches = await h.launchesOf(s.tenantId);
      assert.equal(seededLaunches.length, 1);
      const fingerprint = seededLaunches[0]!.request_fingerprint;
      await h.wipe(s.tenantId);
      assert.equal((await h.launchesOf(s.tenantId)).length, 0, "estado vazio para a barreira");
      assert.equal((await h.titlesOf(s.tenantId)).length, 0);

      // (a) a transação do teste segura a chave e CONFIRMA -> o serviço, bloqueado no claim, vê o
      // vencedor ao acordar e devolve replay — 1 lançamento, 0 título novo.
      {
        const hold = holdTransaction();
        const holder = h.client.$transaction(
          async (tx: any) => {
            const rows = (await tx.$queryRawUnsafe(
              `INSERT INTO financial_title_launches
                 (tenant_id, direction, installments_count, total_amount, currency, client_action_id, request_fingerprint, created_by)
               VALUES ($1::uuid, 'receivable', 3, 300.00, 'BRL', $2, $3, $4::uuid) RETURNING id::text AS id`,
              s.tenantId,
              key,
              fingerprint,
              s.userId,
            )) as Array<{ id: string }>;
            hold.signalHeld(rows[0]!.id);
            await hold.released;
          },
          { timeout: 30000, maxWait: 10000 },
        );
        const holderOutcome = captureSettled(holder);
        const heldId = await hold.held;

        const serviceOutcome = captureSettled(h.titleService.createInstallments(s.actor, body));
        await waitForOwnBlockedStatement(h.client, {
          applicationName,
          fragment: "financial_title_launches",
          label: "claim do serviço na fila da chave não commitada",
        });

        hold.release();
        expectAllFulfilled([await holderOutcome], "a transação do teste que segura a chave (commit)");

        const result = expectFulfilledResult(await serviceOutcome, "o serviço depois do commit do vencedor");
        assert.equal(result.replayed, true, "vencedor commitado -> replay");
        assert.equal(result.launch.id, heldId, "o lançamento devolvido é o da transação do teste");
        const launches = await h.launchesOf(s.tenantId);
        assert.equal(launches.length, 1, "1 lançamento só");
        assert.equal(launches[0]!.id, heldId);
        assert.equal((await h.titlesOf(s.tenantId)).length, 0, "0 título novo");
      }

      // (b) a transação do teste segura a chave e DESFAZ -> o claim acorda sem conflito e o
      // serviço cria 1 lançamento e as N parcelas.
      await h.wipe(s.tenantId);
      {
        const hold = holdTransaction();
        const holder = h.client.$transaction(
          async (tx: any) => {
            const rows = (await tx.$queryRawUnsafe(
              `INSERT INTO financial_title_launches
                 (tenant_id, direction, installments_count, total_amount, currency, client_action_id, request_fingerprint, created_by)
               VALUES ($1::uuid, 'receivable', 3, 300.00, 'BRL', $2, $3, $4::uuid) RETURNING id::text AS id`,
              s.tenantId,
              key,
              "0".repeat(64),
              s.userId,
            )) as Array<{ id: string }>;
            hold.signalHeld(rows[0]!.id);
            await hold.released;
            throw new Error("rollback sob teste: a chave some com a transação do teste");
          },
          { timeout: 30000, maxWait: 10000 },
        );
        const holderOutcome = captureSettled(holder);
        const heldId = await hold.held;

        const serviceOutcome = captureSettled(h.titleService.createInstallments(s.actor, body));
        await waitForOwnBlockedStatement(h.client, {
          applicationName,
          fragment: "financial_title_launches",
          label: "claim do serviço na fila da chave que será desfeita",
        });

        hold.release();
        const holderSettled = await holderOutcome;
        assert.equal(holderSettled.status, "rejected", "a transação do teste desfaz");

        const result = expectFulfilledResult(await serviceOutcome, "o serviço depois do rollback da chave concorrente");
        assert.equal(result.replayed, false, "sem vencedor -> cria");
        assert.notEqual(result.launch.id, heldId, "o lançamento não é a linha que sumiu");
        assert.equal(result.titles.length, 3, "as N parcelas nascem");
        const launches = await h.launchesOf(s.tenantId);
        assert.equal(launches.length, 1, "1 lançamento só");
        assert.equal(launches[0]!.id, result.launch.id);
        const rows = await h.titlesOf(s.tenantId);
        assert.equal(rows.length, 3);
        assert.deepEqual([...new Set(rows.map((row) => row.launch_id))], [result.launch.id], "as 3 parcelas do mesmo lançamento");
        assert.deepEqual(rows.map((row) => row.amount), ["100.00", "100.00", "100.00"], "Σ parcelas == total ao centavo");
      }
    });
  });

  test("T-B8b (db): reenvio com padrão omitido × padrão explícito (interval_months) -> o mesmo lançamento", async () => {
    await withHarness("b8b", async (h, s) => {
      const key = randomUUID();
      const common = {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente padrao",
        issue_date: "2027-07-10",
        total_amount: "300.00",
      };
      const first = await h.titleService.createInstallments(s.actor, {
        ...common,
        installments: { count: 3, first_due_date: "2027-07-31" },
        client_action_id: key,
      });
      assert.equal(first.replayed, false);
      const second = await h.titleService.createInstallments(s.actor, {
        ...common,
        installments: { count: 3, first_due_date: "2027-07-31", interval_months: 1 },
        client_action_id: key,
      });
      assert.equal(second.replayed, true, "padrão explícito = padrão omitido (E1-2)");
      assert.equal(second.launch.id, first.launch.id, "o MESMO id de lançamento");
      assert.deepEqual(
        second.titles.map((title) => title.id).sort(),
        first.titles.map((title) => title.id).sort(),
        "o replay devolve as mesmas parcelas",
      );
      assert.equal((await h.launchesOf(s.tenantId)).length, 1, "1 lançamento só");
    });
  });

  test("T-B10 (db): barreira do fechamento — lançamento bloqueia na trava de período, o mês fecha e solta -> 422 period_closed, 0 linhas", async () => {
    await withHarness("b10", async (h, s) => {
      const issueDate = "2027-05-10";
      const period = h.deriveCompetencia(h.parseBusinessDate(issueDate));
      assert.match(period, /^\d{4}-\d{2}$/, "a competência deriva da data de emissão");
      const lockKey = `${s.tenantId}:${period}`;
      const body = {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente fechamento",
        issue_date: issueDate,
        total_amount: "200.00",
        installments: { count: 2, first_due_date: "2027-05-31" },
        client_action_id: randomUUID(),
      };

      const hold = holdTransaction();
      const holder = h.client.$transaction(
        async (tx: any) => {
          await h.acquirePeriodLockExclusive(tx, s.tenantId, period);
          hold.signalHeld("exclusiva-adquirida");
          await hold.released;
          // "O teste fecha o mês": a linha de fechamento nasce na MESMA transação que solta a
          // exclusiva — não existe janela com a trava livre e o mês ainda aberto.
          await tx.$executeRawUnsafe(
            `INSERT INTO financial_period_closes (tenant_id, period, status, closed_at, closed_by)
             VALUES ($1::uuid, $2, 'closed', now(), $3::uuid)`,
            s.tenantId,
            period,
            s.userId,
          );
        },
        { timeout: 30000, maxWait: 10000 },
      );
      const holderOutcome = captureSettled(holder);
      await hold.held;

      const serviceOutcome = captureSettled(h.titleService.createInstallments(s.actor, body));
      await waitForOwnAdvisoryWaiters(h.client, {
        applicationName,
        lockKey,
        minWaiters: 1,
        label: "lançamento na fila da exclusiva de período",
      });

      hold.release();
      expectAllFulfilled([await holderOutcome], "a transação do teste que fecha o mês");

      const reason = expectRejected(await serviceOutcome, "o lançamento durante o fechamento");
      assert.ok(domain(reason, 422, "period_closed"), `esperado 422 period_closed, veio: ${String(reason)}`);
      assert.equal((await h.launchesOf(s.tenantId)).length, 0, "0 lançamento sobrevive");
      assert.equal((await h.titlesOf(s.tenantId)).length, 0, "0 título sobrevive");

      // Pré-checagem com o mês já fechado: 422 antes de tomar qualquer trava.
      await assert.rejects(
        () => h.titleService.createInstallments(s.actor, { ...body, client_action_id: randomUUID() }),
        (error: unknown) => domain(error, 422, "period_closed"),
        "a pré-checagem barra o mês fechado",
      );
      assert.equal((await h.launchesOf(s.tenantId)).length, 0);
    });
  });
}


  test("T-DB1 (db): lookup Prisma ator-escopado - legado de outro ator nao vaza, cria titulo proprio", async () => {
    await withHarness("tdb1", async (h, s) => {
      await assertApplicationNamePropagated(h.client, applicationName);
      const key = randomUUID();
      const otherUserId = randomUUID();
      await h.withTenantRls(h.client, s.tenantId, async (tx) => {
        await tx.financialTitle.create({
          data: {
            tenant_id: s.tenantId,
            direction: "receivable",
            party_type: "customer",
            party_name: "Titulo de outro ator",
            amount: 500.00,
            currency: "BRL",
            issue_date: new Date("2026-07-10"),
            due_date: new Date("2026-08-10"),
            status: "open",
            competencia: "2026-07",
            client_action_id: key,
            created_by: otherUserId,
          },
        });
      });
      const result = await h.titleService.createTitle(s.actor, {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Meu titulo proprio",
        amount: 300.00,
        issue_date: "2026-07-10",
        due_date: "2026-08-10",
        client_action_id: key,
      });
      assert.equal(result.replayed, false, "nao eh replay - o legado eh de outro ator");
      assert.equal(result.title.createdBy, s.userId, "createdBy eh do harness user");
      assert.equal(result.title.partyName, "Meu titulo proprio", "partyName do corpo, nao do legado");
    });
  });

  test("T-DB2 (db): lookup Prisma ator-escopado - legado do proprio ator devolve replay", async () => {
    await withHarness("tdb2", async (h, s) => {
      await assertApplicationNamePropagated(h.client, applicationName);
      const key = randomUUID();
      await h.withTenantRls(h.client, s.tenantId, async (tx) => {
        await tx.financialTitle.create({
          data: {
            tenant_id: s.tenantId,
            direction: "receivable",
            party_type: "customer",
            party_name: "Meu titulo legado",
            amount: 500.00,
            currency: "BRL",
            issue_date: new Date("2026-07-10"),
            due_date: new Date("2026-08-10"),
            status: "open",
            competencia: "2026-07",
            client_action_id: key,
            created_by: s.userId,
          },
        });
      });
      const result = await h.titleService.createTitle(s.actor, {
        direction: "receivable",
        party_type: "customer",
        party_name: "Qualquer",
        amount: 300.00,
        issue_date: "2026-07-10",
        due_date: "2026-08-10",
        client_action_id: key,
      });
      assert.equal(result.replayed, true, "replay do proprio titulo legado");
      assert.equal(result.title.partyName, "Meu titulo legado", "partyName do titulo legado");
      assert.equal(result.title.createdBy, s.userId, "createdBy do harness user");
    });
  });

// ---------- helpers de barreira ----------

function holdTransaction(): {
  readonly held: Promise<string>;
  readonly released: Promise<void>;
  readonly release: () => void;
  readonly signalHeld: (value: string) => void;
} {
  let release!: () => void;
  let signalHeld!: (value: string) => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = new Promise<string>((resolve) => {
    signalHeld = resolve;
  });
  return { held, released, release, signalHeld };
}

function expectFulfilledResult<T>(outcome: SettledOutcome<T>, label: string): T {
  if (outcome.status !== "fulfilled") {
    assert.fail(`${label}: era para ter passado e falhou — ${String((outcome.reason as { message?: unknown })?.message ?? outcome.reason)}`);
  }
  return outcome.value;
}

// ---------- harness (molde de tests/leg-m04-02b-installments-db.test.ts) ----------

type TitleRow = { amount: string; launch_id: string | null };
type LaunchRow = { id: string; request_fingerprint: string };

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type Seed = Awaited<ReturnType<typeof seedTenant>>;

async function bootstrap(connection: string) {
  const [{ createCensusPrismaClient }, { env }, { withTenantRls }, titles, locks, businessTime] = await Promise.all([
    import("./helpers/census-db.js"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/database/financial-period-lock.js"),
    import("../src/config/business-time.js"),
  ]);
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "a suíte fixa o modo prisma antes dos imports");
  const client = createCensusPrismaClient(connection);
  return {
    client,
    withTenantRls,
    titleService: await titles.createDefaultFinancialTitleService(),
    acquirePeriodLockExclusive: locks.acquirePeriodLockExclusive,
    deriveCompetencia: businessTime.deriveCompetencia,
    parseBusinessDate: businessTime.parseBusinessDate,
    tenantIds: [] as string[],
    async titlesOf(tenantId: string): Promise<TitleRow[]> {
      return (await client.$queryRawUnsafe(
        `SELECT amount::text AS amount, launch_id::text AS launch_id
           FROM financial_titles WHERE tenant_id = $1::uuid ORDER BY installment_number NULLS LAST, created_at`,
        tenantId,
      )) as TitleRow[];
    },
    async launchesOf(tenantId: string): Promise<LaunchRow[]> {
      return (await client.$queryRawUnsafe(
        `SELECT id::text AS id, request_fingerprint
           FROM financial_title_launches WHERE tenant_id = $1::uuid ORDER BY created_at`,
        tenantId,
      )) as LaunchRow[];
    },
    /**
     * Volta o tenant ao estado vazio. A tabela de lançamentos é SÓ-INSERÇÃO (gatilho), então a
     * limpeza da própria suíte desliga o gatilho numa transação única, apaga SÓ as linhas desta
     * organização e religa — precedente: teardown de tests/leg-m04-02b-installments-db.test.ts.
     */
    async wipe(tenantId: string): Promise<void> {
      // B-LEG-M04-02c: o histórico (financial_title_changes) é só-inserção (gatilho) e tem FK
      // RESTRICT composta para financial_titles: apagar as linhas da organização ANTES dos títulos.
      await client.$transaction([
        client.$executeRawUnsafe("alter table financial_title_changes disable trigger financial_title_changes_block_mutation"),
        client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId),
        client.$executeRawUnsafe("alter table financial_title_changes enable trigger financial_title_changes_block_mutation"),
      ]);
      await client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
      await client.$transaction([
        client.$executeRawUnsafe("alter table financial_title_launches disable trigger financial_title_launches_block_mutation"),
        client.$executeRawUnsafe("delete from financial_title_launches where tenant_id=$1::uuid", tenantId),
        client.$executeRawUnsafe("alter table financial_title_launches enable trigger financial_title_launches_block_mutation"),
      ]);
    },
  };
}

async function withHarness(tag: string, work: (h: Harness, seed: Seed) => Promise<void>) {
  const h = await bootstrap(stampedConnection!);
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
  const account = await h.withTenantRls(h.client, tenant.id, (tx) =>
    tx.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta prevista", kind: "bank", currency: "BRL" } }),
  );
  return {
    tenantId: tenant.id,
    userId: user.id,
    mark,
    accountId: account.id,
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
      await h.client.$transaction([
        h.client.$executeRawUnsafe("alter table financial_title_launches disable trigger financial_title_launches_block_mutation"),
        h.client.$executeRawUnsafe("delete from financial_title_launches where tenant_id=$1::uuid", tenantId),
        h.client.$executeRawUnsafe("alter table financial_title_launches enable trigger financial_title_launches_block_mutation"),
      ]);
      await h.client.$executeRawUnsafe("delete from financial_period_closes where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from customers where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from suppliers where tenant_id=$1::uuid", tenantId);
      await limparMontagem(h.client, tenantId);
      await h.client.$executeRawUnsafe("delete from users where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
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