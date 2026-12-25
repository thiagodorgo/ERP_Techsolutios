import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;

// -----------------------------------------------------------------------------------------------
// B-LEG-M04-03c (R6) — repetição ESTREITA da baixa sob Postgres 16 REAL. Prova pela ROTA/serviço que:
//   · R6.3 — mesmo ator, mesma ação → 409 duplicate_payment com o details allowlistado (replayed/
//     reversed/entry), UM lançamento, paid_amount aplicado UMA vez;
//   · R6.4/R6.5 — outra colisão (outro ator, outro valor, legado sem created_by) → 409
//     client_action_conflict OPACO; nada gravado;
//   · R6.6 — a mesma chave em OUTRO título e em OUTRA organização grava; o replay do 2º título volta
//     o lançamento do 2º título (o filtro por título do leitor é essencial — M22);
//   · R6.1/A13 — o índice financial_entries_title_client_action_active_key tem a definição da main
//     (nome + indexdef inteiro) e não nasceu outro índice único com client_action_id;
//   · papel NOSUPERUSER NOBYPASSRLS — a RLS está ativa e o leitor da chave nunca atravessa organização.
//
// Disciplina (P-JUNTA-LIMPEZA-BASE-VIVA): tenant descartável por teste, asserções ESCOPADAS aos ids do
// próprio teste, teardown em ordem de FK — nenhuma sentença sobre a base inteira. A suíte FIXA o modo
// prisma ela mesma ANTES de importar a aplicação (lição do #357) e o bootstrap ASSERTA o modo.
// -----------------------------------------------------------------------------------------------

const EXPECTED_INDEXDEF =
  "CREATE UNIQUE INDEX financial_entries_title_client_action_active_key ON public.financial_entries USING btree (tenant_id, title_id, client_action_id) WHERE ((client_action_id IS NOT NULL) AND (deleted_at IS NULL))";

if (!connectionString) {
  test("replay no Postgres exige DATABASE_URL e um banco migrado", {
    skip: "Defina DATABASE_URL, suba o PostgreSQL e rode as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("T11: replay no Postgres — mesmo ator/ação volta duplicate_payment com details; outras colisões viram client_action_conflict opaco; contagens e paid_amount intactos", async () => {
    const h = await bootstrap(connectionString);
    const { client } = h;
    try {
      const seed = await seedTenant(h, "t11-replay");
      const { tenantId, accountId, titleId } = seed;
      const cid = randomUUID();
      const body = { account_id: accountId, amount: 40, payment_method: "pix", client_action_id: cid };

      const first = await h.entryService.payTitle(seed.actor, titleId, body);
      assert.equal(first.titleId, titleId);

      // R6.3 — replay verdadeiro: 409 duplicate_payment COM details, entry = o lançamento vencedor.
      const replay = await rejection(() => h.entryService.payTitle(seed.actor, titleId, body));
      assert.equal(replay.statusCode, 409);
      assert.equal(replay.reason, "duplicate_payment");
      assert.equal(replay.details?.replayed, true);
      assert.equal(replay.details?.reversed, false);
      assert.equal((replay.details?.entry as { id?: string })?.id, first.id, "details.entry é o lançamento vencedor");

      // R6.4 — outro ator, mesma chave → conflito OPACO (o 2º usuário REAL vê o título sem pátio e só então colide).
      const intruder = { ...seed.actor, userId: seed.intruderId };
      const otherActor = await rejection(() => h.entryService.payTitle(intruder, titleId, body));
      assert.equal(otherActor.statusCode, 409);
      assert.equal(otherActor.reason, "client_action_conflict");
      assert.equal(otherActor.details, undefined, "conflito não revela details");

      // R6.4 — mesmo ator, outro valor → conflito OPACO.
      const otherAmount = await rejection(() => h.entryService.payTitle(seed.actor, titleId, { ...body, amount: 41 }));
      assert.equal(otherAmount.reason, "client_action_conflict");
      assert.equal(otherAmount.details, undefined);

      // Contagens e dinheiro INTACTOS: uma só escrita, um só incremento.
      assert.equal(await client.financialEntry.count({ where: { tenant_id: tenantId } }), 1, "um lançamento só");
      const title = await client.financialTitle.findFirst({ where: { tenant_id: tenantId, id: titleId } });
      assert.equal(Number(title?.paid_amount), 40, "paid_amount aplicado uma vez");
    } finally {
      await teardown(h);
    }
  });

  test("T11: lançamento legado com created_by NULO inserido direto é conflito opaco (não replay)", async () => {
    const h = await bootstrap(connectionString);
    const { client } = h;
    try {
      const seed = await seedTenant(h, "t11-legacy");
      const { tenantId, accountId, titleId } = seed;
      const cid = randomUUID();
      const occurredAt = new Date();
      // Legado: lançamento ativo que detém a chave, SEM created_by (clientes antigos, R6.4).
      await h.withTenantRls(client, tenantId, (tx: any) =>
        new h.PrismaFinancialEntryRepository(tx).create({
          tenantId,
          accountId,
          titleId,
          direction: "in",
          amount: 40,
          currency: "BRL",
          paymentMethod: "pix",
          occurredAt,
          competencia: h.deriveCompetencia(occurredAt),
          clientActionId: cid,
          // createdBy omitido → created_by NULL
        }),
      );

      const conflict = await rejection(() =>
        h.entryService.payTitle(seed.actor, titleId, { account_id: accountId, amount: 40, payment_method: "pix", client_action_id: cid }),
      );
      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.reason, "client_action_conflict", "legado sem created_by nunca é replay");
      assert.equal(conflict.details, undefined);
      assert.equal(await client.financialEntry.count({ where: { tenant_id: tenantId } }), 1, "nada gravado na colisão");
    } finally {
      await teardown(h);
    }
  });

  test("T11: R6.6 — a mesma chave em outro título e em outra organização grava; o replay do 2º título volta o lançamento do 2º título", async () => {
    const h = await bootstrap(connectionString);
    const { client } = h;
    try {
      const orgA = await seedTenant(h, "t11-r66-a");
      const titleB = await extraTitle(h, orgA, "t11-r66-a-b");
      const cid = randomUUID();
      const money = { account_id: orgA.accountId, amount: 40, payment_method: "pix" as const };

      // E1 — titleA (inserido primeiro).
      const e1 = await h.entryService.payTitle(orgA.actor, orgA.titleId, { ...money, client_action_id: cid });
      // R6.6 — a MESMA chave em OUTRO título grava.
      const e2 = await h.entryService.payTitle(orgA.actor, titleB.id, { ...money, client_action_id: cid });
      assert.notEqual(e1.id, e2.id, "mesma chave em outro título grava (R6.6)");

      // Replay do 2º título: o detentor relido TEM de ser o lançamento do 2º título. Sem o filtro por
      // título (M22) o leitor devolveria o 1º lançamento e a classificação viraria conflito.
      const replayB = await rejection(() => h.entryService.payTitle(orgA.actor, titleB.id, { ...money, client_action_id: cid }));
      assert.equal(replayB.reason, "duplicate_payment");
      assert.equal((replayB.details?.entry as { id?: string })?.id, e2.id, "o detentor é o lançamento do 2º título, não do 1º");

      // R6.6 — a mesma chave em OUTRA organização grava (nunca atravessa organização).
      const orgB = await seedTenant(h, "t11-r66-b");
      const otherOrg = await h.entryService.payTitle(orgB.actor, orgB.titleId, {
        account_id: orgB.accountId,
        amount: 40,
        payment_method: "pix",
        client_action_id: cid,
      });
      assert.equal(otherOrg.titleId, orgB.titleId, "mesma chave em outra organização grava (R6.6)");
      assert.equal(await client.financialEntry.count({ where: { tenant_id: orgB.tenantId } }), 1);
    } finally {
      await teardown(h);
    }
  });

  test("T11: R6.1/A13 — índice de repetição por nome e texto inteiro; únicos com client_action_id só as duas travas declaradas", async () => {
    const h = await bootstrap(connectionString);
    try {
      const rows = (await h.client.$queryRawUnsafe(
        "select indexname, indexdef from pg_indexes where tablename = 'financial_entries' and indexname = 'financial_entries_title_client_action_active_key'",
      )) as Array<{ indexname: string; indexdef: string }>;
      assert.equal(rows.length, 1, "o índice de repetição existe por NOME");
      assert.equal(rows[0]!.indexdef, EXPECTED_INDEXDEF, "o indexdef INTEIRO é o da main (R6.1 não troca a trava)");

      const uniques = (await h.client.$queryRawUnsafe(
        "select indexname from pg_indexes where tablename = 'financial_entries' and indexdef ilike '%unique%' and indexdef ilike '%client_action_id%' order by indexname",
      )) as Array<{ indexname: string }>;
      assert.deepEqual(
        uniques.map((row) => row.indexname),
        ["financial_entries_avulso_client_action_active_key", "financial_entries_title_client_action_active_key"],
        "índices únicos com client_action_id: só a trava do título e a trava do avulso (B-GRV-AVULSO-REENVIO)",
      );
    } finally {
      await h.client.$disconnect();
    }
  });

  test("T11: papel NOSUPERUSER NOBYPASSRLS — a RLS está ativa e o leitor da chave nunca atravessa organização", async () => {
    const h = await bootstrap(connectionString);
    const { client } = h;
    let role: EphemeralRole | undefined;
    try {
      const orgA = await seedTenant(h, "t11-rls-a");
      const orgB = await seedTenant(h, "t11-rls-b");
      const cid = randomUUID();
      const money = { amount: 40, payment_method: "pix" as const };
      await h.entryService.payTitle(orgA.actor, orgA.titleId, { ...money, account_id: orgA.accountId, client_action_id: cid });
      await h.entryService.payTitle(orgB.actor, orgB.titleId, { ...money, account_id: orgB.accountId, client_action_id: cid });

      role = await createEphemeralRole(client, connectionString!);
      const flags = (await client.$queryRaw`select rolsuper, rolbypassrls from pg_roles where rolname = ${role.roleName}`) as Array<{
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>;
      assert.equal(flags[0]!.rolsuper, false, "papel NOSUPERUSER");
      assert.equal(flags[0]!.rolbypassrls, false, "papel NOBYPASSRLS — a RLS decide");

      // Sob o papel sem bypass, o leitor de replay (por organização) só enxerga a própria organização.
      const readerA = new h.RlsPrismaFinancialEntryRepository(role.client);
      const ownA = await readerA.findActiveEntryByTitleAndClientActionId(orgA.tenantId, orgA.titleId, cid);
      assert.ok(ownA, "a organização A vê o detentor da própria chave");
      assert.equal(ownA?.tenantId, orgA.tenantId);

      // Sob o contexto RLS de A, nenhuma linha de B aparece (RLS, não só o filtro por tenant).
      const leaked = (await h.withTenantRls(role.client, orgA.tenantId, (tx: any) =>
        tx.$queryRawUnsafe("select count(*)::int as n from financial_entries where tenant_id = $1::uuid", orgB.tenantId),
      )) as Array<{ n: number }>;
      assert.equal(leaked[0]!.n, 0, "a organização A não enxerga lançamento de B sob RLS");
    } finally {
      if (role) await role.drop();
      await teardown(h);
    }
  });
}

// ---------- harness ----------

type Harness = Awaited<ReturnType<typeof bootstrap>>;

async function bootstrap(connection: string) {
  const [
    { createPrismaClient },
    { env },
    { setTenantRlsContext, withTenantRls },
    { deriveCompetencia },
    { PrismaFinancialEntryRepository, RlsPrismaFinancialEntryRepository },
    { createDefaultFinancialEntryService },
  ] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-entries/financial-entry-prisma.repository.js"),
    import("../src/modules/financial-entries/financial-entry.service.js"),
  ]);

  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma", "assert do modo: a suíte fixa prisma ela mesma; rodar em memory é verde-cego");

  const client = createPrismaClient(connection);
  const entryService = await createDefaultFinancialEntryService();

  return {
    client,
    entryService,
    deriveCompetencia,
    setTenantRlsContext,
    withTenantRls,
    PrismaFinancialEntryRepository,
    RlsPrismaFinancialEntryRepository,
    tenantIds: [] as string[],
  };
}

function suffix(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

async function seedTenant(h: Harness, tag: string) {
  const { client } = h;
  const marca = `${tag}-${suffix()}`;
  const tenant = await client.tenant.create({ data: { name: `Replay ${marca}`, slug: `replay-${marca}` } });
  h.tenantIds.push(tenant.id);
  const user = await h.withTenantRls(client, tenant.id, (tx: any) =>
    tx.user.create({ data: { tenant_id: tenant.id, name: "Financeiro replay", email: `replay-${marca}@example.com` } }),
  );
  await concederOrganizacao(client, tenant.id, user.id); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
  // B-SEG-FINANCEIRO-PATIO: o "outro ator" do R6.4 é um 2º usuário REAL do tenant (título sem pátio é de quem vê
  // a organização inteira; um userId inexistente caía no 404 do alcance vazio antes do replay 409).
  const intruder = await h.withTenantRls(client, tenant.id, (tx: any) =>
    tx.user.create({ data: { tenant_id: tenant.id, name: "Outro replay", email: `replay2-${marca}@example.com` } }),
  );
  await concederOrganizacao(client, tenant.id, intruder.id);
  const account = await h.withTenantRls(client, tenant.id, (tx: any) =>
    tx.financialAccount.create({ data: { tenant_id: tenant.id, name: `Conta ${marca}`, kind: "cash", currency: "BRL", is_active: true } }),
  );
  const title = await createTitleRow(h, tenant.id, marca);
  return {
    tenantId: tenant.id,
    userId: user.id,
    intruderId: intruder.id,
    accountId: account.id,
    titleId: title.id,
    actor: { tenantId: tenant.id, userId: user.id, roles: [], permissions: ["financial_receivables:read" as const] },
  };
}

async function extraTitle(h: Harness, org: { tenantId: string }, tag: string) {
  return createTitleRow(h, org.tenantId, `${tag}-${suffix()}`);
}

async function createTitleRow(h: Harness, tenantId: string, marca: string) {
  return h.withTenantRls(h.client, tenantId, (tx: any) =>
    tx.financialTitle.create({
      data: {
        tenant_id: tenantId,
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
}

type DomainRejection = { statusCode?: number; reason?: string; details?: Record<string, unknown> };

async function rejection(run: () => Promise<unknown>): Promise<DomainRejection> {
  try {
    await run();
  } catch (error) {
    return error as DomainRejection;
  }
  throw new assert.AssertionError({ message: "esperava rejeição e a chamada resolveu" });
}

// Teardown ESCOPADO aos tenants descartáveis desta execução, em ordem de FK.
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
