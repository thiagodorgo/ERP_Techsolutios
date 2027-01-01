import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";
import { Client } from "pg";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { concederOrganizacao } from "./helpers/financeiro-montagem.js";
import { assertApplicationNamePropagated, buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

const applicationName = buildApplicationName("abatimento-t16");
const connectionString = process.env.DATABASE_URL
  ? withApplicationName(process.env.DATABASE_URL, applicationName)
  : undefined;

if (!connectionString) {
  test("corridas do abatimento exigem DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL para executar a prova PostgreSQL.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = () => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    const posture = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user",
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    return { admin, role };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.role.drop();
    await h.admin.$disconnect();
  });

  async function seed(admin: PrismaClient, tag: string, amount: string | number = 100) {
    const suffix = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: `Abat ${tag}`, slug: `abat-${tag}-${suffix}` } });
    const user = await admin.user.create({
      data: { tenant_id: tenant.id, name: `Financeiro ${tag}`, email: `abat-${tag}-${suffix}@example.com` },
    });
    // O título nasce sem pátio, e título sem pátio só se paga por quem vê a organização inteira.
    await concederOrganizacao(admin, tenant.id, user.id);
    const account = await admin.financialAccount.create({
      data: { tenant_id: tenant.id, name: `Conta ${tag}`, kind: "cash", currency: "BRL", is_active: true },
    });
    const title = await admin.financialTitle.create({
      data: {
        tenant_id: tenant.id,
        direction: "receivable",
        party_type: "customer",
        party_name: `Cliente ${tag}`,
        amount,
        currency: "BRL",
        issue_date: new Date("2026-12-01T12:00:00Z"),
        due_date: new Date("2026-12-20T12:00:00Z"),
        status: "open",
        competencia: "2026-12",
        paid_amount: 0,
        abatement_amount: 0,
      },
    });
    return {
      tenantId: tenant.id,
      userId: user.id,
      accountId: account.id,
      titleId: title.id,
      actor: {
        tenantId: tenant.id,
        userId: user.id,
        roles: ["tenant_admin"] as const,
        permissions: [
          "financial_entries:read",
          "financial_entries:create",
          "financial_entries:update",
          "financial_entries:reverse",
          "financial_titles:read",
        ] as const,
      },
    };
  }

  async function runtimeFor(client: PrismaClient, failAbatement = false, beforeUow?: () => Promise<void>) {
    const [entries, entryPrisma, titles, titlePrisma, uow, abatements] = await Promise.all([
      import("../src/modules/financial-entries/financial-entry.service.js"),
      import("../src/modules/financial-entries/financial-entry-prisma.repository.js"),
      import("../src/modules/financial-titles/financial-title.service.js"),
      import("../src/modules/financial-titles/financial-title-prisma.repository.js"),
      import("../src/modules/financial-uow/financial-uow-prisma.js"),
      import("../src/modules/financial-entries/financial-abatement-prisma.repository.js"),
    ]);
    const entryRepository = new entryPrisma.RlsPrismaFinancialEntryRepository(client);
    const periodRepository = new titlePrisma.RlsPrismaFinancialPeriodCloseRepository(client);
    const titleService = new titles.FinancialTitleService(
      new titlePrisma.RlsPrismaFinancialTitleRepository(client),
      periodRepository,
      async () => true,
      async () => new uow.PrismaFinancialUnitOfWork(client),
    );
    const resolveUow = async () => {
      await beforeUow?.();
      const real = new uow.PrismaFinancialUnitOfWork(client);
      if (!failAbatement) return real;
      return {
        run<T>(tenantId: string, work: (ctx: any) => Promise<T>): Promise<T> {
          return real.run(tenantId, (ctx: any) => {
            const failingAbatements = new Proxy(ctx.abatements, {
              get(target, property) {
                if (property === "create") {
                  return async () => {
                    throw new Error("sentinela-falha-abatimento");
                  };
                }
                const value = Reflect.get(target, property, target) as unknown;
                return typeof value === "function" ? value.bind(target) : value;
              },
            });
            return work({ ...ctx, abatements: failingAbatements });
          });
        },
      };
    };
    const abatementReader = new abatements.RlsPrismaFinancialAbatementRepository(client);
    return {
      service: new entries.FinancialEntryService(
        entryRepository,
        periodRepository,
        new entryPrisma.RlsPrismaAccountReader(client),
        () => Promise.resolve(titleService),
        resolveUow,
        undefined,
        { replayReader: entryRepository, abatementReader },
      ),
      titleRepository: new titlePrisma.RlsPrismaFinancialTitleRepository(client),
    };
  }

  function body(seedData: Awaited<ReturnType<typeof seed>>, clientActionId = randomUUID()) {
    return {
      amount: 60,
      abatement_amount: 40,
      abatement_reason: "Acordo corrida",
      account_id: seedData.accountId,
      payment_method: "pix",
      client_action_id: clientActionId,
    };
  }

  async function snapshot(admin: PrismaClient, tenantId: string, titleId: string) {
    const [title, entries, abatements] = await Promise.all([
      admin.$queryRawUnsafe<Array<{ status: string; paid: string; abatement: string }>>(
        "SELECT status, paid_amount::text AS paid, abatement_amount::text AS abatement FROM financial_titles WHERE tenant_id=$1::uuid AND id=$2::uuid",
        tenantId,
        titleId,
      ),
      admin.$queryRawUnsafe<Array<{ id: string; reversal_of: string | null; amount: string }>>(
        "SELECT id::text, reversal_of::text, amount::text FROM financial_entries WHERE tenant_id=$1::uuid AND (title_id=$2::uuid OR reversal_of IN (SELECT id FROM financial_entries WHERE tenant_id=$1::uuid AND title_id=$2::uuid)) ORDER BY created_at,id",
        tenantId,
        titleId,
      ),
      admin.$queryRawUnsafe<Array<{ id: string; reverses: string | null; amount: string }>>(
        "SELECT id::text, reverses_abatement_id::text AS reverses, amount::text FROM financial_title_abatements WHERE tenant_id=$1::uuid AND title_id=$2::uuid ORDER BY created_at,id",
        tenantId,
        titleId,
      ),
    ]);
    return { title: title[0], entries, abatements };
  }

  function assertInvariant(current: Awaited<ReturnType<typeof snapshot>>) {
    assert.ok(current.title);
    assert.ok(Number(current.title.paid) >= 0);
    assert.ok(Number(current.title.abatement) >= 0);
    const reversed = new Set(current.abatements.filter((row) => row.reverses != null).map((row) => row.reverses));
    const activeAbatement = current.abatements
      .filter((row) => row.reverses == null && !reversed.has(row.id))
      .reduce((sum, row) => sum + Number(row.amount), 0);
    assert.equal(Number(current.title.abatement), activeAbatement);
  }

  test("baixa concorrente do mesmo ator tem um vencedor e um replay", async () => {
    const h = await harness();
    const s = await seed(h.admin, "t05");
    let arrivals = 0;
    let release!: () => void;
    const bothPrechecksFinished = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { service } = await runtimeFor(h.role.client, false, async () => {
      arrivals += 1;
      if (arrivals === 2) release();
      await bothPrechecksFinished;
    });
    const request = body(s, randomUUID());
    const outcomes = await Promise.allSettled([
      service.payTitle(s.actor, s.titleId, request),
      service.payTitle(s.actor, s.titleId, request),
    ]);
    const winners = outcomes.filter(
      (result): result is PromiseFulfilledResult<{ id: string }> => result.status === "fulfilled",
    );
    const losers = outcomes.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal((losers[0]!.reason as { statusCode?: number }).statusCode, 409);
    assert.equal((losers[0]!.reason as { reason?: string }).reason, "duplicate_payment");
    const loserDetails = (losers[0]!.reason as { details?: { replayed?: boolean; entry?: { id?: string } } }).details;
    assert.equal(loserDetails?.replayed, true);
    assert.equal(loserDetails?.entry?.id, winners[0]!.value.id);
    const final = await snapshot(h.admin, s.tenantId, s.titleId);
    assert.equal(final.entries.length, 1);
    assert.equal(final.abatements.length, 1);
    assert.deepEqual(final.title, { status: "paid", paid: "60.00", abatement: "40.00" });
    assertInvariant(final);
  });

  test("T16: duas chaves de quitação aguardam a trava real e só uma aplica o abatimento", { timeout: 60_000 }, async () => {
    const h = await harness();
    const s = await seed(h.admin, "t16-barreira");
    await assertApplicationNamePropagated(h.role.client, applicationName);
    let arrivals = 0;
    let releasePrechecks!: () => void;
    const prechecks = new Promise<void>((resolve) => { releasePrechecks = resolve; });
    const { service } = await runtimeFor(h.role.client, false, async () => {
      if (++arrivals === 2) releasePrechecks();
      await prechecks;
    });
    const blocker = new Client({ connectionString });
    await blocker.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM financial_titles WHERE tenant_id=$1::uuid AND id=$2::uuid FOR UPDATE", [s.tenantId, s.titleId]);
      const pay = () => service.payTitle(s.actor, s.titleId, body(s)).catch((error: unknown) => {
        releasePrechecks(); // uma recusa anterior à unidade não deixa a outra chamada presa no arnês
        throw error;
      });
      const pending = Promise.allSettled([pay(), pay()]);
      try {
        await waitForOwnBlockedStatement(h.admin, {
          applicationName,
          fragment: "financial_titles",
          label: "T16: quitação com abatimento espera o título travado",
        });
      } finally {
        await blocker.query("ROLLBACK");
        // Aguarda as duas chamadas também quando a barreira falha.
        await pending;
      }
      const outcomes = await pending;
      assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
      const losers = outcomes.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      assert.equal(losers.length, 1);
      assert.equal(losers[0]!.reason.reason, "title_already_paid");
      const final = await snapshot(h.admin, s.tenantId, s.titleId);
      assert.deepEqual(final.title, { status: "paid", paid: "60.00", abatement: "40.00" });
      assert.equal(final.entries.length, 1);
      assert.equal(final.abatements.length, 1);
      assertInvariant(final);
    } finally {
      await blocker.query("ROLLBACK");
      await blocker.end();
    }
  });

  test("reversão devolve dinheiro e abatimento exatos (0.10+0.20 e teto numeric)", async () => {
    const h = await harness();
    for (const item of [
      { total: "0.30", paid: "0.10", abatement: "0.20" },
      { total: "9999999999.99", paid: "9999999999.00", abatement: "0.99" },
    ]) {
      const s = await seed(h.admin, `t08a-${item.total}`, item.total);
      const { service } = await runtimeFor(h.role.client);
      const settlement = await service.payTitle(s.actor, s.titleId, {
        ...body(s),
        amount: item.paid,
        abatement_amount: item.abatement,
      });
      await service.reverse(s.actor, settlement.id);
      const final = await snapshot(h.admin, s.tenantId, s.titleId);
      assert.deepEqual(final.title, { status: "open", paid: "0.00", abatement: "0.00" });
      assert.equal(final.entries.length, 2);
      assert.equal(final.abatements.length, 2);
      assertInvariant(final);
    }
  });

  test("segunda reversão responde 409 e não muda o snapshot", async () => {
    const h = await harness();
    const s = await seed(h.admin, "t08b");
    const { service } = await runtimeFor(h.role.client);
    const settlement = await service.payTitle(s.actor, s.titleId, body(s));
    await service.reverse(s.actor, settlement.id);
    const before = await snapshot(h.admin, s.tenantId, s.titleId);
    await assert.rejects(
      () => service.reverse(s.actor, settlement.id),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409,
    );
    assert.deepEqual(await snapshot(h.admin, s.tenantId, s.titleId), before);
  });

  test("restorePaymentGuarded recusa abatimento maior que o do título (0 linhas, sem erro)", async () => {
    const h = await harness();
    const s = await seed(h.admin, "t08c");
    await h.admin.financialTitle.update({
      where: { id: s.titleId },
      data: { status: "partially_paid", paid_amount: 1 },
    });
    const { titleRepository } = await runtimeFor(h.role.client);
    const restored = await titleRepository.restorePaymentGuarded({
      tenantId: s.tenantId,
      financialTitleId: s.titleId,
      amount: 0,
      abatementAmount: 0.01,
      updatedBy: s.userId,
    });
    assert.equal(restored, undefined);
    assert.deepEqual((await snapshot(h.admin, s.tenantId, s.titleId)).title, {
      status: "partially_paid",
      paid: "1.00",
      abatement: "0.00",
    });
  });

  test("falha entre restaurar o título e gravar a reversão do abatimento volta tudo", async () => {
    const h = await harness();
    const s = await seed(h.admin, "t08d");
    const normal = await runtimeFor(h.role.client);
    const settlement = await normal.service.payTitle(s.actor, s.titleId, body(s));
    const before = await snapshot(h.admin, s.tenantId, s.titleId);
    const failing = await runtimeFor(h.role.client, true);
    await assert.rejects(() => failing.service.reverse(s.actor, settlement.id), /sentinela-falha-abatimento/);
    assert.deepEqual(await snapshot(h.admin, s.tenantId, s.titleId), before);
  });

  test("replay da chave antiga × estorno: nunca reaplica e reversed segue o observado", async () => {
    const h = await harness();
    for (const reverseFirst of [false, true]) {
      const s = await seed(h.admin, `t09c2-${reverseFirst}`);
      const { service } = await runtimeFor(h.role.client);
      const request = body(s, randomUUID());
      const settlement = await service.payTitle(s.actor, s.titleId, request);
      if (reverseFirst) await service.reverse(s.actor, settlement.id);
      await assert.rejects(
        () => service.payTitle(s.actor, s.titleId, request),
        (error: unknown) => {
          const domain = error as { reason?: string; details?: { reversed?: boolean } };
          assert.equal(domain.reason, "duplicate_payment");
          assert.equal(domain.details?.reversed, reverseFirst);
          return true;
        },
      );
      if (!reverseFirst) await service.reverse(s.actor, settlement.id);
      const final = await snapshot(h.admin, s.tenantId, s.titleId);
      assert.equal(final.entries.length, 2);
      assert.equal(final.abatements.length, 2);
      assertInvariant(final);
    }
  });

  test("estorno × nova baixa com chave nova: ordem serial, um abatimento ativo, nada negativo", async () => {
    const h = await harness();
    const s = await seed(h.admin, "t09c3");
    const { service } = await runtimeFor(h.role.client);
    const first = await service.payTitle(s.actor, s.titleId, body(s));
    await service.reverse(s.actor, first.id);
    await service.payTitle(s.actor, s.titleId, body(s, randomUUID()));
    const final = await snapshot(h.admin, s.tenantId, s.titleId);
    assert.deepEqual(final.title, { status: "paid", paid: "60.00", abatement: "40.00" });
    assert.equal(final.abatements.filter((row) => row.reverses == null).length, 2);
    assertInvariant(final);
  });

  test("falha depois do lançamento e do CAS, antes do abatimento: rollback e a mesma chave aplica uma vez", async () => {
    const h = await harness();
    const s = await seed(h.admin, "t10c4");
    const before = await snapshot(h.admin, s.tenantId, s.titleId);
    const request = body(s, randomUUID());
    const failing = await runtimeFor(h.role.client, true);
    await assert.rejects(() => failing.service.payTitle(s.actor, s.titleId, request), /sentinela-falha-abatimento/);
    assert.deepEqual(await snapshot(h.admin, s.tenantId, s.titleId), before);
    const normal = await runtimeFor(h.role.client);
    await normal.service.payTitle(s.actor, s.titleId, request);
    const final = await snapshot(h.admin, s.tenantId, s.titleId);
    assert.equal(final.entries.length, 1);
    assert.equal(final.abatements.length, 1);
    assertInvariant(final);
  });

  test("falha depois da contrapartida e da restauração, antes da reversão do abatimento: rollback e reverte uma vez", async () => {
    const h = await harness();
    const s = await seed(h.admin, "t10c5");
    const normal = await runtimeFor(h.role.client);
    const settlement = await normal.service.payTitle(s.actor, s.titleId, body(s));
    const before = await snapshot(h.admin, s.tenantId, s.titleId);
    const failing = await runtimeFor(h.role.client, true);
    await assert.rejects(() => failing.service.reverse(s.actor, settlement.id), /sentinela-falha-abatimento/);
    assert.deepEqual(await snapshot(h.admin, s.tenantId, s.titleId), before);
    await normal.service.reverse(s.actor, settlement.id);
    const final = await snapshot(h.admin, s.tenantId, s.titleId);
    assert.equal(final.entries.length, 2);
    assert.equal(final.abatements.length, 2);
    assertInvariant(final);
  });
}
