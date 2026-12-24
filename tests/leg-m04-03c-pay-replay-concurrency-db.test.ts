import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

const rawConnection = process.env.DATABASE_URL;
const applicationName = buildApplicationName("pay-replay-concurrency");

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-03c (R6.1/A13, A14) — corrida e falha injetada pela ROTA/serviço, sob Postgres 16 real e
// barreira determinística (fila de lock observada em pg_stat_activity, nunca sleep cego):
//   · duas baixas simultâneas com a MESMA chave deixam UMA escrita; o perdedor recebe 409 classificado
//     (duplicate_payment com o id do vencedor para o mesmo ator; client_action_conflict opaco p/ outro);
//   · a chamada real bloqueada no INSERT GRAVA (201) quando o detentor da chave DESFAZ — a chave não é
//     queimada (R6.6);
//   · falha injetada no UPDATE do título → nada gravado (lançamento desfeito, título e saldo intactos) e
//     a MESMA chave grava em seguida (M25 não pode repetir o create sem a chave).
// -----------------------------------------------------------------------------------------------

if (!rawConnection) {
  test("corrida de replay no Postgres exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const connection = withApplicationName(rawConnection, applicationName);
  process.env.DATABASE_URL = connection;

  test("T12: duas baixas simultâneas com a mesma chave (mesmo ator) deixam UMA escrita; o perdedor recebe 409 duplicate_payment com o id do vencedor", async () => {
    const h = await bootstrap(connection);
    const { client } = h;
    try {
      const seed = await seedTenant(h, "t12-same");
      const body = { account_id: seed.accountId, amount: 40, payment_method: "pix", client_action_id: randomUUID() };
      const results = await Promise.allSettled([
        h.entryService.payTitle(seed.actor, seed.titleId, body),
        h.entryService.payTitle(seed.actor, seed.titleId, body),
      ]);
      const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ id: string }> => r.status === "fulfilled");
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      assert.equal(fulfilled.length, 1, "uma única escrita");
      assert.equal(rejected.length, 1, "o perdedor é rejeitado");
      const loser = rejected[0]!.reason as DomainRejection;
      assert.equal(loser.statusCode, 409);
      assert.equal(loser.reason, "duplicate_payment", "mesmo ator → replay");
      assert.equal((loser.details?.entry as { id?: string })?.id, fulfilled[0]!.value.id, "details.entry é o vencedor");
      assert.equal(await client.financialEntry.count({ where: { tenant_id: seed.tenantId } }), 1);
      const title = await client.financialTitle.findFirst({ where: { tenant_id: seed.tenantId, id: seed.titleId } });
      assert.equal(Number(title?.paid_amount), 40, "um único incremento");
    } finally {
      await teardown(h);
    }
  });

  test("T12: corrida com atores diferentes — UMA escrita; o perdedor recebe 409 client_action_conflict opaco", async () => {
    const h = await bootstrap(connection);
    const { client } = h;
    try {
      const seed = await seedTenant(h, "t12-diff");
      const actorB = { ...seed.actor, userId: randomUUID() };
      await concederOrganizacao(client, seed.tenantId, actorB.userId);
      const body = { account_id: seed.accountId, amount: 40, payment_method: "pix", client_action_id: randomUUID() };
      const results = await Promise.allSettled([
        h.entryService.payTitle(seed.actor, seed.titleId, body),
        h.entryService.payTitle(actorB, seed.titleId, body),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "uma única escrita");
      const loser = (results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as DomainRejection;
      assert.equal(loser.statusCode, 409);
      assert.equal(loser.reason, "client_action_conflict", "atores diferentes → conflito opaco");
      assert.equal(loser.details, undefined, "conflito não revela details");
      assert.equal(await client.financialEntry.count({ where: { tenant_id: seed.tenantId } }), 1);
    } finally {
      await teardown(h);
    }
  });

  test("T12: barreira — a chamada real bloqueada no INSERT grava (201) quando o detentor da chave DESFAZ (a chave não é queimada)", async () => {
    const h = await bootstrap(connection);
    const { client } = h;
    try {
      await assertApplicationNamePropagated(client, applicationName);
      const seed = await seedTenant(h, "t12-rollback");
      const cid = randomUUID();
      const occurredAt = new Date();
      const period = h.deriveCompetencia(occurredAt);

      const ROLLBACK = Symbol("rollback");
      let releaseHolder!: () => void;
      const mayRollback = new Promise<void>((resolve) => (releaseHolder = resolve));
      let holderReady!: () => void;
      const ready = new Promise<void>((resolve) => (holderReady = resolve));

      // Detentor EFÊMERO: insere o lançamento com a chave numa transação que será DESFEITA. A chamada
      // real bloqueia no INSERT do índice único até esta transação terminar.
      const holderTx = client
        .$transaction(
          async (tx) => {
            await h.setTenantRlsContext(tx, seed.tenantId);
            await new h.PrismaFinancialEntryRepository(tx).create({
              tenantId: seed.tenantId,
              accountId: seed.accountId,
              titleId: seed.titleId,
              direction: "in",
              amount: 40,
              currency: "BRL",
              paymentMethod: "pix",
              occurredAt,
              competencia: period,
              clientActionId: cid,
              createdBy: seed.userId,
              updatedBy: seed.userId,
            });
            holderReady();
            await mayRollback;
            throw ROLLBACK; // desfaz a inserção efêmera
          },
          { timeout: 30000, maxWait: 10000 },
        )
        .catch((error) => {
          if (error !== ROLLBACK) throw error;
        });
      const holderOutcome = captureSettled(holderTx);
      await ready;

      let realSettled = false;
      const realOutcome = captureSettled(
        h.entryService.payTitle(seed.actor, seed.titleId, { account_id: seed.accountId, amount: 40, payment_method: "pix", client_action_id: cid }),
      ).then((outcome) => {
        realSettled = true;
        return outcome;
      });
      // A chamada real tem de BLOQUEAR no INSERT da chave enquanto o detentor segura a transação. Critério:
      // o GRAFO DE ESPERA do próprio Postgres (`pg_blocking_pids`) para conexões da própria suíte — nunca
      // o texto do statement (Prisma/adapter-pg usa protocolo estendido e pode não expor, em
      // `pg_stat_activity.query`, o INSERT exato em espera). Poll até ver o bloqueio OU a chamada resolver
      // (resolver cedo = defeito: ela não deveria passar pela chave segurada).
      const ownBlockedCount = async (): Promise<number> =>
        Number(
          (
            (await client.$queryRaw`
              SELECT count(*)::int AS n
              FROM pg_stat_activity a
              WHERE a.pid <> pg_backend_pid()
                AND a.application_name = ${applicationName}
                AND a.state = 'active'
                AND cardinality(pg_blocking_pids(a.pid)) > 0
            `) as Array<{ n: number }>
          )[0]?.n ?? 0,
        );
      let blocked = false;
      for (let i = 0; i < 120 && !blocked && !realSettled; i++) {
        blocked = (await ownBlockedCount()) >= 1;
        if (!blocked) await new Promise((r) => setTimeout(r, 100));
      }
      if (realSettled && !blocked) {
        const premature = await realOutcome;
        assert.fail(`a chamada real resolveu sem bloquear no INSERT: ${JSON.stringify(premature)}`);
      }
      if (!blocked) {
        const snap = (await client.$queryRaw`
          SELECT a.pid::int AS pid, a.state, a.wait_event_type AS wet, a.wait_event AS we,
                 pg_blocking_pids(a.pid)::int[] AS blocked_by, left(a.query, 140) AS query
          FROM pg_stat_activity a
          WHERE a.application_name = ${applicationName} AND a.pid <> pg_backend_pid()
          ORDER BY a.pid
        `) as unknown;
        assert.fail(`a chamada real NÃO bloqueou. retrato da própria suíte: ${JSON.stringify(snap)}`);
      }
      assert.equal(blocked, true, "a chamada real TEM de estar bloqueada no INSERT da chave segurada");
      assert.equal(realSettled, false, "ainda bloqueada, não resolvida");

      releaseHolder();
      await holderOutcome;
      // O detentor desfez → a chave está livre → a chamada real grava (201). R6.6: nada foi queimado.
      const outcome = await realOutcome;
      assert.equal(outcome.status, "fulfilled", "a chamada real tem de gravar depois do rollback do detentor");
      assert.equal(await client.financialEntry.count({ where: { tenant_id: seed.tenantId } }), 1, "exatamente uma escrita (a real)");
      const title = await client.financialTitle.findFirst({ where: { tenant_id: seed.tenantId, id: seed.titleId } });
      assert.equal(Number(title?.paid_amount), 40);
    } finally {
      await teardown(h);
    }
  });

  test("T12: falha injetada no UPDATE do título — nada gravado, título e saldo intactos, e a mesma chave grava em seguida", async () => {
    const h = await bootstrap(connection);
    const { client } = h;
    try {
      const seed = await seedTenant(h, "t12-inject");
      const cid = randomUUID();
      const body = { account_id: seed.accountId, amount: 40, payment_method: "pix", client_action_id: cid };

      // Unidade de trabalho com falha INJETADA no UPDATE do título (applyPaymentGuarded lança DEPOIS do
      // lançamento ter sido inserido na transação): a transação inteira tem de desfazer.
      const faulty = await h.buildServiceWithFaultyTitleUpdate();
      const injected = await rejection(() => faulty.payTitle(seed.actor, seed.titleId, body));
      assert.match(String(injected.message ?? injected), /INJECT-M04-03c/, "a falha injetada no UPDATE do título propaga");

      // Nada gravado: o lançamento inserido antes da falha foi desfeito com a transação.
      assert.equal(await client.financialEntry.count({ where: { tenant_id: seed.tenantId } }), 0, "nenhum lançamento órfão");
      const title = await client.financialTitle.findFirst({ where: { tenant_id: seed.tenantId, id: seed.titleId } });
      assert.equal(Number(title?.paid_amount), 0, "título intacto");
      assert.equal(title?.status, "open");

      // A chave continua LIVRE: a mesma chave grava em seguida, pelo serviço normal.
      const retry = await h.entryService.payTitle(seed.actor, seed.titleId, body);
      assert.equal(retry.titleId, seed.titleId, "a mesma chave grava depois da falha (não foi queimada)");
      assert.equal(await client.financialEntry.count({ where: { tenant_id: seed.tenantId } }), 1);
    } finally {
      await teardown(h);
    }
  });
}

// ---------- harness ----------

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type DomainRejection = { statusCode?: number; reason?: string; details?: Record<string, unknown>; message?: string };

async function bootstrap(connection: string) {
  const [
    { createPrismaClient },
    { env },
    { setTenantRlsContext, withTenantRls },
    { deriveCompetencia },
    titlePrisma,
    titleService,
    entryPrisma,
    entryServiceModule,
    { createDefaultFinancialUnitOfWork },
  ] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/financial-entries/financial-entry-prisma.repository.js"),
    import("../src/modules/financial-entries/financial-entry.service.js"),
    import("../src/modules/financial-uow/index.js"),
  ]);

  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "assert do modo: a suíte fixa prisma ela mesma; rodar em memory é verde-cego");

  const client = createPrismaClient(connection);
  await assertApplicationNamePropagated(client, applicationName);
  const entryService = await entryServiceModule.createDefaultFinancialEntryService();

  // Serviço com o MESMO desenho da fábrica Prisma, mas com uma UoW cuja porta de título LANÇA no
  // applyPaymentGuarded (falha injetada do A14). Tudo o mais é o produto real.
  async function buildServiceWithFaultyTitleUpdate() {
    const [repository, accountReader, periodCloseRepository] = await Promise.all([
      entryPrisma.createPrismaFinancialEntryRepository(),
      entryPrisma.createPrismaAccountReader(),
      titlePrisma.createPrismaFinancialPeriodCloseRepository(),
    ]);
    const faultyResolver = async () => {
      const real = await createDefaultFinancialUnitOfWork();
      return {
        run<T>(tenantId: string, work: (ctx: any) => Promise<T>): Promise<T> {
          return real.run(tenantId, (ctx: any) => {
            const titles = new Proxy(ctx.titles, {
              get(target: any, prop: string | symbol) {
                if (prop === "applyPaymentGuarded") {
                  return async () => {
                    throw new Error("INJECT-M04-03c: falha no UPDATE do título");
                  };
                }
                const value = Reflect.get(target, prop, target);
                return typeof value === "function" ? value.bind(target) : value;
              },
            });
            return work({ ...ctx, titles });
          });
        },
      };
    };
    return new entryServiceModule.FinancialEntryService(
      repository,
      periodCloseRepository,
      accountReader,
      titleService.createDefaultFinancialTitleService,
      faultyResolver,
      undefined,
      { aggregateReader: repository, replayReader: repository },
    );
  }

  return {
    client,
    entryService,
    deriveCompetencia,
    setTenantRlsContext,
    withTenantRls,
    PrismaFinancialEntryRepository: entryPrisma.PrismaFinancialEntryRepository,
    buildServiceWithFaultyTitleUpdate,
    tenantIds: [] as string[],
  };
}

function suffix(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

async function seedTenant(h: Harness, tag: string) {
  const { client } = h;
  const marca = `${tag}-${suffix()}`;
  const tenant = await client.tenant.create({ data: { name: `Corrida ${marca}`, slug: `corrida-${marca}` } });
  h.tenantIds.push(tenant.id);
  const user = await h.withTenantRls(client, tenant.id, (tx: any) =>
    tx.user.create({ data: { tenant_id: tenant.id, name: "Financeiro corrida", email: `corrida-${marca}@example.com` } }),
  );
  await concederOrganizacao(client, tenant.id, user.id); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
  const account = await h.withTenantRls(client, tenant.id, (tx: any) =>
    tx.financialAccount.create({ data: { tenant_id: tenant.id, name: `Conta ${marca}`, kind: "cash", currency: "BRL", is_active: true } }),
  );
  const title = await h.withTenantRls(client, tenant.id, (tx: any) =>
    tx.financialTitle.create({
      data: {
        tenant_id: tenant.id,
        direction: "receivable",
        party_type: "customer",
        party_name: `Cliente ${marca}`,
        amount: 500,
        currency: "BRL",
        issue_date: new Date(),
        due_date: new Date(),
        paid_amount: 0,
        status: "open",
        competencia: h.deriveCompetencia(new Date()),
      },
    }),
  );
  return {
    tenantId: tenant.id,
    userId: user.id,
    accountId: account.id,
    titleId: title.id,
    actor: { tenantId: tenant.id, userId: user.id, roles: [], permissions: ["financial_receivables:read" as const] },
  };
}

async function rejection(run: () => Promise<unknown>): Promise<DomainRejection> {
  try {
    await run();
  } catch (error) {
    return error as DomainRejection;
  }
  throw new assert.AssertionError({ message: "esperava rejeição e a chamada resolveu" });
}

async function teardown(h: Harness): Promise<void> {
  const { client } = h;
  try {
    for (const tenantId of h.tenantIds) {
      await client.$executeRawUnsafe("delete from financial_entries where tenant_id = $1::uuid", tenantId);
      await limparMontagem(client, tenantId);
      await client.$transaction([
        client.$executeRawUnsafe("alter table financial_title_changes disable trigger financial_title_changes_block_mutation"),
        client.$executeRawUnsafe("delete from financial_title_changes where tenant_id = $1::uuid", tenantId),
        client.$executeRawUnsafe("alter table financial_title_changes enable trigger financial_title_changes_block_mutation"),
      ]);
      await client.$executeRawUnsafe("delete from financial_titles where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from financial_period_closes where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from financial_accounts where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from audit_logs where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from cloud_usage_events where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from users where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from tenants where id = $1::uuid", tenantId);
    }
  } finally {
    await client.$disconnect();
  }
}
