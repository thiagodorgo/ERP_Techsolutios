import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M12-08H banco exige DATABASE_URL e um Postgres migrado", { skip: "Defina DATABASE_URL para a parte -db." }, () => {});
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;

  async function bootstrap() {
    const [{ createPrismaClient }, { createDefaultFinancialEntryService }, { withTenantRls }] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/modules/financial-entries/index.js"),
      import("../src/database/rls.js"),
    ]);
    const admin = createPrismaClient(connectionString);
    const service = await createDefaultFinancialEntryService();
    return { admin, service, withTenantRls, tenantIds: [] as string[], globalCategoryIds: [] as string[] };
  }

  const suffix = () => `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

  async function seedTenant(h: Harness, tag: string, titleOverrides: Record<string, unknown> = {}) {
    const marca = `${tag}-${suffix()}`;
    const tenant = await h.admin.tenant.create({ data: { name: `M12-08H ${marca}`, slug: `m12-08h-${marca}` } });
    h.tenantIds.push(tenant.id);

    const account = await h.withTenantRls(h.admin, tenant.id, (tx) =>
      tx.financialAccount.create({ data: { tenant_id: tenant.id, name: `Conta ${marca}`, kind: "cash", currency: "BRL", is_active: true } }),
    );
    const title = await h.withTenantRls(h.admin, tenant.id, (tx) =>
      tx.financialTitle.create({
        data: {
          tenant_id: tenant.id,
          direction: "receivable" as const,
          party_type: "customer",
          party_name: `Cliente ${marca}`,
          amount: 100,
          currency: "BRL",
          issue_date: new Date(),
          due_date: new Date(),
          paid_amount: 0,
          status: "open",
          competencia: "2026-12",
          ...titleOverrides,
        },
      }),
    );
    const category = await h.withTenantRls(h.admin, tenant.id, (tx) =>
      tx.financialCategory.create({ data: { tenant_id: tenant.id, kind: "HISTORICO", name: `Histórico ${marca}`, is_active: true } }),
    );

    const actorId = randomUUID();
    await concederOrganizacao(h.admin, tenant.id, actorId); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)

    return {
      tenantId: tenant.id,
      accountId: account.id,
      titleId: title.id,
      categoryId: category.id,
      actor: { tenantId: tenant.id, userId: actorId, roles: ["finance"], permissions: ["financial_entries:create", "financial_entries:read", "financial_titles:read"] },
    };
  }

  async function createTenantCategory(h: Harness, tenantId: string, kind = "HISTORICO", isActive = true) {
    return h.withTenantRls(h.admin, tenantId, (tx) =>
      tx.financialCategory.create({ data: { tenant_id: tenantId, kind, name: `Categoria ${kind} ${suffix()}`, is_active: isActive } }),
    );
  }

  async function createGlobalCategory(h: Harness, kind = "HISTORICO") {
    const category = await h.admin.financialCategory.create({
      data: { tenant_id: null, kind, name: `Global ${kind} ${suffix()}`, is_active: true },
    });
    h.globalCategoryIds.push(category.id);
    return category;
  }

  function isDomainError(error: unknown, statusCode: number, reason: string): boolean {
    return (
      typeof error === "object" &&
      error !== null &&
      (error as { statusCode?: unknown }).statusCode === statusCode &&
      (error as { reason?: unknown }).reason === reason
    );
  }

  async function entryCount(h: Harness, tenantId: string): Promise<number> {
    return h.withTenantRls(h.admin, tenantId, (tx) => tx.financialEntry.count({ where: { tenant_id: tenantId } }));
  }

  async function titleState(h: Harness, tenantId: string, titleId: string) {
    return h.withTenantRls(h.admin, tenantId, async (tx) => {
      const title = await tx.financialTitle.findUnique({ where: { id: titleId } });
      assert.ok(title);
      return { paidAmount: Number(title.paid_amount), status: title.status };
    });
  }

  async function teardown(h: Harness): Promise<void> {
    const { admin } = h;
    try {
      for (const tenantId of h.tenantIds) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRawUnsafe("DELETE FROM financial_entries WHERE tenant_id = $1::uuid", tenantId);
          await limparMontagem(tx, tenantId);
          await tx.$executeRawUnsafe("DELETE FROM users WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM financial_titles WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM financial_period_closes WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM financial_accounts WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM financial_categories WHERE tenant_id = $1::uuid", tenantId);
          await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = $1::uuid", tenantId);
        });
      }
      if (h.globalCategoryIds.length > 0) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          for (const id of h.globalCategoryIds) {
            await tx.$executeRawUnsafe("DELETE FROM financial_categories WHERE id = $1::uuid", id);
          }
        });
      }
    } finally {
      await admin.$disconnect();
    }
  }

  test("T-15 lançamento avulso persiste FK válida e faz round-trip Prisma/DTO", async () => {
    const h = await bootstrap();
    try {
      const seed = await seedTenant(h, "t15");
      const entry = await h.service.create(seed.actor, {
        account_id: seed.accountId,
        direction: "in",
        amount: 10,
        payment_method: "pix",
        financial_category_id: seed.categoryId,
      });
      assert.equal(entry.financialCategoryId, seed.categoryId);
      const persisted = await h.withTenantRls(h.admin, seed.tenantId, (tx) =>
        tx.financialEntry.findUnique({ where: { id: entry.id } }),
      );
      assert.equal(persisted?.financial_category_id, seed.categoryId);
      const { toFinancialEntryDto } = await import("../src/modules/financial-entries/financial-entry.dto.js");
      const dto = toFinancialEntryDto(entry);
      assert.equal(dto.financialCategoryId, seed.categoryId);
      assert.equal("tenantId" in dto, false);
    } finally {
      await teardown(h);
    }
  });

  test("T-16 FK recusa UUID inexistente em escrita SQL direta e a contagem permanece zero", async () => {
    const h = await bootstrap();
    try {
      const seed = await seedTenant(h, "t16");
      await assert.rejects(
        h.withTenantRls(h.admin, seed.tenantId, (tx) =>
          tx.$executeRawUnsafe(
            `INSERT INTO financial_entries (tenant_id, account_id, direction, amount, currency, payment_method, occurred_at, competencia, financial_category_id)
             VALUES ($1::uuid, $2::uuid, 'in', 10, 'BRL', 'pix', now(), '2026-12', $3::uuid)`,
            seed.tenantId,
            seed.accountId,
            randomUUID(),
          ),
        ),
        (error: unknown) => /23503|foreign key constraint/i.test(String((error as { message?: string }).message ?? error)),
        "a FK real do banco precisa recusar UUID sem registro",
      );
      assert.equal(await entryCount(h, seed.tenantId), 0);
    } finally {
      await teardown(h);
    }
  });

  test("T-17 organização A não usa categoria privada de B; global ativa é aceita; erro não revela B", async () => {
    const h = await bootstrap();
    try {
      const a = await seedTenant(h, "a");
      const b = await seedTenant(h, "b");
      const global = await createGlobalCategory(h, "HISTORICO");

      await assert.rejects(
        h.service.create(a.actor, {
          account_id: a.accountId,
          direction: "in",
          amount: 5,
          payment_method: "pix",
          financial_category_id: b.categoryId,
        }),
        (error: unknown) =>
          isDomainError(error, 400, "invalid_financial_category_reference") &&
          !String((error as { message?: string }).message).includes(b.categoryId),
        "categoria de B precisa ser um UUID sem Range e sem vazar identidade",
      );
      assert.equal(await entryCount(h, a.tenantId), 0);

      const globalEntry = await h.service.create(a.actor, {
        account_id: a.accountId,
        direction: "out",
        amount: 5,
        payment_method: "pix",
        financial_category_id: global.id,
      });
      assert.equal(globalEntry.financialCategoryId, global.id);
    } finally {
      await teardown(h);
    }
  });

  test("T-18 baixa válida grava o histórico no lançamento e altera título na mesma transação", async () => {
    const h = await bootstrap();
    try {
      const seed = await seedTenant(h, "t18");
      const entry = await h.service.payTitle(seed.actor, seed.titleId, {
        account_id: seed.accountId,
        amount: 100,
        payment_method: "pix",
        financial_category_id: seed.categoryId,
      });
      assert.equal(entry.financialCategoryId, seed.categoryId);
      assert.equal(entry.titleId, seed.titleId);
      const state = await titleState(h, seed.tenantId, seed.titleId);
      assert.equal(state.paidAmount, 100);
      assert.equal(state.status, "paid");
      assert.equal(await entryCount(h, seed.tenantId), 1);
    } finally {
      await teardown(h);
    }
  });

  test("T-19 categoria inválida/inativa/ORIGEM/cross-tenant: erro e NADA muda", async () => {
    const h = await bootstrap();
    try {
      const seed = await seedTenant(h, "t19");
      const origem = await createTenantCategory(h, seed.tenantId, "ORIGEM");
      const inactive = await createTenantCategory(h, seed.tenantId, "HISTORICO", false);
      const foreign = await seedTenant(h, "t19-foreign");
      const before = await titleState(h, seed.tenantId, seed.titleId);

      for (const categoryId of [origem.id, inactive.id, foreign.categoryId, randomUUID()]) {
        await assert.rejects(
          h.service.payTitle(seed.actor, seed.titleId, {
            account_id: seed.accountId,
            amount: 100,
            payment_method: "pix",
            financial_category_id: categoryId,
          }),
          (error: unknown) => isDomainError(error, 400, "invalid_financial_category_reference"),
          `categoria ${categoryId} precisa ser recusada`,
        );
      }

      assert.equal(await entryCount(h, seed.tenantId), 0, "nenhuma baixa inválida pode criar lançamento");
      const after = await titleState(h, seed.tenantId, seed.titleId);
      assert.deepEqual(after, before, "título precisa ficar byte-a-byte lógico igual");
    } finally {
      await teardown(h);
    }
  });

  test("T-20 falha no CAS depois do entries.create desfaz a linha com histórico", async () => {
    const h = await bootstrap();
    try {
      const seed = await seedTenant(h, "t20", { paid_amount: 100, status: "paid" });
      await assert.rejects(
        h.withTenantRls(h.admin, seed.tenantId, async (tx) => {
          await tx.financialEntry.create({
            data: {
              tenant_id: seed.tenantId,
              account_id: seed.accountId,
              direction: "in",
              amount: 10,
              currency: "BRL",
              payment_method: "pix",
              occurred_at: new Date(),
              competencia: "2026-12",
              financial_category_id: seed.categoryId,
            },
          });
          const updated = await tx.$executeRawUnsafe(
            `UPDATE financial_titles
                SET paid_amount = paid_amount + 1,
                    status = CASE WHEN paid_amount + 1 >= amount THEN 'paid' ELSE status END
              WHERE id = $1::uuid AND tenant_id = $2::uuid
                AND status NOT IN ('paid', 'cancelled')
                AND paid_amount + 1 <= amount`,
            seed.titleId,
            seed.tenantId,
          );
          assert.equal(updated, 0, "o CAS precisa casar zero linhas para o teste do rollback");
          throw new Error("injected_cas_failure");
        }),
        /injected_cas_failure/,
      );
      assert.equal(await entryCount(h, seed.tenantId), 0, "a linha com histórico precisa voltar junto com a transação");
      const state = await titleState(h, seed.tenantId, seed.titleId);
      assert.deepEqual(state, { paidAmount: 100, status: "paid" }, "o título também não pode mudar");
    } finally {
      await teardown(h);
    }
  });

  test("T-21 dois payTitle concorrentes com a mesma chave: uma vencedora com o histórico, nenhum estado contraditório", async () => {
    const h = await bootstrap();
    try {
      const seed = await seedTenant(h, "t21");
      const key = randomUUID();
      const body = {
        account_id: seed.accountId,
        amount: 100,
        payment_method: "pix",
        client_action_id: key,
        financial_category_id: seed.categoryId,
      };
      const results = await Promise.allSettled([
        h.service.payTitle(seed.actor, seed.titleId, body),
        h.service.payTitle(seed.actor, seed.titleId, body),
      ]);
      const fulfilled = results.filter((result) => result.status === "fulfilled");
      assert.equal(fulfilled.length, 1, "uma única requisição pode vencer");
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      assert.ok(rejected);
      // A perdedora tem dois desfechos legítimos, conforme o instante em que o pré-check assertPayable (fora da transação)
      // olha o título: dentro da corrida, o índice de idempotência a barra com 409 duplicate_payment; se a vencedora já
      // commitou, o título pago a barra antes, com 422 title_already_paid. Os dois deixam o estado intacto.
      assert.equal(
        isDomainError(rejected.reason, 409, "duplicate_payment") || isDomainError(rejected.reason, 422, "title_already_paid"),
        true,
        "a perdedora precisa ser recusada por duplicate_payment (409) ou title_already_paid (422)",
      );

      const persisted = await h.withTenantRls(h.admin, seed.tenantId, (tx) =>
        tx.financialEntry.findMany({ where: { tenant_id: seed.tenantId } }),
      );
      assert.equal(persisted.length, 1);
      assert.equal(persisted[0].financial_category_id, seed.categoryId);
      const state = await titleState(h, seed.tenantId, seed.titleId);
      assert.deepEqual(state, { paidAmount: 100, status: "paid" });
    } finally {
      await teardown(h);
    }
  });
}