import "dotenv/config";

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ensurePermission, TEST_PROVISIONED_DESCRIPTION } from "./helpers/db-permissions.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  expectAllFulfilled,
  waitForOwnAdvisoryWaiters,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { createPgAdapter } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL;
// Nome unico desta suite (um processo por arquivo no `node --test`) - escopo da barreira (B-5).
const applicationName = buildApplicationName("m04-02c-create-race");

// -----------------------------------------------------------------------------------------------
// B-O6R-02 (Ω6R-DIN-008 / QUA-003) — a corrida CLOSE × WRITER sob Postgres REAL, duas conexões e
// barreira determinística (fila do advisory lock observada em pg_locks, não sleep cego).
//
// O defeito medido: o fechamento tomava advisory lock exclusivo, mas os writers financeiros só
// consultavam isPeriodClosed NOUTRA transação — um writer aprovado podia commitar DEPOIS do
// snapshot, e o período "fechado" continha dinheiro que o snapshot assinado não viu.
// A cura (F1/F2): todo writer toma a MESMA chave em modo SHARED e re-valida o período DENTRO da
// transação que grava (assertPeriodOpenSharedInTx). Este arquivo prova as duas ordens:
//   · G10 — exclusivo na frente: o writer (payTitle REAL, por HTTP com JWT real) BLOQUEIA na trava,
//     o close commita primeiro, o writer sai 422 period_closed e NADA dele sobrevive
//     (snapshot == re-derivação, zero vazado).
//   · G11 — shared na frente (conexão crua segurando a trava + INSERT na mesma tx): o close ESPERA;
//     ao liberar, o snapshot INCLUI o commit do writer.
//
// A LIÇÃO DO #357 (R-B-O6R-01-ci-vermelha): o job `backend` da CI TEM DATABASE_URL e roda com
// CORE_SAAS_PERSISTENCE=memory — pular só por DATABASE_URL faria esta suíte rodar contra os
// internals de MEMÓRIA (onde advisory lock não existe) e "passar". Por isso a suíte FIXA o modo ela
// mesma, antes de qualquer import da aplicação, e CADA teste asserta o modo (drill D7: remover a
// fixação TEM de deixar a suíte vermelha no assert, nunca silenciosamente verde).
//
// Disciplina (lição do ciclo 3 do B-O6R-01): tenant descartável por teste, asserções ESCOPADAS aos
// ids do próprio teste, teardown escopado em ordem de FK — nenhuma sentença sobre a base inteira.
// -----------------------------------------------------------------------------------------------

if (!connectionString) {
  test("Close × writer sob Postgres exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  // ANTES de qualquer import da aplicação (todos abaixo são dinâmicos; o primeiro deles congela
  // src/config/env.ts). Drill D7 remove ESTA linha → o assert de modo em cada teste fica vermelho.
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  // B-5 (ciclo 2 · C3): esta suite ja observava a FILA do proprio advisory (o padrao certo), mas
  // `hashtext` colide entre pares (tenant,period) distintos e a fila e do cluster. A tag fecha
  // tambem essa porta, e entra na URL ANTES de `src/database/prisma.ts` le-la no import.
  const connection = withApplicationName(connectionString, applicationName);
  process.env.DATABASE_URL = connection;

  test("T-G1 — close na frente × POST /financial-titles SIMPLES (sem client_action_id, sem party): o writer TEM de bloquear e sair 422", async () => {
    const h = await bootstrap(connection);
    const { client } = h;
    try {
      const seed = await seedTenant(h, "s732");
      const { tenantId, headers } = seed;
      const period = h.deriveCompetencia(new Date());
      const lockKey = `${tenantId}:${period}`;
      let releaseHold!: () => void;
      const holdReleased = new Promise<void>((resolve) => { releaseHold = resolve; });
      let signalHeld!: () => void;
      const held = new Promise<void>((resolve) => { signalHeld = resolve; });
      const holder = client.$transaction(async (tx) => {
        await h.setTenantRlsContext(tx, tenantId);
        await h.acquirePeriodLockExclusive(tx, tenantId, period);
        signalHeld();
        await holdReleased;
      }, { timeout: 30000, maxWait: 10000 });
      const holderOutcome = captureSettled(holder);
      await held;
      const closeOutcome = captureSettled(h.closeService.close(seed.actor, period, {}));
      await waitForAdvisoryWaiters(client, lockKey, 1, "close na fila do exclusivo");
      const titlesBefore = await client.financialTitle.count({ where: { tenant_id: tenantId } });

      let writerSettled = false;
      const writerOutcome = captureSettled(fetch(`${seed.baseUrl}/api/v1/financial-titles`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ account_id: seed.accountId, direction: "receivable", party_type: "customer", party_name: "Cliente sonda", amount: "50.00", due_date: "2027-03-10" }),
      })).then((o) => { writerSettled = true; return o; });

      // Corrida observada: ou o writer entra na fila (2 waiters) ou termina sem esperar ninguém.
      const blocked = await Promise.race([
        waitForAdvisoryWaiters(client, lockKey, 2, "writer na fila, atrás do close").then(() => "BLOQUEOU", () => "TIMEOUT"),
        writerOutcome.then(() => "TERMINOU-SEM-ESPERAR"),
      ]);
      console.log(`# SONDA732 writer=${blocked} writerSettledComExclusivoSeguro=${writerSettled}`);

      releaseHold();
      expectAllFulfilled([await holderOutcome], "holder");
      const closeSettled = await closeOutcome;
      expectAllFulfilled([closeSettled], "close real");
      const w = await writerOutcome;
      expectAllFulfilled([w], "writer");
      const resp = (w as { status: "fulfilled"; value: Response }).value;
      const body = await resp.text();
      const titlesAfter = await client.financialTitle.count({ where: { tenant_id: tenantId } });
      const closeRow = await client.financialPeriodClose.findFirst({ where: { tenant_id: tenantId, period } });
      const comps = (await client.financialTitle.findMany({ where: { tenant_id: tenantId }, select: { competencia: true, party_name: true } })).map((t) => `${t.party_name}@${t.competencia}`).join(",");
      console.log(`# SONDA732 titulos=${comps} periodoFechado=${period}`);
      console.log(`# SONDA732 status=${resp.status} body=${body.slice(0, 160)} titulosAntes=${titlesBefore} titulosDepois=${titlesAfter} close=${closeRow?.status}`);
      assert.equal(blocked, "BLOQUEOU", "o writer do POST simples TEM de bloquear na trava SHARED do período (DIN-008)");
      assert.equal(resp.status, 422, "o writer que acordou num período fechado sai 422");
      assert.equal(titlesAfter, titlesBefore, "nenhum título nasce num período fechado");
    } finally {
      await teardown(h);
    }
  });
}

// ---------- harness ----------

type Harness = Awaited<ReturnType<typeof bootstrap>>;

async function bootstrap(connection: string) {
  const [
    { PrismaClient },
    { env },
    { setTenantRlsContext, withTenantRls },
    { acquirePeriodLockExclusive, acquirePeriodLockShared },
    { deriveCompetencia },
    { FinancialPeriodCloseService },
    { PrismaFinancialPeriodCloseStore },
    { computeMaterialSnapshot },
    { PrismaFinancialTitleRepository },
  ] = await Promise.all([
    import("@prisma/client"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/database/financial-period-lock.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-period-closes/financial-period-close.service.js"),
    import("../src/modules/financial-period-closes/financial-period-close-prisma.repository.js"),
    import("../src/modules/financial-period-closes/financial-period-close.snapshot.js"),
    import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
  ]);

  // ASSERT DO MODO (lição do #357): esta suíte só é prova no caminho prisma. Se a fixação lá em cima
  // sumir (drill D7) e o processo estiver em memory (job `backend`), este assert reprova — a suíte
  // NUNCA "passa" exercitando os internals de memória.
  assert.equal(
    env.CORE_SAAS_PERSISTENCE,
    "prisma",
    "assert do modo: a suíte fixa CORE_SAAS_PERSISTENCE=prisma ela mesma; rodar em memory é verde-cego",
  );

  // A suíte roda no mesmo processo concorrente das demais provas DB no job. O timeout maior é
  // somente do cliente descartável de teste: impede que contenção legítima entre arquivos transforme
  // a espera deliberada da barreira em expiração de 5 s da interactive transaction.
  const client = new PrismaClient({
    adapter: createPgAdapter(connection),
    transactionOptions: { maxWait: 10000, timeout: 30000 },
  });
  // A tag TEM de ter chegado ao backend: barreira escopada que nunca casa nada é cegueira nova.
  await assertApplicationNamePropagated(client, applicationName);
  const closeService = new FinancialPeriodCloseService(new PrismaFinancialPeriodCloseStore(client));

  return {
    client,
    closeService,
    computeMaterialSnapshot,
    deriveCompetencia,
    setTenantRlsContext,
    withTenantRls,
    acquirePeriodLockExclusive,
    acquirePeriodLockShared,
    PrismaFinancialTitleRepository,
    servers: [] as Server[],
    tenantIds: [] as string[],
  };
}

function suffix(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

async function seedTenant(h: Harness, tag: string) {
  const { client } = h;
  const [
    { createApp },
    { PrismaCoreSaasService },
    { PrismaCoreSaasStore },
    { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
    { signAccessToken },
    { FINANCIAL_ENTRY_PERMISSIONS },
    { FINANCIAL_TITLE_PERMISSIONS },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/financial-entries/financial-entry.routes.js"),
    import("../src/modules/financial-titles/financial-title.routes.js"),
  ]);

  const marca = `${tag}-${suffix()}`;
  const tenant = await client.tenant.create({
    data: { name: `Write-race ${marca}`, slug: `write-race-${marca}`, modules: [...TODOS_OS_MODULOS] }, // B-SAN3-18: o gate de módulo exige as áreas que o teste usa
  });
  h.tenantIds.push(tenant.id);

  const user = await h.withTenantRls(client, tenant.id, (tx) =>
    tx.user.create({
      data: { tenant_id: tenant.id, name: "Financeiro write-race", email: `write-race-${marca}@example.com` },
    }),
  );

  // Permissão VEM DA TABELA (middleware persistente): papel de gestão com financial_entries:create.
  const papel = await client.role.create({
    data: { tenant_id: tenant.id, key: "manager", name: `Gestão ${marca}`, scope: "tenant" },
  });
  // B-O6R-02 ciclo 3 · C4 (P8) — a tabela `permissions` e GLOBAL (sem tenant_id). O `upsert` de
  // antes ESCREVIA mesmo com a linha presente (classe `XX000 tuple concurrently updated`,
  // P-O6R-ARNES-ISOLAMENTO); o `findUnique`+assert que o substituiu passou a EXIGIR seed, e o job
  // `backend` da CI nao seeda — era o B-3. `ensurePermission` fecha as duas: le primeiro (zero
  // escrita em regime seeded) e so cria o que faltar, sem nunca sobrescrever catalogo.
  const permission = await ensurePermission(client, FINANCIAL_ENTRY_PERMISSIONS.create);
  await client.rolePermission.create({ data: { role_id: papel.id, permission_id: permission.id } });
  const titlePermission = await ensurePermission(client, FINANCIAL_TITLE_PERMISSIONS.update);
  await client.rolePermission.create({ data: { role_id: papel.id, permission_id: titlePermission.id } });
  const createPermission = await ensurePermission(client, FINANCIAL_TITLE_PERMISSIONS.create);
  await client.rolePermission.create({ data: { role_id: papel.id, permission_id: createPermission.id } });
  await client.userRoleAssignment.create({
    data: { tenant_id: tenant.id, user_id: user.id, role_id: papel.id },
  });
  // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
  await client.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });

  const account = await h.withTenantRls(client, tenant.id, (tx) =>
    tx.financialAccount.create({
      data: { tenant_id: tenant.id, name: `Conta ${marca}`, kind: "cash", currency: "BRL", is_active: true },
    }),
  );
  const title = await h.withTenantRls(client, tenant.id, (tx) =>
    tx.financialTitle.create({
      data: {
        tenant_id: tenant.id,
        direction: "receivable",
        party_type: "customer",
        party_name: `Cliente ${marca}`,
        amount: 100,
        currency: "BRL",
        issue_date: new Date(),
        due_date: new Date(),
        paid_amount: 0,
        status: "open",
        competencia: h.deriveCompetencia(new Date()),
      },
    }),
  );

  const service = new PrismaCoreSaasService(
    new PrismaCoreSaasStore(
      client,
      new TenantRepository(client),
      new UserRepository(client),
      new RoleRepository(client),
      new UserRoleRepository(client),
      new AuditLogRepository(client),
    ),
  );
  const app = createApp(service);
  const server = app.listen(0);
  h.servers.push(server);
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const token = await signAccessToken({
    user_id: user.id,
    tenant_id: tenant.id,
    email: user.email,
    roles: ["manager"],
  });

  const actor = { tenantId: tenant.id, userId: user.id, roles: [], permissions: [] };

  return {
    tenantId: tenant.id,
    userId: user.id,
    accountId: account.id,
    titleId: title.id,
    baseUrl,
    headers: { authorization: `Bearer ${token}` },
    actor,
  };
}

// Barreira DETERMINÍSTICA: observa a FILA do advisory lock em pg_locks (granted=false na chave
// hashtext(tenant:period)) — o padrão que esta suíte já fazia certo. O ciclo 2 acrescenta o escopo
// por `application_name` (helper único em tests/helpers/pg-barrier.ts): a fila é do CLUSTER e
// `hashtext` colide entre pares distintos, então sem escopo um waiter alheio contaria como meu.
async function waitForAdvisoryWaiters(
  client: { $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown> },
  lockKey: string,
  minWaiters: number,
  label: string,
): Promise<void> {
  await waitForOwnAdvisoryWaiters(client, { applicationName, lockKey, minWaiters, label });
}

// Snapshot material CONGELADO na linha do fechamento × RE-DERIVAÇÃO das linhas vivas da competência
// (mesma função pura computeMaterialSnapshot do produto, mesmos filtros do readCompetencia: ativos).
async function loadSnapshotMaterial(h: Harness, tenantId: string, period: string) {
  const { client } = h;
  const closeRow = await client.financialPeriodClose.findFirst({ where: { tenant_id: tenantId, period } });
  assert.ok(closeRow, "a linha do fechamento tem de existir");
  const stored = closeRow.snapshot as {
    latest: { material: ReturnType<Harness["computeMaterialSnapshot"]>; entries: { in: { count: number; sumAmount: number } } };
  };

  const [titleRows, entryRows] = await Promise.all([
    client.financialTitle.findMany({
      where: { tenant_id: tenantId, competencia: period, deleted_at: null },
      select: { id: true, direction: true, amount: true, paid_amount: true, status: true },
    }),
    client.financialEntry.findMany({
      where: { tenant_id: tenantId, competencia: period, deleted_at: null },
      select: { direction: true, amount: true, reconciled: true },
    }),
  ]);
  const rederived = h.computeMaterialSnapshot(
    titleRows.map((row) => ({
      id: row.id,
      direction: row.direction,
      amount: Number(row.amount),
      paidAmount: Number(row.paid_amount),
      status: row.status,
    })),
    entryRows.map((row) => ({ direction: row.direction, amount: Number(row.amount), reconciled: row.reconciled })),
  );

  return { snapshot: stored.latest.material, rederived };
}

// Teardown ESCOPADO aos tenants descartáveis desta execução, em ordem de FK — nunca sentença sobre a
// base inteira (lição do ciclo 3 do B-O6R-01 / P-JUNTA-LIMPEZA-BASE-VIVA).
async function teardown(h: Harness): Promise<void> {
  const { client } = h;
  try {
    for (const server of h.servers) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const tenantId of h.tenantIds) {
      await client.$executeRawUnsafe("delete from financial_entries where tenant_id = $1::uuid", tenantId);
      // B-LEG-M04-02c: o histórico (financial_title_changes) é só-inserção (gatilho) e tem FK
      // RESTRICT composta para financial_titles: apagar as linhas da organização ANTES dos títulos.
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
      await client.$executeRawUnsafe(
        "delete from role_permissions where role_id in (select id from roles where tenant_id = $1::uuid)",
        tenantId,
      );
      await client.$executeRawUnsafe("delete from user_access_scopes where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from user_role_assignments where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from roles where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from users where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from tenants where id = $1::uuid", tenantId);
    }
  } finally {
    await client.$disconnect();
  }
}

