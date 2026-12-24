import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectAllFulfilled,
  waitForOwnAdvisoryWaiters,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";
import type { FinancialUnitOfWork } from "../src/modules/financial-uow/index.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-04 F3 — paridade e hardening da conciliação/fechamento contra o PostgreSQL REAL.
//
// T23-db · corrida reconcile×reconcile (R6): o CAS `expected_reconciled` decide o vencedor —
//          exatamente UM grava; o perdedor sai 409 reconciliation_stale e NÃO escreve nada.
//          Barreira determinística (o 2º bloqueia no row lock do 1º) + rodadas concorrentes.
//          Vermelho-controle: M13 (remover o CAS → update cego) derruba as duas pernas.
// T24-db · corrida close×writer (R5/R13): o writer de lançamento NÃO passa por cima do
//          fechamento — a trava advisory de período (exclusive no close, shared no writer)
//          fila os dois; o close commita primeiro e o writer acorda para 422 period_closed,
//          sem sobrevivente na competência fechada (G10 do write-race, escritor a nível de serviço).
// T25-db · erro não grava (R8): falha injetada DENTRO da UoW após o trabalho → a transação
//          reverte inteira; a linha do lançamento fica intacta (reconciled=false, sem carimbos).
//
// Modelos: tests/b-san3-12a-reconcile-cas-db.test.ts (barreira UoW) e
// tests/financial-period-close-write-race-db.test.ts (barreira de trava de período).
// Sem sleep: toda espera é por estado observável do banco (pg_stat_activity / pg_locks).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const applicationName = buildApplicationName("leg-m04-04c-recon-parity");

if (!connectionString) {
  test("B-LEG-M04-04 F3 paridade de conciliação exige DATABASE_URL e banco migrado", { skip: "Defina DATABASE_URL e aplique as migrations." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const connection = withApplicationName(connectionString, applicationName);
  process.env.DATABASE_URL = connection;

  test("T23-db (barreira): 1º reconcile segura o commit na UoW; 2º com o MESMO estado lido bloqueia no row lock e sai 409 stale sem gravar; rodadas concorrentes dão exatamente 1 vencedor", async () => {
    const h = await bootstrap(connection);
    try {
      // --- Perna 1: barreira determinística (o perdedor é observado BLOQUEADO no row lock) ---
      const s = await seed(h, "t23-barrier");
      const entry = await h.entryService.create(s.actor, { account_id: s.accountId, direction: "in", amount: 30, payment_method: "pix" });
      const seen = { expected_reconciled: false, expected_reconciled_at: null };
      let arrive!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((r) => (arrive = r));
      const gate = new Promise<void>((r) => (release = r));
      // Service idêntico ao de produção, menos a UoW: o wrapper segura a transação ABERTA depois do
      // trabalho — o commit (e o estado novo da tupla) só existe após `release()`.
      const holding = new h.entries.FinancialEntryService(h.entryRepository, h.periodCloseRepository, h.accountReader, h.titles.createDefaultFinancialTitleService, async (): Promise<FinancialUnitOfWork> => ({
        run: (tenantId, work) => h.realUow.run(tenantId, async (ctx) => {
          const result = await work(ctx);
          arrive();
          await gate;
          return result;
        }),
      }));
      const first = captureSettled(holding.reconcile(s.actor, entry.id, { reconciled: true, ...seen }));
      await reached;
      const second = captureSettled(h.entryService.reconcile(s.admin, entry.id, { reconciled: true, divergence_type: "value", ...seen }));
      await waitForOwnBlockedStatement(h.client, { applicationName, fragment: "financial_entries", label: "2º reconcile no row lock do 1º" });
      release();
      const firstOutcome = await first;
      expectAllFulfilled([firstOutcome], "1º reconcile (vencedor)");
      const secondOutcome = await second;
      assert.equal(secondOutcome.status, "rejected", "2º reconcile deveria perder pelo CAS e passou");
      const staleReason = (secondOutcome as { reason: { reason?: string; statusCode?: number } }).reason;
      assert.equal(staleReason.reason, "reconciliation_stale");
      assert.equal(staleReason.statusCode, 409);
      const row = await h.client.financialEntry.findUniqueOrThrow({ where: { id: entry.id } });
      assert.equal(row.reconciled, true, "o vencedor gravou");
      assert.equal(row.reconciled_by, s.actor.userId, "carimbo de ator é o do 1º");
      assert.equal(row.divergence_type, null, "o perdedor não escreveu a ressalva dele");

      // --- Perna 2: rodadas concorrentes sem barreira — o CAS decide sozinho, sempre 1×1 ---
      const r = await seed(h, "t23-race");
      for (let round = 0; round < 5; round += 1) {
        const raced = await h.entryService.create(r.actor, { account_id: r.accountId, direction: "in", amount: 10 + round, payment_method: "pix" });
        const outcomes = await Promise.all([
          captureSettled(h.entryService.reconcile(r.actor, raced.id, { reconciled: true, ...seen })),
          captureSettled(h.entryService.reconcile(r.admin, raced.id, { reconciled: true, ...seen })),
        ]);
        const ok = outcomes.filter((o) => o.status === "fulfilled").length;
        const stale = outcomes.filter((o) => o.status === "rejected" && (o.reason as { reason?: string }).reason === "reconciliation_stale").length;
        assert.deepEqual([ok, stale], [1, 1], `rodada ${round}: exatamente um vencedor pelo CAS`);
      }
    } finally {
      await teardown(h);
    }
  });

  test("T24-db: close×writer na trava de período — o fechamento commita primeiro e o escritor acorda para 422 period_closed, sem lançamento sobrevivente", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seed(h, "t24");
      const period = h.deriveCompetencia(new Date());
      const lockKey = `${s.tenantId}:${period}`;

      // Holder de teste: toma a trava de período EXCLUSIVE e segura — nada commita enquanto ele existir.
      let signalHeld!: () => void;
      let releaseHold!: () => void;
      const held = new Promise<void>((r) => (signalHeld = r));
      const holdReleased = new Promise<void>((r) => (releaseHold = r));
      const holder = h.client.$transaction(async (tx) => {
        await h.setTenantRlsContext(tx, s.tenantId);
        await h.acquirePeriodLockExclusive(tx, s.tenantId, period);
        signalHeld();
        await holdReleased;
      }, { timeout: 30_000, maxWait: 10_000 });
      const holderOutcome = captureSettled(holder);
      await held;

      // Fila 1: o fechamento real (close toma a mesma trava em modo exclusive).
      let closeSettled = false;
      const closeOutcome = captureSettled(h.closeService.close(s.closeActor, period, {})).then((o) => {
        closeSettled = true;
        return o;
      });
      await waitForOwnAdvisoryWaiters(h.client, { applicationName, lockKey, minWaiters: 1, label: "fechamento na fila da trava de período" });

      // Fila 2: o escritor real (create toma a trava em modo shared via assertPeriodOpenShared).
      let writerSettled = false;
      const writerOutcome = captureSettled(h.entryService.create(s.actor, { account_id: s.accountId, direction: "out", amount: 12.5, payment_method: "cash" })).then((o) => {
        writerSettled = true;
        return o;
      });
      await waitForOwnAdvisoryWaiters(h.client, { applicationName, lockKey, minWaiters: 2, label: "escritor na fila da trava de período" });

      // Enquanto o holder existe, NENHUM dos dois liquidou — a fila é real, não um acaso de agenda.
      assert.equal(closeSettled, false, "o fechamento commitou com a trava de período presa");
      assert.equal(writerSettled, false, "o escritor passou com a trava de período presa");

      releaseHold();
      expectAllFulfilled([await holderOutcome], "holder da trava de período");

      // Ordem FIFO da fila de lock: o close (1º) ganha, commita o período fechado; o writer (2º)
      // acorda, re-lê o estado REAL e morre no chokepoint R5.
      const closeResult = await closeOutcome;
      expectAllFulfilled([closeResult], "fechamento do período");
      const writerResult = await writerOutcome;
      assert.equal(writerResult.status, "rejected", "o escritor deveria ter sido barrado pelo período fechado");
      const closedReason = (writerResult as { reason: { reason?: string; statusCode?: number } }).reason;
      assert.equal(closedReason.reason, "period_closed");
      assert.equal(closedReason.statusCode, 422);

      // Nada sobreviveu na competência fechada; a linha de fechamento existe.
      const survivors = await h.client.financialEntry.count({ where: { tenant_id: s.tenantId, competencia: period } });
      assert.equal(survivors, 0, "lançamento do perdedor sobreviveu ao fechamento");
      const closeRow = await h.client.financialPeriodClose.findFirst({ where: { tenant_id: s.tenantId, period } });
      assert.ok(closeRow, "fechamento não gravou a linha do período");
    } finally {
      await teardown(h);
    }
  });

  test("T25-db (R8): falha injetada DENTRO da UoW após o reconcile → nada é gravado; a linha fica intacta e o reconcile real seguinte passa", async () => {
    const h = await bootstrap(connection);
    try {
      const s = await seed(h, "t25");
      const entry = await h.entryService.create(s.actor, { account_id: s.accountId, direction: "in", amount: 42, payment_method: "cash" });

      // Service com UoW sabotada: o trabalho roda inteiro e a transação ABORTA antes do commit.
      const failing = new h.entries.FinancialEntryService(h.entryRepository, h.periodCloseRepository, h.accountReader, h.titles.createDefaultFinancialTitleService, async (): Promise<FinancialUnitOfWork> => ({
        run: (tenantId, work) => h.realUow.run(tenantId, async (ctx) => {
          await work(ctx);
          throw new Error("falha-injetada-T25");
        }),
      }));
      await assert.rejects(
        () => failing.reconcile(s.actor, entry.id, { reconciled: true, expected_reconciled: false, expected_reconciled_at: null }),
        (e: unknown) => e instanceof Error && e.message === "falha-injetada-T25",
      );

      // R8: a transação reverteu inteira — nenhum carimbo de conciliação vazou para a tupla.
      const untouched = await h.client.financialEntry.findUniqueOrThrow({ where: { id: entry.id } });
      assert.equal(untouched.reconciled, false, "erro gravou reconciled");
      assert.equal(untouched.reconciled_by, null, "erro gravou ator");
      assert.equal(untouched.reconciled_at, null, "erro gravou carimbo");
      assert.equal(untouched.reconciliation_ref, null, "erro gravou referência");
      assert.equal(untouched.divergence_type, null, "erro gravou ressalva");

      // E a linha continua utilizável: o reconcile real, com o estado lido correto, passa.
      const done = await h.entryService.reconcile(s.actor, entry.id, { reconciled: true, reconciliation_ref: "ref-t25", expected_reconciled: false, expected_reconciled_at: null });
      assert.equal(done.reconciled, true);
      const final = await h.client.financialEntry.findUniqueOrThrow({ where: { id: entry.id } });
      assert.equal(final.reconciled, true);
      assert.equal(final.reconciliation_ref, "ref-t25");
    } finally {
      await teardown(h);
    }
  });
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;

async function bootstrap(connection: string) {
  const [{ createPgAdapter }, { PrismaClient }, { env }, { withTenantRls, setTenantRlsContext }, entries, titles, prismaEntries, prismaTitles, { createPrismaFinancialUnitOfWork }, { acquirePeriodLockExclusive }, { FinancialPeriodCloseService }, { PrismaFinancialPeriodCloseStore }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("@prisma/client"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-entries/index.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-entries/financial-entry-prisma.repository.js"),
    import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
    import("../src/modules/financial-uow/financial-uow-prisma.js"),
    import("../src/database/financial-period-lock.js"),
    import("../src/modules/financial-period-closes/financial-period-close.service.js"),
    import("../src/modules/financial-period-closes/financial-period-close-prisma.repository.js"),
  ]);
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  const client = new PrismaClient({ adapter: createPgAdapter(connection), transactionOptions: { maxWait: 10_000, timeout: 30_000 } });
  await assertApplicationNamePropagated(client, applicationName);
  return {
    client,
    withTenantRls,
    setTenantRlsContext,
    acquirePeriodLockExclusive,
    deriveCompetencia: titles.deriveCompetencia,
    entries,
    titles,
    entryRepository: await prismaEntries.createPrismaFinancialEntryRepository(),
    accountReader: await prismaEntries.createPrismaAccountReader(),
    periodCloseRepository: await prismaTitles.createPrismaFinancialPeriodCloseRepository(),
    realUow: await createPrismaFinancialUnitOfWork(),
    entryService: await entries.createDefaultFinancialEntryService(),
    closeService: new FinancialPeriodCloseService(new PrismaFinancialPeriodCloseStore(client)),
    tenantIds: [] as string[],
  };
}

async function seed(h: Harness, tag: string) {
  const mark = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const tenant = await h.client.tenant.create({ data: { name: `M0404 ${mark}`, slug: `m0404-${mark}` } });
  h.tenantIds.push(tenant.id);
  const user = await h.withTenantRls(h.client, tenant.id, (tx) => tx.user.create({ data: { tenant_id: tenant.id, name: "Financeiro M04", email: `${mark}@example.com` } }));
  await concederOrganizacao(h.client, tenant.id, user.id); // B-J4: dinheiro sem pátio só para quem vê a organização inteira
  const account = await h.withTenantRls(h.client, tenant.id, (tx) => tx.financialAccount.create({ data: { tenant_id: tenant.id, name: `Conta ${mark}`, kind: "cash", currency: "BRL", is_active: true } }));
  const perms = ["financial_entries:read", "financial_entries:create", "financial_entries:update"] as const;
  return {
    tenantId: tenant.id,
    accountId: account.id,
    actor: { tenantId: tenant.id, userId: user.id, roles: ["finance" as const], permissions: [...perms] },
    admin: { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin" as const], permissions: [...perms, "financial_entries:unreconcile" as const] },
    closeActor: { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin" as const], permissions: ["financial_period:read" as const, "financial_period:close" as const] },
  };
}

async function teardown(h: Harness): Promise<void> {
  try {
    for (const tenantId of h.tenantIds) {
      await h.client.$executeRawUnsafe("delete from financial_entries where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from financial_period_closes where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from tenant_settings where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from audit_logs where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from user_access_scopes where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from users where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
    }
  } finally {
    await h.client.$disconnect();
  }
}
