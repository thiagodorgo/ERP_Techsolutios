import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M13-08 fatia 08a (T-08A-02) — o resumo por MEIO DE PAGAMENTO somado em SQL/Prisma contra o PostgreSQL REAL
// isola as organizações: duas organizações na mesma base veem só os SEUS lançamentos em `settledByPaymentMethod`, e
// sob papel NOSUPERUSER NOBYPASSRLS o repositório standalone (`RlsPrismaFinancialSummaryRepository`) vê os mesmos
// dados do superusuário com o contexto de RLS, e viria VAZIO sem ele (mutação M02 = usar o cliente global no lugar da
// transação RLS). O resumo é read-only; a projeção acrescenta `payment_method: true` (M01) sem tocar baixa/títulos.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M13-08a resumo por meio (db) exige DATABASE_URL e banco migrado", { skip: "Defina DATABASE_URL e aplique as migrations." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  test("T-08A-02 (db): cada organização vê só os seus meios; soma por meio bate centavo a centavo", async () => {
    const h = await bootstrap();
    try {
      const a = await seed(h, "pm-a");
      const b = await seed(h, "pm-b");
      const nowIso = new Date().toISOString();
      await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 100.5, payment_method: "pix", occurred_at: nowIso });
      await h.entryService.create(a.actor, { account_id: a.account, direction: "out", amount: 20.25, payment_method: "pix", occurred_at: nowIso });
      await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 1000, payment_method: "cash", occurred_at: nowIso });
      await h.entryService.create(b.actor, { account_id: b.account, direction: "in", amount: 500, payment_method: "boleto", occurred_at: nowIso });

      const { RlsPrismaFinancialSummaryRepository } = await import("../src/modules/financial-summary/financial-summary-prisma.repository.js");
      const repo = new RlsPrismaFinancialSummaryRepository(h.client);
      const now = new Date();
      const summaryA = await repo.getSummary({ tenantId: a.tenantId, now });
      const summaryB = await repo.getSummary({ tenantId: b.tenantId, now });

      const pmOf = (summary: { settledByPaymentMethod: readonly { paymentMethod: string; inflow: number; outflow: number; net: number; entryCount: number }[] }, method: string) =>
        summary.settledByPaymentMethod.find((item) => item.paymentMethod === method);

      assert.deepEqual(pmOf(summaryA, "pix"), { paymentMethod: "pix", inflow: 100.5, outflow: 20.25, net: 80.25, entryCount: 2 });
      assert.deepEqual(pmOf(summaryA, "cash"), { paymentMethod: "cash", inflow: 1000, outflow: 0, net: 1000, entryCount: 1 });
      assert.deepEqual(pmOf(summaryA, "boleto"), { paymentMethod: "boleto", inflow: 0, outflow: 0, net: 0, entryCount: 0 }, "A não vê o boleto da organização B");

      assert.deepEqual(pmOf(summaryB, "boleto"), { paymentMethod: "boleto", inflow: 500, outflow: 0, net: 500, entryCount: 1 });
      assert.deepEqual(pmOf(summaryB, "pix"), { paymentMethod: "pix", inflow: 0, outflow: 0, net: 0, entryCount: 0 }, "B não vê o pix da organização A");
      assert.deepEqual(pmOf(summaryB, "cash"), { paymentMethod: "cash", inflow: 0, outflow: 0, net: 0, entryCount: 0 }, "B não vê o cash da organização A");
    } finally {
      await teardown(h);
    }
  });

  test("B-61 (db): a quitação estornada e o estorno não entram no mês, nos meios nem no retrato; o saldo bate", async () => {
    const h = await bootstrap();
    try {
      const a = await seed(h, "pm-par");
      const occurred_at = new Date().toISOString();
      const wrong = await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 100, payment_method: "pix", occurred_at });
      await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 400, payment_method: "pix", occurred_at });
      await h.entryService.reverse(a.actor, wrong.id, { reason: "Lançado errado" });
      const { RlsPrismaFinancialSummaryRepository } = await import("../src/modules/financial-summary/financial-summary-prisma.repository.js");
      const summary = await new RlsPrismaFinancialSummaryRepository(h.client).getSummary({ tenantId: a.tenantId, now: new Date() });
      assert.deepEqual([summary.settledThisMonth.inflow, summary.settledThisMonth.outflow, summary.cash.totalBalance], [400, 0, 400]);
      assert.deepEqual(summary.settledByPaymentMethod.find((item) => item.paymentMethod === "pix"), { paymentMethod: "pix", inflow: 400, outflow: 0, net: 400, entryCount: 1 });
      const { PrismaFinancialPeriodCloseStore } = await import("../src/modules/financial-period-closes/financial-period-close-prisma.repository.js");
      const { computeSnapshotBody } = await import("../src/modules/financial-period-closes/financial-period-close.snapshot.js");
      const period = h.deriveCompetencia(new Date());
      const rows = await new PrismaFinancialPeriodCloseStore(h.client).loadCompetencia(a.tenantId, period);
      const body = computeSnapshotBody(rows.titles, rows.entries, { period, computedAt: "", closedBy: null, forced: false, forcedReason: null });
      assert.deepEqual([body.entries.in.sumAmount, body.entries.out.sumAmount, body.material.entries.in.sumAmount], [400, 0, 500]);
    } finally {
      await teardown(h);
    }
  });

  test("T-08A-02 (db, papel SEM bypass): o resumo standalone sob RLS vê só os meios da organização; sem o contexto viria vazio", async (t) => {
    const h = await bootstrap();
    let role: { readonly roleName: string; readonly client: import("@prisma/client").PrismaClient; drop(): Promise<void> } | undefined;
    try {
      const caps = (await h.client.$queryRaw`SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolcreaterole: boolean }>;
      if (!caps[0]?.rolsuper && !caps[0]?.rolcreaterole) {
        t.skip("exige criar papel: a DATABASE_URL não tem rolsuper nem rolcreaterole");
        return;
      }
      const a = await seed(h, "pmbis-a");
      const b = await seed(h, "pmbis-b");
      const nowIso = new Date().toISOString();
      await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 11, payment_method: "pix", occurred_at: nowIso });
      await h.entryService.create(b.actor, { account_id: b.account, direction: "in", amount: 22, payment_method: "card", occurred_at: nowIso });

      const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
      role = await createEphemeralRole(h.client, process.env.DATABASE_URL!);
      const attrs = (await role.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(attrs[0], { rolsuper: false, rolbypassrls: false }, "o papel da prova não contorna a RLS");

      const { RlsPrismaFinancialSummaryRepository } = await import("../src/modules/financial-summary/financial-summary-prisma.repository.js");
      const underRole = new RlsPrismaFinancialSummaryRepository(role.client);
      const underSuper = new RlsPrismaFinancialSummaryRepository(h.client);
      const now = new Date();

      const pm = (list: readonly { paymentMethod: string; inflow: number; net: number; entryCount: number }[], method: string) => list.find((item) => item.paymentMethod === method);

      const roleA = await underRole.getSummary({ tenantId: a.tenantId, now });
      const superA = await underSuper.getSummary({ tenantId: a.tenantId, now });
      assert.deepEqual(roleA.settledByPaymentMethod, superA.settledByPaymentMethod, "papel sem bypass × superusuário (A): o contexto de RLS entrega o mesmo resultado");
      assert.deepEqual(pm(roleA.settledByPaymentMethod, "pix"), { paymentMethod: "pix", inflow: 11, outflow: 0, net: 11, entryCount: 1 });
      assert.deepEqual(pm(roleA.settledByPaymentMethod, "card"), { paymentMethod: "card", inflow: 0, outflow: 0, net: 0, entryCount: 0 }, "A não vê o card da organização B");

      const roleB = await underRole.getSummary({ tenantId: b.tenantId, now });
      assert.deepEqual(pm(roleB.settledByPaymentMethod, "card"), { paymentMethod: "card", inflow: 22, outflow: 0, net: 22, entryCount: 1 });
      assert.deepEqual(pm(roleB.settledByPaymentMethod, "pix"), { paymentMethod: "pix", inflow: 0, outflow: 0, net: 0, entryCount: 0 }, "B não vê o pix da organização A");
    } finally {
      await role?.drop();
      await teardown(h);
    }
  });
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;

async function bootstrap() {
  const [{ PrismaPg }, { PrismaClient }, { env }, { withTenantRls }, entries, titles, summary] = await Promise.all([
    import("@prisma/adapter-pg"),
    import("@prisma/client"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-entries/index.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-summary/index.js"),
  ]);
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  return {
    client,
    withTenantRls,
    entries,
    titles,
    summary,
    deriveCompetencia: titles.deriveCompetencia,
    entryService: await entries.createDefaultFinancialEntryService(),
    tenantIds: [] as string[],
  };
}

async function seed(h: Harness, tag: string) {
  const mark = `${tag}-${Date.now()}-${randomUUID().slice(0, 6)}`;
  const tenant = await h.client.tenant.create({ data: { name: `M1308a ${mark}`, slug: `m1308a-${mark}` } });
  h.tenantIds.push(tenant.id);
  const user = await h.withTenantRls(h.client, tenant.id, (tx) => tx.user.create({ data: { tenant_id: tenant.id, name: "Financeiro 1308a", email: `${mark}@example.com` } }));
  await concederOrganizacao(h.client, tenant.id, user.id); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
  const account = await h.withTenantRls(h.client, tenant.id, (tx) => tx.financialAccount.create({ data: { tenant_id: tenant.id, name: `Conta ${mark}`, kind: "bank", currency: "BRL", is_active: true } }));
  return {
    tenantId: tenant.id,
    account: account.id,
    actor: { tenantId: tenant.id, userId: user.id, roles: ["finance" as const], permissions: ["financial_entries:read" as const, "financial_entries:create" as const] },
  };
}

async function teardown(h: Harness): Promise<void> {
  try {
    for (const tenantId of h.tenantIds) {
      await h.client.$executeRawUnsafe("delete from financial_entries where tenant_id=$1::uuid", tenantId);
      await limparMontagem(h.client, tenantId);
      await h.client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from audit_logs where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from users where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
    }
  } finally {
    await h.client.$disconnect();
  }
}
