import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { concederOrganizacao, limparMontagem } from "./helpers/financeiro-montagem.js";

// B-LEG-M04-02c (§6.3, suíte -db) — o histórico no PostgreSQL real: a linha gravada NO BANCO junto
// com a alteração (T-C1), a FALHA INJETADA no histórico que desfaz a alteração inteira — PATCH,
// cancelar e DELETE não acontecem (T-C5, A20), o pagamento que permanece intacto pela correção e o
// 422 sem linha de histórico (T-C6, A11) e o lançamento em N parcelas que grava N linhas launched e
// desfaz TUDO quando o histórico falha (T-C8, A8/A20). O drill da migração (T-C7) está na suíte
// -changes-migration-drill-db. Concorrência de situação segue provada em
// tests/financial-title-status-cas-db.test.ts (T-C9, sem edição).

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
  test("Histórico de títulos no PostgreSQL exige DATABASE_URL e base migrada", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("T-C1 (db): PATCH de valor e vencimento grava UMA linha updated no banco, só com os campos que mudaram", async () => {
    await withHarness("c1-basic", async (h, s) => {
      const title = await h.titleService.create(s.actor, {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente histórico",
        amount: "100.00",
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      });
      const afterCreate = await h.changesOf(s.tenantId);
      assert.equal(afterCreate.length, 1, "a criação grava launched NO BANCO");
      assert.equal(afterCreate[0]!.kind, "launched");
      assert.equal(afterCreate[0]!.title_id, title.id);
      assert.equal(afterCreate[0]!.actor_user_id, s.userId, "o ator é o usuário real da organização");
      assert.deepEqual(JSON.parse(afterCreate[0]!.changes), { amount: 100, dueDate: "2027-03-10T00:00:00.000Z" });

      const patched = await h.titleService.update(s.actor, title.id, { amount: "150.00", due_date: "2027-04-10" });
      const afterPatch = await h.changesOf(s.tenantId);
      assert.equal(afterPatch.length, 2, "PATCH que mudou algo grava UMA linha");
      assert.equal(afterPatch[1]!.kind, "updated");
      assert.deepEqual(JSON.parse(afterPatch[1]!.changes), {
        amount: { from: 100, to: 150 },
        dueDate: { from: "2027-03-10T00:00:00.000Z", to: patched.dueDate.toISOString() },
      }, "só os campos que mudaram, com o antes lido sob a trava da linha");

      // PATCH idêntico ao estado → nenhuma linha nova.
      await h.titleService.update(s.actor, title.id, { amount: "150.00", due_date: "2027-04-10" });
      assert.equal((await h.changesOf(s.tenantId)).length, 2, "PATCH que não muda nada não grava linha");
    });
  });

  test("T-C5 (db): falha injetada no histórico → PATCH, cancelar e DELETE falham e a linha do título fica IDÊNTICA", async () => {
    await withHarness("c5-falha", async (h, s) => {
      const title = await h.titleService.create(s.actor, {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente blindado",
        amount: "100.00",
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      });
      await h.installHistoryFailure(s.tenantId);
      try {
        const before = await projection(h, s.tenantId, title.id);

        await assert.rejects(
          h.titleService.update(s.actor, title.id, { amount: "150.00" }),
          (error: unknown) => /falha injetada no histórico/.test(String((error as { message?: string }).message ?? error)),
          "PATCH falha quando o histórico falha",
        );
        assert.deepEqual(await projection(h, s.tenantId, title.id), before, "a alteração NÃO aconteceu (A20)");

        await assert.rejects(
          h.titleService.changeStatus(s.actor, title.id, { status: "cancelled" }),
          (error: unknown) => /falha injetada no histórico/.test(String((error as { message?: string }).message ?? error)),
          "cancelar falha quando o histórico falha",
        );
        assert.deepEqual(await projection(h, s.tenantId, title.id), before, "cancelar não aconteceu");

        await assert.rejects(
          h.titleService.delete(s.actor, title.id),
          (error: unknown) => /falha injetada no histórico/.test(String((error as { message?: string }).message ?? error)),
          "DELETE falha quando o histórico falha",
        );
        assert.deepEqual(await projection(h, s.tenantId, title.id), before, "a exclusão não aconteceu");

        const neighbour = await seedTenant(h, "c5-vizinha");
        await h.titleService.create(neighbour.actor, {
          account_id: neighbour.accountId,
          direction: "receivable",
          party_type: "customer",
          party_name: "Cliente de outra organização",
          amount: "10.00",
          due_date: "2027-03-10",
          issue_date: "2027-01-10",
        });
        assert.equal((await h.changesOf(neighbour.tenantId)).length, 1, "a falha injetada não atinge outra organização");

        const rows = await h.changesOf(s.tenantId);
        assert.equal(rows.length, 1, "nenhuma linha nova de histórico: só o launched da criação, que commitou antes");
        assert.equal(rows[0]!.kind, "launched");
      } finally {
        await h.removeHistoryFailure();
      }
    });
  });

  test("T-C6 (db): correção não reescreve pagamento — paid_amount e lançamentos idênticos; valor abaixo do pago → 422 sem histórico", async () => {
    await withHarness("c6-pago", async (h, s) => {
      const title = await h.titleService.create(s.actor, {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente parcial",
        amount: "100.00",
        due_date: "2027-03-10",
        issue_date: "2027-01-10",
      });
      await h.entryService.payTitle(s.actor, title.id, { account_id: s.accountId, amount: 40, payment_method: "pix" });
      const paidBefore = await projection(h, s.tenantId, title.id);
      assert.equal(paidBefore.paid_amount, "40.00");
      assert.equal(paidBefore.status, "partially_paid");
      const entriesBefore = await h.entriesOf(s.tenantId);
      const changesBefore = (await h.changesOf(s.tenantId)).length;
      assert.equal(changesBefore, 1, "a liquidação NÃO grava em financial_title_changes (§3.8)");

      // PATCH de vencimento em título parcialmente pago: pago e lançamentos intactos; histórico grava.
      await h.titleService.update(s.actor, title.id, { due_date: "2027-05-10" });
      const afterDueDate = await projection(h, s.tenantId, title.id);
      assert.equal(afterDueDate.paid_amount, "40.00", "paid_amount não muda");
      assert.equal(afterDueDate.status, "partially_paid");
      assert.deepEqual(await h.entriesOf(s.tenantId), entriesBefore, "os lançamentos de caixa não mudam");
      const afterDueChanges = await h.changesOf(s.tenantId);
      assert.equal(afterDueChanges.length, 2);
      assert.deepEqual(JSON.parse(afterDueChanges[1]!.changes).dueDate.to, afterDueDate.due_date_iso);

      // Valor ABAIXA do pago → 422 amount_below_paid e NENHUMA linha de histórico.
      await assert.rejects(
        h.titleService.update(s.actor, title.id, { amount: "30.00" }),
        (error: unknown) => domain(error, 422, "amount_below_paid"),
      );
      assert.equal((await h.changesOf(s.tenantId)).length, 2, "recusa não grava histórico");
      assert.deepEqual(await projection(h, s.tenantId, title.id), afterDueDate, "a linha fica intacta");

      // Valor ≥ pago: permitido; o pagamento continua intacto.
      await h.titleService.update(s.actor, title.id, { amount: "120.00" });
      const afterRaise = await projection(h, s.tenantId, title.id);
      assert.equal(afterRaise.paid_amount, "40.00");
      assert.deepEqual(await h.entriesOf(s.tenantId), entriesBefore);
    });
  });

  test("T-C8 (db): lançar 3 parcelas grava 3 linhas launched; falha no histórico desfaz o lançamento INTEIRO", async () => {
    await withHarness("c8-parcelas", async (h, s) => {
      const launchBody = {
        account_id: s.accountId,
        direction: "receivable",
        party_type: "customer",
        party_name: "Cliente parcelado",
        document: "1001",
        issue_date: "2027-01-10",
        total_amount: "1000.00",
        installments: { count: 3, first_due_date: "2027-01-31" },
        client_action_id: randomUUID(),
      };
      const result = await h.titleService.createInstallments(s.actor, launchBody);
      assert.equal(result.titles.length, 3);
      const rows = await h.changesOf(s.tenantId);
      assert.equal(rows.length, 3, "uma linha launched por parcela (T-C8)");
      assert.deepEqual(rows.map((row) => row.kind), ["launched", "launched", "launched"]);
      const byTitle = new Map(rows.map((row) => [row.title_id, JSON.parse(row.changes)]));
      for (const title of result.titles) {
        assert.deepEqual(byTitle.get(title.id), {
          launchId: result.launch.id,
          installmentNumber: title.installmentNumber,
          installmentTotal: title.installmentTotal,
          amount: title.amount,
          dueDate: title.dueDate.toISOString(),
        }, `launched da parcela ${title.installmentNumber}`);
      }

      // Falha injetada no histórico desfaz o lançamento inteiro: 0 títulos, 0 lançamento, 0 pessoa nova.
      await h.installHistoryFailure(s.tenantId);
      try {
        const customersBefore = await h.countCustomers(s.tenantId);
        await assert.rejects(
          h.titleService.createInstallments(s.actor, {
            account_id: s.accountId,
            direction: "receivable",
            party_type: "customer",
            party: { name: `Cliente revertido ${s.mark}`, document: "52998224725", phone: "11999990000" },
            document: "2002",
            issue_date: "2027-01-10",
            total_amount: "1000.00",
            installments: { count: 3, first_due_date: "2027-01-31" },
            client_action_id: randomUUID(),
          }),
          (error: unknown) => /falha injetada no histórico/.test(String((error as { message?: string }).message ?? error)),
        );
        assert.equal(await h.countTitles(s.tenantId), 3, "nenhum título novo");
        assert.equal(await h.countLaunches(s.tenantId), 1, "nenhum lançamento novo");
        assert.equal(await h.countCustomers(s.tenantId), customersBefore, "nenhuma pessoa nova");
        assert.equal((await h.changesOf(s.tenantId)).length, 3, "nenhuma linha nova de histórico");
      } finally {
        await h.removeHistoryFailure();
      }
    });
  });
}

type ChangeRow = {
  readonly id: string;
  readonly title_id: string;
  readonly kind: string;
  readonly changes: string;
  readonly actor_user_id: string | null;
  readonly occurred_at: Date;
};

async function bootstrap(connection: string) {
  const [{ createCensusPrismaClient }, { env }, { withTenantRls }, titles, entries] = await Promise.all([
    import("./helpers/census-db.js"),
    import("../src/config/env.js"),
    import("../src/database/rls.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-entries/index.js"),
  ]);
  assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
  const client = createCensusPrismaClient(connection);
  return {
    client,
    withTenantRls,
    titleService: await titles.createDefaultFinancialTitleService(),
    entryService: await entries.createDefaultFinancialEntryService(),
    tenantIds: [] as string[],
    async changesOf(tenantId: string): Promise<ChangeRow[]> {
      return (await client.$queryRawUnsafe(
        `SELECT id::text AS id, title_id::text AS title_id, kind, changes::text AS changes,
                actor_user_id::text AS actor_user_id, occurred_at
           FROM financial_title_changes WHERE tenant_id = $1::uuid ORDER BY occurred_at, id`,
        tenantId,
      )) as ChangeRow[];
    },
    async entriesOf(tenantId: string): Promise<Array<Record<string, unknown>>> {
      return (await client.$queryRawUnsafe(
        `SELECT id::text, title_id::text, amount::text, direction FROM financial_entries WHERE tenant_id = $1::uuid ORDER BY created_at, id`,
        tenantId,
      )) as Array<Record<string, unknown>>;
    },
    async countTitles(tenantId: string): Promise<number> {
      const rows = (await client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM financial_titles WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>;
      return rows[0]!.n;
    },
    async countLaunches(tenantId: string): Promise<number> {
      const rows = (await client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM financial_title_launches WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>;
      return rows[0]!.n;
    },
    async countCustomers(tenantId: string): Promise<number> {
      const rows = (await client.$queryRawUnsafe(`SELECT count(*)::int AS n FROM customers WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>;
      return rows[0]!.n;
    },
    // Falha injetada (molde T-B9): gatilho TEMPORÁRIO criado e removido pela suíte, no banco dela.
    // Só vale para a organização do teste: o banco é compartilhado com as suítes que rodam ao mesmo tempo.
    async installHistoryFailure(tenantId: string): Promise<void> {
      assert.match(tenantId, /^[0-9a-f-]{36}$/);
      await client.$executeRawUnsafe(
        `CREATE OR REPLACE FUNCTION m04_02c_fail_history() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           RAISE EXCEPTION 'falha injetada no histórico';
         END;
         $fn$`,
      );
      await client.$executeRawUnsafe(
        `CREATE TRIGGER m04_02c_fail_history BEFORE INSERT ON financial_title_changes FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}'::uuid) EXECUTE FUNCTION m04_02c_fail_history()`,
      );
    },
    async removeHistoryFailure(): Promise<void> {
      await client.$executeRawUnsafe(`DROP TRIGGER IF EXISTS m04_02c_fail_history ON financial_title_changes`);
      await client.$executeRawUnsafe(`DROP FUNCTION IF EXISTS m04_02c_fail_history()`);
    },
  };
}

type Harness = Awaited<ReturnType<typeof bootstrap>>;
type Seed = Awaited<ReturnType<typeof seedTenant>>;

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
    data: { name: `M0402c ${mark}`, slug: `m0402c-${mark}`, modules: [...TODOS_OS_MODULOS] },
  });
  h.tenantIds.push(tenant.id);
  const user = await h.withTenantRls(h.client, tenant.id, (tx: any) =>
    tx.user.create({ data: { tenant_id: tenant.id, name: "Financeiro 02c", email: `m0402c-${mark}@example.com` } }),
  );
  await concederOrganizacao(h.client, tenant.id, user.id); // B-J4: dinheiro sem pátio (D-DONO-2112, item 17)
  const account = await h.withTenantRls(h.client, tenant.id, (tx) =>
    tx.financialAccount.create({ data: { tenant_id: tenant.id, name: `Conta ${mark}`, kind: "cash", currency: "BRL", is_active: true } }),
  );
  return {
    tenantId: tenant.id,
    userId: user.id,
    accountId: account.id,
    mark,
    actor: { tenantId: tenant.id, userId: user.id, roles: [] as string[], permissions: [...PERMISSIONS] },
  };
}

async function projection(h: Harness, tenantId: string, titleId: string) {
  const rows = await h.client.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `select amount::text, paid_amount::text, status, party_name, description, category, document,
            to_char(due_date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"') as due_date_iso,
            account_id::text, deleted_at::text
       from financial_titles where tenant_id=$1::uuid and id=$2::uuid`,
    tenantId,
    titleId,
  );
  return rows[0]!;
}

async function teardown(h: Harness) {
  try {
    for (const tenantId of h.tenantIds) {
      // A tabela de histórico é SÓ-INSERÇÃO (gatilho) e tem FK RESTRICT para financial_titles: a
      // limpeza apaga as linhas desta organização ANTES dos títulos, com o gatilho desligado numa
      // transação única (molde do teardown de financial_title_launches na suíte da 02b).
      await h.client.$transaction([
        h.client.$executeRawUnsafe("alter table financial_title_changes disable trigger financial_title_changes_block_mutation"),
        h.client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId),
        h.client.$executeRawUnsafe("alter table financial_title_changes enable trigger financial_title_changes_block_mutation"),
      ]);
      await h.client.$executeRawUnsafe("delete from financial_entries where tenant_id=$1::uuid", tenantId);
      await limparMontagem(h.client, tenantId);
      await h.client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
      await h.client.$transaction([
        h.client.$executeRawUnsafe("alter table financial_title_launches disable trigger financial_title_launches_block_mutation"),
        h.client.$executeRawUnsafe("delete from financial_title_launches where tenant_id=$1::uuid", tenantId),
        h.client.$executeRawUnsafe("alter table financial_title_launches enable trigger financial_title_launches_block_mutation"),
      ]);
      await h.client.$executeRawUnsafe("delete from financial_accounts where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from financial_period_closes where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from customers where tenant_id=$1::uuid", tenantId);
      await h.client.$executeRawUnsafe("delete from suppliers where tenant_id=$1::uuid", tenantId);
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