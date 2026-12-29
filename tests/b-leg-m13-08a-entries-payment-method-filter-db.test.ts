import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M13-08 fatia 08a (T-08A-04, emenda R-1850.1) — o clique num bloco de meio filtra a LISTA do extrato NO
// SERVIDOR, por igualdade (nunca a página já carregada no cliente). `financial-entry.service.ts#list` com
// `payment_method=pix` devolve só os lançamentos de pix da organização sob papel NOSUPERUSER NOBYPASSRLS, com `total`
// coerente; lançamento de outra organização não entra. Sem o ramo de `buildWhere` (mutação M12), o filtro é ignorado
// e o `total` inclui outros meios. É filtro aditivo de leitura: não toca write-paths, agregado dos cards nem baixa.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M13-08a filtro de extrato por meio (db) exige DATABASE_URL e banco migrado", { skip: "Defina DATABASE_URL e aplique as migrations." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const OCCURRED = "2026-10-10T12:00:00-03:00";

  test("T-08A-04 (db, papel SEM bypass): list filtra o extrato por meio no servidor, isolado por organização", async (t) => {
    const h = await bootstrap();
    let role: { readonly roleName: string; readonly client: import("@prisma/client").PrismaClient; drop(): Promise<void> } | undefined;
    try {
      const caps = (await h.client.$queryRaw`SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolcreaterole: boolean }>;
      if (!caps[0]?.rolsuper && !caps[0]?.rolcreaterole) {
        t.skip("exige criar papel: a DATABASE_URL não tem rolsuper nem rolcreaterole");
        return;
      }
      const a = await seed(h, "flt-a");
      const b = await seed(h, "flt-b");
      // A: 2 pix, 1 cash, 1 boleto e 2 meios legados. B: 1 pix.
      await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 10, payment_method: "pix", occurred_at: OCCURRED });
      await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 20, payment_method: "pix", occurred_at: OCCURRED });
      await h.entryService.create(a.actor, { account_id: a.account, direction: "in", amount: 30, payment_method: "cash", occurred_at: OCCURRED });
      await h.entryService.create(a.actor, { account_id: a.account, direction: "out", amount: 40, payment_method: "boleto", occurred_at: OCCURRED });
      await h.entryService.create(b.actor, { account_id: b.account, direction: "in", amount: 99, payment_method: "pix", occurred_at: OCCURRED });
      await h.withTenantRls(h.client, a.tenantId, (tx) => tx.financialEntry.createMany({
        data: ["legacy_voucher", "legacy_deposit"].map((payment_method) => ({
          tenant_id: a.tenantId, account_id: a.account, direction: "in", amount: 12,
          payment_method, occurred_at: new Date(OCCURRED), competencia: "2026-10",
        })),
      }));

      const { RlsPrismaFinancialEntryRepository } = await import("../src/modules/financial-entries/financial-entry-prisma.repository.js");
      const { createEphemeralRole } = await import("./helpers/auth-identity-fixture.js");
      role = await createEphemeralRole(h.client, process.env.DATABASE_URL!);
      const attrs = (await role.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
      assert.deepEqual(attrs[0], { rolsuper: false, rolbypassrls: false }, "o papel da prova não contorna a RLS");

      const underRole = new h.entries.FinancialEntryService(new RlsPrismaFinancialEntryRepository(role.client), h.noPeriods, h.noAccounts, h.titles.createDefaultFinancialTitleService);

      const pixOnly = await underRole.list(a.actor, { payment_method: "pix", limit: "100" });
      assert.equal(pixOnly.total, 2, "A tem exatamente 2 lançamentos de pix (o pix de B não entra)");
      assert.equal(pixOnly.items.length, 2);
      assert.ok(pixOnly.items.every((item) => item.paymentMethod === "pix"), "todas as linhas são de pix");

      const all = await underRole.list(a.actor, { limit: "100" });
      assert.equal(all.total, 6, "sem filtro, A vê os seus 6 lançamentos");

      const firstOther = await underRole.list(a.actor, { payment_method: "other", limit: "1" });
      const secondOther = await underRole.list(a.actor, { payment_method: "other", limit: "1", offset: "1" });
      assert.equal(firstOther.total, 2);
      assert.equal(secondOther.total, 2);
      assert.equal(firstOther.items.length, 1);
      assert.equal(secondOther.items.length, 1);
      assert.deepEqual(
        [...firstOther.items, ...secondOther.items].map(({ paymentMethod }) => paymentMethod).sort(),
        ["legacy_deposit", "legacy_voucher"],
      );

      const cashOnly = await underRole.list(a.actor, { payment_method: "cash", limit: "100" });
      assert.equal(cashOnly.total, 1, "o filtro por cash isola o único lançamento de cash");
      assert.equal(cashOnly.items[0]?.paymentMethod, "cash");

      // B, isolado, só vê o seu pix.
      const bPix = await underRole.list(b.actor, { payment_method: "pix", limit: "100" });
      assert.equal(bPix.total, 1, "B vê só o seu pix");
      assert.equal(bPix.items[0]?.amount, 99);
    } finally {
      await role?.drop();
      await teardown(h);
    }
  });
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;

async function bootstrap() {
  const [{ PrismaPg }, { PrismaClient }, { env }, { withTenantRls }, entries, titles] = await Promise.all([
    import("@prisma/adapter-pg"),
    import("@prisma/client"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-entries/index.js"),
    import("../src/modules/financial-titles/index.js"),
  ]);
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  return {
    client,
    withTenantRls,
    entries,
    titles,
    entryService: await entries.createDefaultFinancialEntryService(),
    noPeriods: { isPeriodClosed: async () => false } as never,
    noAccounts: { findAccount: async () => undefined } as never,
    tenantIds: [] as string[],
  };
}

async function seed(h: Harness, tag: string) {
  const mark = `${tag}-${Date.now()}-${randomUUID().slice(0, 6)}`;
  const tenant = await h.client.tenant.create({ data: { name: `M1308aFlt ${mark}`, slug: `m1308aflt-${mark}` } });
  h.tenantIds.push(tenant.id);
  const user = await h.withTenantRls(h.client, tenant.id, (tx) => tx.user.create({ data: { tenant_id: tenant.id, name: "Extrato 1308a", email: `${mark}@example.com` } }));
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
