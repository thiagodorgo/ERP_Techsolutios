import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-J4 (etapa A) — baixa agrupada, caixa do dia e pátio no PostgreSQL, pela rota HTTP, sob papel NOSUPERUSER NOBYPASSRLS.
// Não depende de seed: cria organizações, papéis, permissões e concessões próprias.
// As corridas são paradas por TRAVA de uma conexão externa, nunca por relógio: ela segura uma linha, o teste espera o
// produto ficar bloqueado nela (tests/helpers/pg-barrier.ts), confere o que já foi gravado e solta.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import {
  buildApplicationName,
  countBlockedStatements,
  dropHarnessObjects,
  runHarnessDdl,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL?.trim();
const APP = buildApplicationName("b-j4-lote");
const FULL = [
  "financial_entries:read",
  "screen:finance.statement",
  "financial_entries:create",
  "financial_entries:update",
  "financial_entries:reverse",
  "financial_titles:read",
  "cheques:read",
  "cheques:create",
  "cheques:update",
];

if (!connectionString) {
  test("B-J4 baixa agrupada e caixa no PostgreSQL", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  type Db = ReturnType<typeof createPrismaClient>;
  type Reply = { status: number; body: any };
  type Actor = { tenantId: string; userId: string };
  const admin: Db = createPrismaClient(connectionString);
  let role: EphemeralRole;
  let server: Server;
  let base = "";
  const tenants: string[] = [];

  before(async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(withApplicationName(url, APP)));
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const posture = await admin.$queryRawUnsafe<unknown[]>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const [{ default: express }, entries, cash, cheques, titles] = await Promise.all([
      import("express"),
      import("../src/modules/financial-entries/index.js"),
      import("../src/modules/financial-cash-sessions/index.js"),
      import("../src/modules/cheques/index.js"),
      import("../src/modules/financial-titles/index.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      const actor = JSON.parse(request.header("x-test-actor")!) as Actor;
      request.actor = { ...actor, email: "j4@example.invalid", authType: "jwt", roles: [], permissions: [] } as typeof request.actor;
      next();
    });
    app.use("/api/v1", entries.createFinancialEntryRouter());
    app.use("/api/v1", entries.createFinancialSettlementBatchRouter());
    app.use("/api/v1", cash.createFinancialCashSessionRouter());
    app.use("/api/v1", cheques.createChequeRouter());
    app.use("/api/v1", titles.createFinancialTitleRouter());
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  after(async () => {
    if (server) await closeServer(server);
    await role?.drop();
    // Limpeza das organizações criadas: toda tabela com tenant_id, em modo réplica (há tabelas só-inserção), e a organização.
    const tables = await admin.$queryRaw<Array<{ name: string }>>`
      SELECT c.table_name AS name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
       WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid'`;
    await admin.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe("DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = ANY($1::uuid[]))", tenants);
        for (const { name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${name}" WHERE tenant_id = ANY($1::uuid[])`, tenants);
        await tx.$executeRawUnsafe("DELETE FROM branches WHERE tenant_id = ANY($1::uuid[])", tenants);
        await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
      },
      { timeout: 60_000 },
    );
    await admin.$disconnect();
  });

  async function call(actor: Actor, method: string, path: string, body?: unknown): Promise<Reply> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", "x-test-actor": JSON.stringify(actor) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => undefined) };
  }
  const reason = (reply: Reply) => [reply.status, reply.body?.error?.reason ?? reply.body?.reason];
  const month = new Date().toISOString().slice(0, 7);

  async function organization() {
    const slug = `j4-${randomUUID()}`;
    const tenantId = (await admin.tenant.create({ data: { name: slug, slug, modules: ["finance"] } })).id;
    tenants.push(tenantId);
    const user = async (scopes: "org" | string[], permissions = FULL, denied: string[] = []): Promise<Actor> => {
      const userId = (await admin.user.create({ data: { tenant_id: tenantId, name: "F", email: `${randomUUID()}@example.invalid` } })).id;
      // Papel só para o portão reconhecer um perfil: as permissões vêm por concessão individual. A chave não é uma das que as
      // migrações de concessão procuram (finance, manager, tenant_admin): outra suíte as reaplica no mesmo banco e as conta.
      const roleRow = await admin.role.create({ data: { tenant_id: tenantId, key: "auditor", name: `F ${userId}`, scope: "tenant" } }).catch(async () =>
        admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "auditor" } }),
      );
      // Um papel por organização; o que difere entre usuários entra por concessão individual.
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleRow.id } });
      for (const [effect, keys] of [["allow", permissions], ["deny", denied]] as const) {
        for (const key of keys) {
          const permission = await ensurePermission(admin, key);
          await admin.$executeRawUnsafe(
            `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
             VALUES ($1::uuid, $2::uuid, $3::uuid, $4, now() - interval '1 hour', now() + interval '1 day', 'j4', $2::uuid, $2::uuid)`,
            tenantId, userId, permission.id, effect,
          );
        }
      }
      for (const yardId of scopes === "org" ? [null] : scopes) {
        await admin.userAccessScope.create({
          data: { tenant_id: tenantId, user_id: userId, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId, created_by: userId, updated_by: userId },
        });
      }
      return { tenantId, userId };
    };
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
    const yard = async () => (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: `P ${randomUUID().slice(0, 6)}`, address: "x" } })).id;
    const account = async (yards: string[], extra: Record<string, unknown> = {}) => {
      const { id } = await admin.financialAccount.create({
        data: { tenant_id: tenantId, name: `C ${randomUUID()}`, kind: "cash", currency: "BRL", opening_balance: 0, is_active: true, ...extra },
      });
      for (const yardId of yards) await admin.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: id, yard_id: yardId } });
      return id;
    };
    const title = async (yardId: string | null, amount = 100, extra: Record<string, unknown> = {}) =>
      (
        await admin.financialTitle.create({
          data: {
            tenant_id: tenantId, yard_id: yardId, direction: "receivable", party_type: "customer", party_name: "Cliente", amount, currency: "BRL",
            issue_date: new Date(), due_date: new Date(), paid_amount: 0, status: "open", competencia: month, ...extra,
          },
        })
      ).id;
    const open = async (actor: Actor, yardId: string, accountId: string, opening = 0): Promise<string> => {
      const reply = await call(actor, "POST", "/financial-cash-sessions/open", { yard_id: yardId, account_id: accountId, opening_amount: opening });
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      return reply.body.data.id;
    };
    const rows = async () => {
      const [row] = await admin.$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT (SELECT count(*)::int FROM financial_entries WHERE tenant_id = $1::uuid) AS entries,
                (SELECT count(*)::int FROM cheques WHERE tenant_id = $1::uuid) AS cheques,
                (SELECT count(*)::int FROM financial_settlement_batches WHERE tenant_id = $1::uuid) AS batches,
                (SELECT coalesce(sum(paid_amount), 0)::numeric(12, 2)::text FROM financial_titles WHERE tenant_id = $1::uuid) AS paid`,
        tenantId,
      );
      return row!;
    };
    const refuse = async (actor: Actor, titles: unknown[], yardId: string, expected: [number, string], extra: Record<string, unknown> = {}) => {
      const was = await rows();
      const reply = await settle(actor, yardId, titles, extra);
      assert.deepEqual(reason(reply), expected, JSON.stringify(reply.body));
      assert.deepEqual(await rows(), was, `${expected[1]}: algo ficou gravado`);
      return reply;
    };
    return { tenantId, user, yard, account, title, open, rows, refuse };
  }

  const part = (amount: number, account_id: string, payment_method = "pix", extra: Record<string, unknown> = {}) => ({ amount, account_id, payment_method, ...extra });
  const cheque = (amount: number, account_id: string) => part(amount, account_id, "check", { cheque: { bank: "001", cheque_number: randomUUID().slice(0, 8), is_sight: true } });
  const item = (financial_title_id: string, ...parts: unknown[]) => ({ financial_title_id, parts });
  const settle = (actor: Actor, yard_id: string, titles: unknown[], extra: Record<string, unknown> = {}) =>
    call(actor, "POST", "/financial-title-settlement-batches", {
      yard_id, client_action_id: randomUUID(), occurred_at: new Date().toISOString(), direction: "in", titles, ...extra,
    });

  /** Segura uma trava numa conexão externa enquanto `body` roda, e solta no fim (ou quando `release` for chamado). */
  async function holding(lock: (tx: any) => Promise<unknown>, body: (release: () => Promise<void>) => Promise<void>): Promise<void> {
    let open!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const ready = new Promise<void>((resolve) => (locked = resolve));
    const transaction = admin.$transaction(
      async (tx) => {
        await lock(tx);
        locked();
        await gate;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    await Promise.race([ready, transaction]);
    const release = async () => {
      open();
      await transaction;
    };
    try {
      await body(release);
    } finally {
      await release();
    }
  }
  const blockedOn = (fragment: string, label: string) => waitForOwnBlockedStatement(admin, { applicationName: APP, fragment, label });

  test("T-DESC-DB-01 · a baixa audita o abatimento aceito e recusa excesso sem alteração", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const actor = await org.user([yardId]);
    const accountId = await org.account([yardId]);
    const titleId = await org.title(yardId, 100);
    const path = `/financial-titles/${titleId}/pay`;
    const payment = {
      ...part(95, accountId),
      yard_id: yardId,
      abatement_reason: "  Desconto de conferência  ",
    };

    const rejected = await call(actor, "POST", path, {
      ...payment, abatement_amount: 6, client_action_id: randomUUID(),
    });
    assert.deepEqual(reason(rejected), [422, "abatement_must_settle"], JSON.stringify(rejected.body));
    const unchanged = await admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } });
    assert.deepEqual([unchanged.status, Number(unchanged.paid_amount), Number(unchanged.abatement_amount)], ["open", 0, 0]);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: actor.tenantId, title_id: titleId } }), 0);
    assert.equal(await admin.financialTitleAbatement.count({ where: { tenant_id: actor.tenantId, title_id: titleId } }), 0);

    const accepted = await call(actor, "POST", path, {
      ...payment, abatement_amount: 5, client_action_id: randomUUID(),
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    const entryId = accepted.body.data.id as string;
    const [abatement, audits] = await Promise.all([
      admin.financialTitleAbatement.findFirstOrThrow({ where: {
        tenant_id: actor.tenantId, title_id: titleId, settlement_entry_id: entryId,
      } }),
      admin.auditLog.findMany({ where: {
        tenant_id: actor.tenantId, actor_user_id: actor.userId, action: "financial_entry.title_settled",
      } }),
    ]);
    assert.deepEqual([Number(abatement.amount), abatement.reason], [5, "Desconto de conferência"]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.entity_id, entryId);
    const metadata = audits[0]?.metadata as Record<string, unknown> | undefined;
    assert.deepEqual(
      { amount: metadata?.abatement_amount, reason: metadata?.abatement_reason },
      { amount: 5, reason: "Desconto de conferência" },
    );
  });

  test("T-LEITURA-DB-01 prévia e consultas HTTP conferem dinheiro, pátio, cheque e estornos", async () => {
    const o = await organization();
    const yardId = await o.yard();
    const otherYard = await o.yard();
    const actor = await o.user([yardId]);
    const reader = await o.user([yardId], ["financial_entries:read"]);
    const writer = await o.user([yardId], ["financial_entries:create", "financial_titles:read"]);
    const outsider = await o.user([otherYard]);
    const account = await o.account([yardId]);
    await o.account([otherYard]);
    await o.account([yardId], { is_active: false, status: "inactive" });
    const receivingAccount = await o.account([]);
    await admin.yard.update({ where: { id: yardId }, data: { financial_account_id: receivingAccount } });

    const route = "/financial-title-settlement-batches";
    const olderDate = new Date(Date.now() - 1000).toISOString();
    const newerDate = new Date().toISOString();
    const older = await settle(actor, yardId, [item(await o.title(yardId, 10), part(10, account))], { occurred_at: olderDate });
    assert.equal(older.status, 201, JSON.stringify(older.body));
    const cashlessTitle = await o.title(yardId, 100);
    const partialPayment = await call(actor, "POST", "/financial-titles/" + cashlessTitle + "/pay", {
      ...part(15, account), yard_id: yardId, occurred_at: newerDate,
    });
    assert.equal(partialPayment.status, 201, JSON.stringify(partialPayment.body));

    // Abatimento positivo quita o título: a prévia não pode oferecer a diferença como saldo.
    const abatedTitle = await o.title(yardId, 100);
    const abatedPayment = await call(actor, "POST", "/financial-titles/" + abatedTitle + "/pay", {
      ...part(95, account), yard_id: yardId, occurred_at: newerDate,
      abatement_amount: 5, abatement_reason: "Desconto de conferência", client_action_id: randomUUID(),
    });
    assert.equal(abatedPayment.status, 201, JSON.stringify(abatedPayment.body));

    const byCheque = await o.title(yardId, 30);
    const reversible = await o.title(yardId, 12);
    const input = {
      yard_id: yardId, client_action_id: randomUUID(), occurred_at: newerDate, direction: "in",
      titles: [item(cashlessTitle, part(85, account)), item(reversible, part(12, account, "card")), item(byCheque, cheque(30, account))],
    };
    const before = await o.rows();
    assert.equal((await call(reader, "POST", route + "/preview", input)).status, 403);
    assert.equal((await call(writer, "GET", route)).status, 403);
    const abatedPreview = await call(actor, "POST", route + "/preview", {
      ...input, client_action_id: randomUUID(), titles: [item(abatedTitle, part(5, account))],
    });
    assert.deepEqual(reason(abatedPreview), [422, "title_already_paid"], JSON.stringify(abatedPreview.body));
    const preview = await call(actor, "POST", route + "/preview", input);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual(await o.rows(), before);
    const planned = preview.body.data;
    assert.equal(planned.total, 127);
    assert.deepEqual(planned.totalsByPaymentMethod, { pix: 85, card: 12, check: 30 });
    assert.deepEqual(planned.installments, [{ financialTitleId: cashlessTitle, remainingBalance: 0 }, { financialTitleId: reversible, remainingBalance: 0 }, { financialTitleId: byCheque, remainingBalance: 30 }]);
    assert.deepEqual(planned.accounts.map(({ id }: { id: string }) => id).sort(), [account, receivingAccount].sort());

    const saved = await call(actor, "POST", route, input);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.data.replayed, false);
    const path = route + "/" + saved.body.data.id;
    const detail = await call(reader, "GET", path);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    const lot = detail.body.data;
    assert.deepEqual([lot.yardId, lot.actorUserId, lot.occurredAt, lot.total, lot.status], [yardId, actor.userId, newerDate, 127, "registered"]);
    assert.deepEqual(lot.lines.map((line: { paymentMethod: string; chequeStatus?: string }) => [line.paymentMethod, line.chequeStatus]).sort(),
      [["card", undefined], ["check", "registered"], ["pix", undefined]]);
    assert.equal((await call(outsider, "GET", path)).status, 404);
    assert.equal((await call(outsider, "GET", route + "?yard_id=" + yardId)).status, 404);
    const invisible = await call(outsider, "GET", route);
    assert.equal(invisible.status, 200, JSON.stringify(invisible.body));
    assert.equal(invisible.body.data.pagination.total, 0);

    const page = await call(reader, "GET", route + "?yard_id=" + yardId + "&type=in&limit=1");
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.deepEqual(page.body.data.pagination, { limit: 1, offset: 0, total: 2 });
    assert.equal(page.body.data.items[0].id, saved.body.data.id);
    const next = await call(reader, "GET", route + "?limit=1&offset=1");
    assert.equal(next.body.data.items[0].id, older.body.data.id);
    const period = await call(reader, "GET", route + "?from=" + encodeURIComponent(newerDate));
    assert.deepEqual(period.body.data.items.map(({ id }: { id: string }) => id), [saved.body.data.id]);
    assert.equal((await call(reader, "GET", route + "?type=out")).body.data.pagination.total, 0);

    const reverse = (id: string) => call(actor, "POST", "/financial-entries/" + id + "/reverse", { reason: "Estorno de conferência" });
    const partial = await reverse(lot.lines.find(({ financialTitleId }: { financialTitleId: string }) => financialTitleId === reversible).id);
    assert.equal(partial.status, 201, JSON.stringify(partial.body));
    assert.equal((await call(reader, "GET", path)).body.data.status, "partially_reversed");
    const full = await reverse(older.body.data.entryIds[0]);
    assert.equal(full.status, 201, JSON.stringify(full.body));
    const reversed = await call(reader, "GET", route + "/" + older.body.data.id);
    assert.deepEqual([reversed.body.data.status, reversed.body.data.total, reversed.body.data.lines.length], ["reversed", 10, 1]);
  });

  test("T-LEITURA-DB-02 prévia recusa saídas acumuladas acima do saldo do caixa", async () => {
    const o = await organization();
    const yardId = await o.yard();
    const account = await o.account([yardId]);
    const actor = await o.user([yardId]);
    await o.open(actor, yardId, account, 50);
    const title = await o.title(yardId, 60, { direction: "payable" });
    const body = {
      yard_id: yardId, client_action_id: randomUUID(), occurred_at: new Date().toISOString(), direction: "out",
      titles: [item(title, part(30, account, "cash"), part(30, account, "cash"))],
    };
    const before = await o.rows();
    const base = "/financial-title-settlement-batches";
    assert.deepEqual(reason(await call(actor, "POST", base + "/preview", body)), [409, "cash_drawer_insufficient"]);
    assert.deepEqual(await o.rows(), before);
    assert.deepEqual(reason(await call(actor, "POST", base, body)), [409, "cash_drawer_insufficient"]);
    assert.deepEqual(await o.rows(), before);
  });
  test("T-J4-02 índices de proteção existem com a forma exata", async () => {
    const found = await admin.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname IN
        ('financial_settlement_batches_tenant_actor_action_active_key', 'financial_cash_sessions_one_open_per_yard_account_key') ORDER BY 1`,
    );
    assert.deepEqual(found.map((row) => row.indexdef), [
      "CREATE UNIQUE INDEX financial_cash_sessions_one_open_per_yard_account_key ON public.financial_cash_sessions USING btree (tenant_id, yard_id, account_id) WHERE (status = 'open'::text)",
      "CREATE UNIQUE INDEX financial_settlement_batches_tenant_actor_action_active_key ON public.financial_settlement_batches USING btree (tenant_id, actor_user_id, client_action_id)",
    ]);
  });

  test("T-J4-13 dois lotes com caixas invertidos terminam os dois", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const [a, b] = [await o.account([yardId]), await o.account([yardId])];
    await o.open(actor, yardId, a);
    await o.open(actor, yardId, b);
    const [t1, t2, t3, t4] = [await o.title(yardId), await o.title(yardId), await o.title(yardId), await o.title(yardId)];

    // A linha do pátio segurada para o primeiro lote DEPOIS dos caixas e ANTES do primeiro INSERT (chave estrangeira).
    await holding((tx) => tx.$queryRaw`SELECT id FROM yards WHERE id = ${yardId}::uuid FOR UPDATE`, async (release) => {
      const first = settle(actor, yardId, [item(t1, part(100, a, "cash")), item(t2, part(100, b, "cash"))]);
      await blockedOn("financial_settlement_batches", "lote 1 no INSERT do lote");
      const second = settle(actor, yardId, [item(t3, part(100, b, "cash")), item(t4, part(100, a, "cash"))]);
      await blockedOn("financial_cash_sessions", "lote 2 nos caixas");
      assert.equal((await o.rows()).entries, 0, "quem espera, espera antes de gravar");
      await release();
      const replies = await Promise.all([first, second]);
      assert.deepEqual(replies.map((reply) => reply.status), [201, 201], JSON.stringify(replies.map((reply) => reply.body)));
    });
    assert.deepEqual(await o.rows(), { entries: 4, cheques: 0, batches: 2, paid: "400.00" });
  });

  test("T-J4-14 (ordem dos títulos) o lote que espera o título de menor id não segura o de maior", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const [low, high] = [await o.title(yardId), await o.title(yardId)].sort();
    await holding((tx) => tx.$queryRaw`SELECT id FROM financial_titles WHERE id = ${low}::uuid FOR UPDATE`, async (release) => {
      const waiting = settle(actor, yardId, [item(high!, part(100, a)), item(low!, part(100, a))]);
      await blockedOn("financial_titles", "lote no título de menor id");
      const free = await admin.$queryRaw<unknown[]>`SELECT id FROM financial_titles WHERE id = ${high}::uuid FOR UPDATE NOWAIT`;
      assert.equal(free.length, 1);
      await release();
      assert.equal((await waiting).status, 201);
    });
  });

  test("T-J4-14 lote e estorno ou baixa do mesmo título terminam os dois", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const pay = (id: string, amount: number) => call(actor, "POST", `/financial-titles/${id}/pay`, { account_id: a, yard_id: yardId, amount, payment_method: "pix" });
    // O lote segura o título e para no INSERT dele (linha do pátio); o outro espera em financial_titles, antes de gravar.
    const race = async (id: string, amount: number, other: () => Promise<Reply>): Promise<[Reply, Reply]> => {
      let replies!: [Reply, Reply];
      await holding((tx) => tx.$queryRaw`SELECT id FROM yards WHERE id = ${yardId}::uuid FOR UPDATE`, async (release) => {
        const batch = settle(actor, yardId, [item(id, part(amount, a))]);
        await blockedOn("financial_settlement_batches", "lote no INSERT do lote");
        const second = other();
        await blockedOn("financial_titles", "o segundo no título");
        await release();
        replies = await Promise.all([batch, second]);
      });
      return replies;
    };
    const paidOf = async (id: string) => Number((await admin.financialTitle.findFirstOrThrow({ where: { id } })).paid_amount);

    const t1 = await o.title(yardId);
    const [batch1, payment] = await race(t1, 100, () => pay(t1, 100));
    assert.equal(batch1.status, 201, JSON.stringify(batch1.body));
    assert.equal(payment.status, 422, JSON.stringify(payment.body));
    assert.equal(await paidOf(t1), 100);

    const t2 = await o.title(yardId);
    const partial = await pay(t2, 40);
    assert.equal(partial.status, 201, JSON.stringify(partial.body));
    const [batch2, reversal] = await race(t2, 60, () => call(actor, "POST", `/financial-entries/${partial.body.data.id}/reverse`));
    assert.deepEqual([batch2.status, reversal.status], [201, 201], JSON.stringify([batch2.body, reversal.body]));
    assert.equal(await paidOf(t2), 60, "pago = soma líquida");
  });

  test("T-J4-23 conflito nas 2 primeiras tentativas grava um lote só", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const name = `zz_j4_conflito_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    let failure: unknown;
    try {
      await runHarnessDdl(admin, `CREATE SEQUENCE ${name}_s`);
      // A sequência conta as tentativas e não volta no rollback; SECURITY DEFINER porque ela é do dono do arnês.
      await runHarnessDdl(admin, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$ BEGIN IF nextval('${name}_s') <= 2 THEN RAISE EXCEPTION 'conflito injetado' USING ERRCODE = '40P01'; END IF; RETURN NEW; END $f$`);
      await runHarnessDdl(admin, `CREATE TRIGGER ${name} AFTER INSERT ON financial_settlement_batches FOR EACH ROW WHEN (NEW.tenant_id = '${o.tenantId}'::uuid) EXECUTE FUNCTION ${name}()`);
      const reply = await settle(actor, yardId, [item(await o.title(yardId), part(100, a)), item(await o.title(yardId), part(50, a), part(50, a, "transfer"))]);
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      const [count] = await admin.$queryRawUnsafe<Array<{ n: number }>>(`SELECT last_value::int AS n FROM ${name}_s`);
      assert.equal(count!.n, 3, "duas desfeitas pelo banco e a terceira grava");
      assert.deepEqual(await o.rows(), { entries: 3, cheques: 0, batches: 1, paid: "200.00" });
    } catch (error) {
      failure = error;
    } finally {
      await dropHarnessObjects(admin, failure, [`DROP TRIGGER IF EXISTS ${name} ON financial_settlement_batches`, `DROP FUNCTION IF EXISTS ${name}()`, `DROP SEQUENCE IF EXISTS ${name}_s`]);
    }
    if (failure !== undefined) throw failure;
  });

  test("T-J4-16 a conta inativada durante o lote é vista, também quando só há cheque", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const id = await o.title(yardId);
    await holding((tx) => tx.$executeRaw`UPDATE financial_accounts SET is_active = false WHERE id = ${a}::uuid`, async (release) => {
      const waiting = settle(actor, yardId, [item(id, cheque(100, a))]);
      await blockedOn("financial_accounts", "lote na conta que está sendo inativada");
      await release();
      assert.deepEqual(reason(await waiting), [422, "account_inactive"]);
    });
    assert.deepEqual(await o.rows(), { entries: 0, cheques: 0, batches: 0, paid: "0.00" });
  });

  test("T-J4-15 lote em mês fechado não grava, nem fechando na corrida", async () => {
    const { acquirePeriodLockExclusive } = await import("../src/database/financial-period-lock.js");
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const close = (tx: any, period: string) =>
      tx.financialPeriodClose.create({ data: { tenant_id: o.tenantId, period, status: "closed", closed_by: actor.userId, closed_at: new Date() } });
    const id = await o.title(yardId);
    await holding(
      async (tx) => {
        await acquirePeriodLockExclusive(tx, o.tenantId, "2026-02");
        await close(tx, "2026-02");
      },
      async (release) => {
        const waiting = settle(actor, yardId, [item(id, part(100, a))], { occurred_at: "2026-02-15T15:00:00Z" });
        await blockedOn("pg_advisory_xact_lock_shared", "lote na trava do mês");
        await release();
        assert.deepEqual(reason(await waiting), [422, "period_closed"]);
      },
    );
    await o.refuse(actor, [item(id, part(60, a)), item(await o.title(yardId), cheque(100, a))].reverse(), yardId, [422, "period_closed"], { occurred_at: "2026-02-15T15:00:00Z" });
    assert.deepEqual(await o.rows(), { entries: 0, cheques: 0, batches: 0, paid: "0.00" });
  });

  test("T-J4-16 T-J4-18 conta inativa, título cancelado, pago ou com cheque pendente derrubam o lote inteiro", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const off = await o.account([yardId], { is_active: false, status: "inactive" });
    const good = await o.title(yardId);
    const withBad = async (id: string, bad: unknown, expected: [number, string]) => {
      await o.refuse(actor, [item(good, part(100, a)), item(id, bad)], yardId, expected);
    };
    await withBad(await o.title(yardId), part(100, off), [422, "account_inactive"]);
    await withBad(await o.title(yardId), cheque(100, off), [422, "account_inactive"]);
    await withBad(await o.title(yardId, 100, { status: "cancelled" }), part(100, a), [422, "title_cancelled"]);
    await withBad(await o.title(yardId, 100, { status: "paid", paid_amount: 100 }), part(100, a), [422, "title_already_paid"]);
    const pending = await o.title(yardId);
    assert.equal((await settle(actor, yardId, [item(pending, cheque(100, a))])).body.data.status, "pending_cheque");
    await withBad(pending, part(100, a), [422, "title_has_pending_cheque"]);
    await withBad(pending, cheque(100, a), [422, "title_has_pending_cheque"]);
  });

  test("T-J4-17 caixa fechado ou fechando na corrida recusa o lote inteiro", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const [t1, t2] = [await o.title(yardId), await o.title(yardId)];
    const titles = [item(t1, part(100, a)), item(t2, part(100, a, "cash"))];
    await o.refuse(actor, titles, yardId, [422, "cash_session_required"]);
    const session = await o.open(actor, yardId, a);
    await holding(
      (tx) =>
        tx.$executeRaw`UPDATE financial_cash_sessions SET status = 'closed', closed_by = ${actor.userId}::uuid, closed_at = now(),
          expected_amount = 0, counted_amount = 0, difference_amount = 0 WHERE id = ${session}::uuid`,
      async (release) => {
        const waiting = settle(actor, yardId, titles);
        await blockedOn("financial_cash_sessions", "lote no caixa que está fechando");
        await release();
        assert.deepEqual(reason(await waiting), [422, "cash_session_required"]);
      },
    );
    assert.deepEqual(await o.rows(), { entries: 0, cheques: 0, batches: 0, paid: "0.00" }, "a parte em Pix também não entra");
  });

  test("T-J4-05 o caixa serializa movimento e fechamento, e só existe um aberto", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const both = await Promise.all([1, 2].map(() => call(actor, "POST", "/financial-cash-sessions/open", { yard_id: yardId, account_id: a, opening_amount: 50 })));
    assert.deepEqual(both.map((reply) => reply.status).sort(), [201, 409]);
    const session = both.find((reply) => reply.status === 201)!.body.data.id as string;
    const id = await o.title(yardId);
    // Movimento primeiro: parado no INSERT, já com o caixa travado; o fechamento espera e o inclui.
    await holding((tx) => tx.$queryRaw`SELECT id FROM yards WHERE id = ${yardId}::uuid FOR UPDATE`, async (release) => {
      const movement = settle(actor, yardId, [item(id, part(100, a, "cash"))]);
      await blockedOn("financial_settlement_batches", "movimento no INSERT");
      const closing = call(actor, "POST", `/financial-cash-sessions/${session}/close`, { counted_amount: 150 });
      await blockedOn("financial_cash_sessions", "fechamento no caixa");
      await release();
      assert.equal((await movement).status, 201);
      const closed = await closing;
      assert.deepEqual([closed.status, closed.body.data.expected_amount, closed.body.data.difference_amount], [200, 150, 0]);
    });
    await o.refuse(actor, [item(await o.title(yardId), part(100, a, "cash"))], yardId, [422, "cash_session_required"]);
  });

  test("T-J4-10 diferença exige justificativa, e o fechamento não cria lançamento", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const session = await o.open(actor, yardId, a, 100);
    const close = (body: unknown) => call(actor, "POST", `/financial-cash-sessions/${session}/close`, body);
    assert.deepEqual(reason(await close({ counted_amount: 90 })), [422, "cash_session_difference_justification_required"]);
    assert.equal((await admin.financialCashSession.findUniqueOrThrow({ where: { id: session } })).status, "open");
    const closed = await close({ counted_amount: 90, difference_justification: "troco errado" });
    assert.deepEqual([closed.status, closed.body.data.difference_amount, closed.body.data.difference_justification], [200, -10, "troco errado"]);
    assert.equal((await o.rows()).entries, 0);
    assert.deepEqual(reason(await close({ counted_amount: 100 })), [404, "cash_session_not_found"]);
  });

  test("T-J4-19 T-J4-03 pátio fora do acesso e outra organização são iguais ao inexistente, em todas as rotas", async () => {
    const o = await organization();
    const b = await organization();
    const wide = await o.user("org");
    const wideB = await b.user("org");
    const [y1, y2, yB] = [await o.yard(), await o.yard(), await b.yard()];
    const restricted = await o.user([y1]);
    const a = await o.account([y1, y2]);
    const aB = await b.account([yB]);
    const [t2, tB] = [await o.title(y2), await b.title(yB)];

    const replies = [
      await o.refuse(restricted, [item(t2, part(100, a))], y2, [404, "title_not_found"]),
      await o.refuse(restricted, [item(t2, part(100, a))], y1, [404, "title_not_found"]),
      await o.refuse(restricted, [item(tB, part(100, aB))], yB, [404, "title_not_found"]),
      await o.refuse(wide, [item(tB, part(100, aB))], yB, [404, "title_not_found"]),
      await o.refuse(restricted, [item(randomUUID(), part(100, a))], y1, [404, "title_not_found"]),
      await o.refuse(restricted, [item(await o.title(null), part(100, a))], y1, [404, "title_not_found"]),
    ];
    assert.equal(new Set(replies.map((reply) => JSON.stringify(reply.body))).size, 1, "os 404 se distinguem");

    const entry = async (org: Actor, yard_id: string, account_id: string) => {
      const reply = await call(org, "POST", "/financial-entries", { yard_id, account_id, direction: "in", amount: 10, payment_method: "pix" });
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      return reply.body.data.id as string;
    };
    const [e1, e2, eB] = [await entry(wide, y1, a), await entry(wide, y2, a), await entry(wideB, yB, aB)];
    const legacy = (
      await admin.financialEntry.create({
        data: { tenant_id: o.tenantId, account_id: a, direction: "in", amount: 5, currency: "BRL", payment_method: "pix", occurred_at: new Date(), competencia: month },
      })
    ).id;
    const list = await call(restricted, "GET", "/financial-entries");
    assert.deepEqual(list.body.items.map((row: { id: string }) => row.id), [e1]);
    assert.equal((await call(wide, "GET", "/financial-entries")).body.pagination.total, 3, "a organização inteira vê o legado");
    for (const [method, suffix, body] of [["GET", "", undefined], ["PATCH", "", { description: "x" }], ["DELETE", "", undefined], ["POST", "/reverse", {}]] as const) {
      const seen = new Set<string>();
      for (const id of [e2, eB, legacy, randomUUID()]) {
        const reply = await call(restricted, method, `/financial-entries/${id}${suffix}`, body);
        assert.equal(reply.status, 404, `${method}${suffix} ${JSON.stringify(reply.body)}`);
        seen.add(JSON.stringify(reply.body));
      }
      assert.equal(seen.size, 1);
    }

    for (const [who, yard_id, account_id] of [[restricted, y2, a], [restricted, yB, aB]] as const) {
      const opened = await call(who, "POST", "/financial-cash-sessions/open", { yard_id, account_id, opening_amount: 0 });
      assert.equal(opened.status, 404);
      assert.equal((await call(who, "GET", `/financial-cash-sessions/current?yard_id=${yard_id}&account_id=${account_id}`)).status, 404);
    }
    const [s2, sB] = [await o.open(wide, y2, a), await b.open(wideB, yB, aB)];
    for (const id of [s2, sB, randomUUID()]) {
      const reply = await call(restricted, "POST", `/financial-cash-sessions/${id}/close`, { counted_amount: 0 });
      assert.deepEqual(reason(reply), [404, "cash_session_not_found"]);
    }
  });

  test("T-J4-09 saldo e extrato consolidados só para quem vê todos os pátios; lançamento novo carimba um pátio da conta", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const [y1, y2] = [await o.yard(), await o.yard()];
    const [only1, both, none] = [await o.user([y1]), await o.user([y1, y2]), await o.user([await o.yard()])];
    const [x, y] = [await o.account([y1, y2]), await o.account([y1])];
    const create = (who: Actor, extra: Record<string, unknown>) =>
      call(who, "POST", "/financial-entries", { account_id: x, direction: "in", amount: 10, payment_method: "pix", ...extra });
    assert.deepEqual(reason(await create(wide, {})), [400, "yard_id_required"]);
    assert.deepEqual(reason(await create(only1, { yard_id: y2 })), [404, "yard_not_found"]);
    assert.deepEqual(reason(await create(wide, { yard_id: randomUUID() })), [404, "yard_not_found"]);
    assert.deepEqual(reason(await create(wide, { yard_id: y2, account_id: y })), [422, "account_not_linked_to_yard"]);
    assert.equal((await o.rows()).entries, 0);
    for (const yard_id of [y1, y2]) assert.equal((await create(wide, { yard_id })).status, 201);

    const partial = await call(only1, "GET", `/financial-accounts/${x}/statement`);
    assert.deepEqual(
      [partial.body.data.consolidated, partial.body.data.items.map((row: any) => row.entry.yardId), partial.body.data.openingBalanceCents, partial.body.data.accountBalanceCents, partial.body.data.totals],
      [false, [y1], null, null, null],
    );
    assert.deepEqual([(await call(only1, "GET", `/financial-accounts/${x}/balance`)).body.data.balance], [null]);
    for (const who of [both, wide]) {
      const full = await call(who, "GET", `/financial-accounts/${x}/balance`);
      assert.deepEqual([full.body.data.consolidated, full.body.data.balance], [true, 20]);
    }
    const [hidden, ghost] = [await call(none, "GET", `/financial-accounts/${x}/balance`), await call(none, "GET", `/financial-accounts/${randomUUID()}/balance`)];
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden.body, ghost.body);
  });

  test("CA-01 outra pessoa não reutiliza a chave nem em títulos distintos", async () => {
    const o = await organization();
    const first = await o.user("org");
    const second = await o.user("org");
    const yard = await o.yard();
    const account = await o.account([yard]);
    const original = [item(await o.title(yard), part(100, account))];
    const other = [item(await o.title(yard), part(100, account))];
    const extra = { client_action_id: "entre-atores", occurred_at: new Date().toISOString() };
    assert.equal((await settle(first, yard, original, extra)).status, 201);
    for (const titles of [original, other]) {
      const reply = await o.refuse(second, titles, yard, [409, "client_action_collision"], extra);
      assert.equal(reply.body.data, undefined);
    }
  });

  test("CA-01 dois atores com títulos distintos disputam a mesma chave", async () => {
    const o = await organization();
    const yard = await o.yard();
    const account = await o.account([yard]);
    const actors = [await o.user("org"), await o.user("org")];
    const titles = [await o.title(yard), await o.title(yard)];
    const replies = await Promise.all(actors.map((actor, i) =>
      settle(actor, yard, [item(titles[i]!, part(100, account))], { client_action_id: "disputa" })));
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
    const refused = replies.find((reply) => reply.status === 409)!;
    assert.deepEqual(reason(refused), [409, "client_action_collision"]);
    assert.equal(refused.body.data, undefined);
    assert.deepEqual(await o.rows(), { entries: 1, cheques: 0, batches: 1, paid: "100.00" });
  });

  test("T-J4-20 mesmo comando ao mesmo tempo gera um lote e a mesma resposta", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const [t1, t2] = [await o.title(yardId), await o.title(yardId)];
    const extra = { client_action_id: "mesma", occurred_at: new Date().toISOString() };
    const send = () => settle(actor, yardId, [item(t1, part(100, a)), item(t2, cheque2)], extra);
    const cheque2 = cheque(100, a);
    const first = [t1, t2].sort()[0]!;
    await holding((tx) => tx.$queryRaw`SELECT id FROM financial_titles WHERE id = ${first}::uuid FOR UPDATE`, async (release) => {
      const both = [send(), send()];
      while ((await countBlockedStatements(admin, { applicationName: APP, fragment: "financial_titles" })) < 2) {
        await Promise.race([new Promise((resolve) => setImmediate(resolve)), Promise.all(both).then(() => assert.fail("um dos envios não esperou o título"))]);
      }
      await release();
      const replies = await Promise.all(both);
      assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 201], JSON.stringify(replies.map((reply) => reply.body)));
      const [x, y] = replies.map((reply) => ({ ...reply.body.data, replayed: null }));
      assert.deepEqual(x, y);
    });
    assert.deepEqual(await o.rows(), { entries: 1, cheques: 1, batches: 1, paid: "100.00" });
    await o.refuse(actor, [item(await o.title(yardId), part(100, a))], yardId, [409, "client_action_collision"], extra);

    // Mesma chave, títulos diferentes, ao mesmo tempo: não se encontram em trava nenhuma, e o índice único decide.
    const key = { client_action_id: "outra" };
    const [t3, t4] = [await o.title(yardId), await o.title(yardId)];
    const clash = await Promise.all([settle(actor, yardId, [item(t3, part(100, a))], key), settle(actor, yardId, [item(t4, part(100, a))], key)]);
    assert.deepEqual(clash.map((reply) => reply.status).sort(), [201, 409], JSON.stringify(clash.map((reply) => reply.body)));
  });

  /** Quitação do pátio pelo serviço real: processo com uma cobrança, na conta cadastrada do pátio. */
  async function yardSettlement(o: Awaited<ReturnType<typeof organization>>, actor: Actor, yardId: string, accountId: string, amount: string) {
    const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
    const charge = await createDefaultChargeService();
    await admin.yard.update({ where: { id: yardId }, data: { financial_account_id: accountId } });
    const [profile] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
      VALUES (${o.tenantId}::uuid, ${`Perfil ${randomUUID()}`}, 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`;
    const [process] = await admin.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, vehicle_model, vehicle_color, owner_name, status, entered_at, custody_seq_head, custody_hash_head)
      VALUES (${o.tenantId}::uuid, ${profile!.id}::uuid, ${yardId}::uuid, 'Autoridade', ${`J4P${randomUUID().slice(0, 6).replace(/-/g, "").toUpperCase()}`}, 'Modelo', 'Cinza', 'Proprietario Teste', 'ACTIVE_CUSTODY', ${new Date(Date.now() - 3_600_000)}, 1, ${"a".repeat(64)})
      RETURNING id`;
    const who = { ...actor, roles: ["manager"], permissions: ["charging:create", "charging:settle", "impound:read"] } as never;
    await charge.createManual(who, process!.id, { kind: "ADDITIONAL", quantity: "1", unit_amount: amount });
    return charge.settle(who, process!.id, { account_id: accountId, payment_method: "cash", amount, client_action_id: randomUUID() });
  }

  test("T-J4-22 com caixa aberto todo dinheiro do pátio entra nele", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const session = await o.open(actor, yardId, a, 100);
    const cash = { account_id: a, payment_method: "cash", yard_id: yardId };
    const ok = async (reply: Reply) => {
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      return reply.body.data;
    };
    await ok(await call(actor, "POST", "/financial-entries", { ...cash, direction: "in", amount: 5 }));
    await ok(await call(actor, "POST", "/financial-entries", { ...cash, direction: "out", amount: 7 }));
    const received = await ok(await call(actor, "POST", `/financial-titles/${await o.title(yardId)}/pay`, { ...cash, amount: 30 }));
    await ok(await call(actor, "POST", `/financial-titles/${await o.title(yardId, 100, { direction: "payable" })}/pay`, { ...cash, amount: 11 }));
    await ok(await settle(actor, yardId, [item(await o.title(yardId), part(60, a, "cash"), part(40, a))]));
    await ok(await settle(actor, yardId, [item(await o.title(yardId, 13, { direction: "payable" }), part(13, a, "cash"))], { direction: "out" }));
    await ok(await call(actor, "POST", `/financial-entries/${received.id}/reverse`, {}));
    await yardSettlement(o, actor, yardId, a, "150.00");

    const outside = await admin.financialEntry.findMany({ where: { tenant_id: o.tenantId, cash_session_id: null }, select: { payment_method: true } });
    assert.deepEqual(outside, [{ payment_method: "pix" }], "só o Pix fica fora do caixa");
    const closed = await call(actor, "POST", `/financial-cash-sessions/${session}/close`, { counted_amount: 284 });
    assert.deepEqual([closed.status, closed.body.data.expected_amount, closed.body.data.difference_amount], [200, 284, 0], "100+5-7+30-11+60-13-30+150");

    // O estorno de um lançamento de caixa fechado entra no caixa aberto agora, que tem saldo suficiente.
    const now = await o.open(actor, yardId, a, 5);
    const [older] = await admin.financialEntry.findMany({ where: { tenant_id: o.tenantId, amount: 5, direction: "in" } });
    const counter = await ok(await call(actor, "POST", `/financial-entries/${older!.id}/reverse`, {}));
    assert.deepEqual([counter.cashSessionId, counter.yardId], [now, yardId]);
  });

  test("estorno HTTP sem saldo recusa e preserva toda a gaveta", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const account = await o.account([yardId]);
    const session = await o.open(actor, yardId, account, 0);
    const cash = { account_id: account, payment_method: "cash", yard_id: yardId };
    const incoming = await call(actor, "POST", "/financial-entries", { ...cash, direction: "in", amount: 50 });
    assert.equal(incoming.status, 201, JSON.stringify(incoming.body));
    const outgoing = await call(actor, "POST", "/financial-entries", { ...cash, direction: "out", amount: 50 });
    assert.equal(outgoing.status, 201, JSON.stringify(outgoing.body));
    const before = await admin.financialEntry.findMany({ where: { tenant_id: o.tenantId, cash_session_id: session }, orderBy: { id: "asc" } });
    const rejected = await call(actor, "POST", `/financial-entries/${incoming.body.data.id}/reverse`, { reason: "Correção" });
    assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
    assert.equal(rejected.body.error.reason, "cash_drawer_insufficient");
    assert.deepEqual(await admin.financialEntry.findMany({ where: { tenant_id: o.tenantId, cash_session_id: session }, orderBy: { id: "asc" } }), before);
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: o.tenantId, reversal_of: incoming.body.data.id } }), 0);
  });

  test("T-J4-30 sem caixa só o recebimento é recusado", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const cash = { account_id: a, payment_method: "cash", yard_id: yardId };
    const receivable = await o.title(yardId);
    const was = await o.rows();
    for (const reply of [
      await call(actor, "POST", "/financial-entries", { ...cash, direction: "in", amount: 5 }),
      await call(actor, "POST", `/financial-titles/${receivable}/pay`, { ...cash, amount: 30 }),
      await settle(actor, yardId, [item(receivable, part(60, a), part(40, a, "cash"))]),
    ]) {
      assert.deepEqual(reason(reply), [422, "cash_session_required"]);
    }
    await assert.rejects(() => yardSettlement(o, actor, yardId, a, "150.00"), { statusCode: 422, reason: "cash_session_required" });
    assert.deepEqual(await o.rows(), was, "nenhum recebimento recusado gravou");

    const free = async (reply: Reply) => {
      assert.deepEqual([reply.status, reply.body.data.cashSessionId], [201, null], JSON.stringify(reply.body));
      return reply.body.data.id as string;
    };
    const expense = await free(await call(actor, "POST", "/financial-entries", { ...cash, direction: "out", amount: 7 }));
    await free(await call(actor, "POST", `/financial-titles/${await o.title(yardId, 11, { direction: "payable" })}/pay`, { ...cash, amount: 11 }));
    const supplier = await settle(actor, yardId, [item(await o.title(yardId, 13, { direction: "payable" }), part(13, a, "cash"))], { direction: "out" });
    assert.equal(supplier.status, 201, JSON.stringify(supplier.body));
    const income = (
      await admin.financialEntry.create({
        data: { tenant_id: o.tenantId, yard_id: yardId, account_id: a, direction: "in", amount: 5, currency: "BRL", payment_method: "cash", occurred_at: new Date(), competencia: month },
      })
    ).id;
    for (const id of [expense, income]) await free(await call(actor, "POST", `/financial-entries/${id}/reverse`, {}));
    assert.equal(await admin.financialEntry.count({ where: { tenant_id: o.tenantId, cash_session_id: { not: null } } }), 0);
  });

  test("T-J4-31 conta sem pátio segue como antes para quem vê a organização", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const [y1, y2] = [await o.yard(), await o.yard()];
    const only1 = await o.user([y1]);
    const [office, shared] = [await o.account([]), await o.account([y1, y2])];
    const create = (who: Actor, account_id: string, extra: Record<string, unknown> = {}) =>
      call(who, "POST", "/financial-entries", { account_id, direction: "in", amount: 10, payment_method: "cash", ...extra });
    const pay = async (who: Actor, direction: string, payment_method: string) =>
      call(who, "POST", `/financial-titles/${await o.title(null, 10, { direction })}/pay`, { account_id: office, amount: 10, payment_method });
    const was = await o.rows();
    assert.deepEqual(reason(await create(only1, office)), [400, "yard_id_required"]);
    assert.deepEqual(reason(await pay(only1, "receivable", "pix")), [404, "title_not_found"]); // B-SEG-FINANCEIRO-PATIO: título sem pátio
    for (const who of [wide, only1]) assert.deepEqual(reason(await create(who, shared)), [400, "yard_id_required"]);
    assert.deepEqual(await o.rows(), was);
    for (const method of ["cash", "pix"]) {
      const replies = [
        await create(wide, office, { payment_method: method }),
        await create(wide, office, { payment_method: method, direction: "out" }),
        await pay(wide, "receivable", method),
        await pay(wide, "payable", method),
      ];
      for (const reply of replies) {
        assert.deepEqual([reply.status, reply.body.data?.yardId, reply.body.data?.cashSessionId], [201, null, null], JSON.stringify(reply.body));
      }
    }
  });

  // B-SEG-FINANCEIRO-PATIO (C-07) — quem não vê o título não o paga: título sem pátio é só de quem vê a organização inteira.
  test("T-J4-32 título sem pátio só se paga por quem vê a organização inteira", async () => {
    const o = await organization();
    const [y1, y2] = [await o.yard(), await o.yard()];
    const [only1, nobody, wide] = [await o.user([y1]), await o.user([]), await o.user("org")];
    const [a1, a2, both, office] = [await o.account([y1]), await o.account([y2]), await o.account([y1, y2]), await o.account([])];
    const [old, ofY2] = [await o.title(null), await o.title(y2)];
    const pay = (who: Actor, titleId: string, account_id: string, extra: Record<string, unknown> = {}) =>
      call(who, "POST", `/financial-titles/${titleId}/pay`, { account_id, amount: 40, payment_method: "pix", ...extra });
    const byCheque = (who: Actor, account_id: string, extra: Record<string, unknown> = {}) =>
      call(who, "POST", "/cheques", { account_id, direction: "received", amount: 100, cheque_number: randomUUID().slice(0, 8), bank: "001", is_sight: true, ...extra });
    const was = await o.rows();
    for (const who of [only1, nobody]) {
      for (const account of [a1, a2, both, office]) assert.deepEqual(reason(await pay(who, old, account)), [404, "title_not_found"]);
    }
    assert.deepEqual(reason(await pay(only1, old, both, { yard_id: y2 })), [404, "title_not_found"]);
    assert.deepEqual(reason(await pay(only1, ofY2, both)), [404, "title_not_found"]);
    // E-2: registrar cheque segue o mesmo alcance; conta alheia responde como a inexistente.
    for (const extra of [{}, { title_id: old }]) assert.deepEqual(reason(await byCheque(only1, a2, extra)), [400, "invalid_account_reference"]);
    for (const [account, title_id] of [[a1, old], [both, ofY2]] as const) {
      assert.deepEqual(reason(await byCheque(only1, account, { title_id })), [400, "invalid_title_reference"]);
    }
    assert.deepEqual(await o.rows(), was, "nenhuma recusa gravou");

    const paid = await pay(wide, old, a1);
    assert.deepEqual([paid.status, paid.body.data?.yardId], [201, y1], JSON.stringify(paid.body));
    for (const [account, extra, yardId] of [[a1, { title_id: await o.title(null) }, y1], [a2, {}, y2]] as const) {
      const registered = await byCheque(wide, account, extra);
      assert.equal(registered.status, 201, JSON.stringify(registered.body));
      assert.equal((await admin.cheque.findUniqueOrThrow({ where: { id: registered.body.data.id } })).yard_id, yardId);
    }
  });

  test("T-J4-33 lista e detalhe do título trazem o pátio", async () => {
    const o = await organization();
    const actor = await o.user("org", [...FULL, "financial_titles:create"]);
    const yardId = await o.yard();
    const old = await o.title(null);
    const created = await call(actor, "POST", "/financial-titles", {
      account_id: await o.account([yardId]),
      direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 10, issue_date: `${month}-01`, due_date: `${month}-28`, yard_id: yardId,
    });
    assert.deepEqual([created.status, created.body.data?.yardId], [201, yardId], JSON.stringify(created.body));
    const detail = async (id: string) => (await call(actor, "GET", `/financial-titles/${id}`)).body.data.yardId;
    assert.deepEqual([await detail(created.body.data.id), await detail(old)], [yardId, null]);
    const list = (await call(actor, "GET", "/financial-titles")).body.items as Array<{ id: string; yardId: string | null }>;
    assert.deepEqual(new Map(list.map((row) => [row.id, row.yardId])), new Map([[created.body.data.id, yardId], [old, null]]));
  });

  test("T-J4-24 lote recusa o lado que o usuário não vê, e cheque sem a chave de cheque", async () => {
    const o = await organization();
    const full = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const [payable, receivable] = [await o.title(yardId, 100, { direction: "payable" }), await o.title(yardId)];
    const onlyReceivable = await o.user("org", ["financial_entries:create", "financial_receivables:read"]);
    const onlyPayable = await o.user("org", ["financial_entries:create", "financial_payables:read"]);
    const generalDenied = await o.user("org", ["financial_entries:create", "financial_titles:read"], ["financial_payables:read"]);
    const out = { direction: "out" };
    await o.refuse(onlyReceivable, [item(payable, part(100, a))], yardId, [403, "direction_forbidden"], out);
    await o.refuse(generalDenied, [item(payable, part(100, a))], yardId, [403, "direction_forbidden"], out);
    await o.refuse(onlyPayable, [item(receivable, part(100, a))], yardId, [403, "direction_forbidden"]);
    await o.refuse(onlyReceivable, [item(payable, part(100, a))], yardId, [403, "direction_forbidden"]);

    const extra = { ...out, client_action_id: "antes", occurred_at: new Date().toISOString() };
    const titles = [item(payable, part(100, a))];
    assert.equal((await settle(full, yardId, titles, extra)).status, 201);
    assert.equal((await settle(full, yardId, titles, extra)).status, 200);
    await admin.$executeRawUnsafe(
      "DELETE FROM user_permission_grants WHERE user_id = $1::uuid AND permission_id = (SELECT id FROM permissions WHERE key = 'financial_titles:read')",
      full.userId,
    );
    await o.refuse(full, titles, yardId, [403, "direction_forbidden"], extra);

    // E-1: o conjunto financeiro do perfil legacy_finance baixa em lote, mas não registra cheque.
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    const legacyKeys = ROLE_PERMISSIONS.legacy_finance.filter((key) => key.startsWith("financial_") || key.startsWith("cheques:"));
    // D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA: Cheques só leitura; criar continua recusado abaixo.
    assert.equal(legacyKeys.includes("financial_entries:create"), true);
    assert.deepEqual(legacyKeys.filter((key) => key.startsWith("cheques:")), ["cheques:read"]);
    const legacyFinance = await o.user("org", [...legacyKeys]);
    await o.refuse(legacyFinance, [item(receivable, cheque(100, a))], yardId, [403, "cheque_create_forbidden"]);
    assert.equal((await settle(legacyFinance, yardId, [item(receivable, part(100, a))])).status, 201);

    const reader = await o.user("org", ["financial_entries:read", "financial_titles:read"]);
    assert.equal((await settle(reader, yardId, [item(await o.title(yardId), part(100, a))])).status, 403);
  });

  test("T-J4-25 lote recusa categoria inativa, alheia, de outro tipo e inexistente", async () => {
    const o = await organization();
    const b = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const category = async (tenantId: string, kind: string, is_active: boolean) =>
      (await admin.financialCategory.create({ data: { tenant_id: tenantId, kind, name: `H ${randomUUID()}`, is_active, created_by: actor.userId, updated_by: actor.userId } })).id;
    const good = item(await o.title(yardId), part(100, a));
    for (const financial_category_id of [
      await category(o.tenantId, "HISTORICO", false),
      await category(b.tenantId, "HISTORICO", true),
      await category(o.tenantId, "ORIGEM", true),
      randomUUID(),
    ]) {
      await o.refuse(actor, [good, item(await o.title(yardId), part(100, a, "pix", { financial_category_id }))], yardId, [400, "invalid_financial_category_reference"]);
    }
    const ok = await category(o.tenantId, "HISTORICO", true);
    assert.equal((await settle(actor, yardId, [item(await o.title(yardId), part(100, a, "pix", { financial_category_id: ok }))])).status, 201);
  });

  test("T-J4-26 cem pagamentos gravam e cento e um são recusados", async (t) => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    await o.open(actor, yardId, a);
    const many = (count: number) => Promise.all(Array.from({ length: count }, () => o.title(yardId)));
    const hundred = await many(100);
    await o.refuse(actor, [...hundred, await o.title(yardId)].map((id) => item(id, part(100, a))), yardId, [422, "settlement_batch_too_large"]);
    for (const [label, titles] of [
      ["100x1", hundred.map((id) => item(id, part(100, a, "cash")))],
      ["10x10", (await many(10)).map((id) => item(id, ...Array.from({ length: 10 }, () => part(10, a))))],
    ] as const) {
      const started = performance.now();
      const reply = await settle(actor, yardId, titles);
      t.diagnostic(`C-16 ${label}: ${Math.round(performance.now() - started)} ms`);
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      assert.equal(reply.body.data.entryIds.length, 100);
    }
  });

  test("K-13 dois lotes de 100 na mesma conta e uma baixa no balcão esperando: nada pela metade", async (t) => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    await o.open(actor, yardId, a);
    const many = () => Promise.all(Array.from({ length: 100 }, () => o.title(yardId)));
    const [first, second, single] = [await many(), await many(), await o.title(yardId)];
    const batch = (ids: string[]) => settle(actor, yardId, ids.map((id) => item(id, part(100, a, "cash"))));
    const started = performance.now();
    const timed = async (label: string, reply: Promise<Reply>) => {
      const result = await reply;
      t.diagnostic(`E-2 ${label}: ${result.status} ${JSON.stringify(reason(result)[1] ?? null)} em ${Math.round(performance.now() - started)} ms`);
      return result;
    };
    const pay = call(actor, "POST", `/financial-titles/${single}/pay`, { account_id: a, amount: 100, payment_method: "cash" });
    const replies = await Promise.all([timed("lote 1", batch(first)), timed("lote 2", batch(second)), timed("baixa", pay)]);
    const done = replies.map((reply) => (reply.status === 201 ? 1 : 0));
    const entries = done[0]! * 100 + done[1]! * 100 + done[2]!;
    assert.deepEqual(await o.rows(), { entries, cheques: 0, batches: done[0]! + done[1]!, paid: `${entries * 100}.00` });
    for (const reply of replies.slice(0, 2)) assert.ok([201, 503].includes(reply.status), JSON.stringify(reply.body));
  });

  test("T-J4-27 prazo estourado não grava e a repetição grava uma vez", async () => {
    const { PrismaFinancialSettlementBatchUow } = await import("../src/modules/financial-entries/financial-settlement-batch-prisma.repository.js");
    const { FinancialSettlementBatchService } = await import("../src/modules/financial-entries/financial-settlement-batch.service.js");
    const o = await organization();
    const user = await o.user("org");
    const actor = { ...user, roles: [], permissions: FULL } as never;
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const raw = {
      yard_id: yardId, client_action_id: "prazo", occurred_at: new Date().toISOString(), direction: "in", titles: [item(await o.title(yardId), part(100, a))],
    };
    const budget = { maxWait: 5_000, timeout: 20_000, lockTimeoutMs: 15_000, statementTimeoutMs: 15_000 };
    const service = (override: Partial<typeof budget>) =>
      new FinancialSettlementBatchService(new PrismaFinancialSettlementBatchUow(role.client, { ...budget, ...override }));
    const yardLock = (tx: any) => tx.$queryRaw`SELECT id FROM yards WHERE id = ${yardId}::uuid FOR UPDATE`;

    // O prazo da transação (P2028): parado no INSERT até a transação dele passar do prazo, medido pelo próprio banco.
    await holding(yardLock, async (release) => {
      const late = assert.rejects(service({ timeout: 700 }).settleBatch(actor, raw), { statusCode: 503, reason: "settlement_batch_timeout" });
      await blockedOn("financial_settlement_batches", "lote no INSERT");
      for (;;) {
        const [row] = await admin.$queryRaw<Array<{ late: boolean }>>`
          SELECT coalesce(bool_and(clock_timestamp() - xact_start > interval '1500 milliseconds'), true) AS late
            FROM pg_stat_activity WHERE application_name = ${APP} AND state <> 'idle' AND xact_start IS NOT NULL`;
        if (row!.late) break;
      }
      await release();
      await late;
    });
    // A espera por trava (55P03).
    await holding(yardLock, async () => {
      await assert.rejects(service({ lockTimeoutMs: 300 }).settleBatch(actor, raw), { statusCode: 503, reason: "settlement_batch_timeout" });
    });
    assert.deepEqual(await o.rows(), { entries: 0, cheques: 0, batches: 0, paid: "0.00" });
    const saved = await service({}).settleBatch(actor, raw);
    assert.equal((await service({}).settleBatch(actor, raw)).id, saved.id);
    assert.deepEqual(await o.rows(), { entries: 1, cheques: 0, batches: 1, paid: "100.00" });
  });

  test("T-J4-28 dinheiro de caixa fechado não se exclui, nem fechando na corrida", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const session = await o.open(actor, yardId, a);
    const cash = async (amount: number) =>
      (await call(actor, "POST", "/financial-entries", { yard_id: yardId, account_id: a, direction: "in", amount, payment_method: "cash" })).body.data.id as string;
    const [gone, kept] = [await cash(77), await cash(26)];
    assert.equal((await call(actor, "DELETE", `/financial-entries/${gone}`)).status, 200);

    await holding(
      (tx) =>
        tx.$executeRaw`UPDATE financial_cash_sessions SET status = 'closed', closed_by = ${actor.userId}::uuid, closed_at = now(),
          expected_amount = 26, counted_amount = 26, difference_amount = 0 WHERE id = ${session}::uuid`,
      async (release) => {
        const waiting = call(actor, "DELETE", `/financial-entries/${kept}`);
        await blockedOn("financial_cash_sessions", "exclusão no caixa que está fechando");
        await release();
        assert.deepEqual(reason(await waiting), [409, "cash_session_closed"]);
      },
    );
    assert.deepEqual(reason(await call(actor, "DELETE", `/financial-entries/${kept}`)), [409, "cash_session_closed"]);
    const [sum] = await admin.$queryRawUnsafe<Array<{ total: string }>>(
      "SELECT coalesce(sum(amount), 0)::text AS total FROM financial_entries WHERE cash_session_id = $1::uuid AND deleted_at IS NULL",
      session,
    );
    assert.equal(sum!.total, "26.00");
    const now = await o.open(actor, yardId, a, 26);
    const counter = await call(actor, "POST", `/financial-entries/${kept}/reverse`, {});
    assert.deepEqual([counter.status, counter.body.data.cashSessionId], [201, now]);
  });

  test("T-J4-29 compensar e devolver cheque gravam o pátio, e só quem vê o pátio vê o dinheiro", async () => {
    const o = await organization();
    const wide = await o.user("org");
    const [y1, y2] = [await o.yard(), await o.yard()];
    const only1 = await o.user([y1]);
    const a = await o.account([y1, y2]);
    const cycle = async (id: string) => {
      assert.equal((await call(wide, "POST", `/cheques/${id}/deposit`, {})).status, 200);
      const cleared = await call(wide, "POST", `/cheques/${id}/clear`, {});
      assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
      const bounced = await call(wide, "POST", `/cheques/${id}/bounce`, { reason: "sem fundos" });
      assert.equal(bounced.status, 200, JSON.stringify(bounced.body));
      return [bounced.body.data.clearedEntryId, bounced.body.data.bounceEntryId] as string[];
    };
    const loose = (extra: Record<string, unknown>) =>
      call(wide, "POST", "/cheques", { account_id: a, direction: "received", amount: 100, cheque_number: randomUUID().slice(0, 8), bank: "001", is_sight: true, ...extra });
    const fromBatch = async (yardId: string) => (await settle(wide, yardId, [item(await o.title(yardId), cheque(100, a))])).body.data.chequeIds[0] as string;

    const mine = [...(await cycle(await fromBatch(y1))), ...(await cycle((await loose({ yard_id: y1 })).body.data.id))];
    const others = [...(await cycle(await fromBatch(y2))), ...(await cycle((await loose({ yard_id: y2 })).body.data.id))];
    assert.deepEqual(reason(await loose({})), [400, "yard_id_required"], "conta de dois pátios não decide");
    const listed = await call(only1, "GET", "/financial-entries");
    assert.deepEqual(listed.body.items.map((row: { id: string }) => row.id).sort(), [...mine].sort());
    for (const id of others) assert.equal((await call(only1, "GET", `/financial-entries/${id}`)).status, 404);
  });
}
