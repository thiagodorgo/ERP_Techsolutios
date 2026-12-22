// B-J4 (etapa A) — baixa agrupada, caixa do dia e pátio no PostgreSQL, pela rota HTTP, sob papel NOSUPERUSER NOBYPASSRLS.
// Não depende de seed: cria organizações, papéis, permissões e concessões próprias.
// As corridas são paradas por TRAVA de uma conexão externa, nunca por relógio: ela segura uma linha, o teste espera o
// produto ficar bloqueado nela (tests/helpers/pg-barrier.ts), confere o que já foi gravado e solta.
// Ficam para a etapa B, com os dois PRs do Financeiro na main: T-J4-14 (lote × estorno/baixa do mesmo título), T-J4-23
// (nova tentativa) e a metade do T-J4-16 em que a conta é inativada durante o lote.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, countBlockedStatements, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL?.trim();
const APP = buildApplicationName("b-j4-lote");
const FULL = [
  "financial_entries:read",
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
    const user = async (scopes: "org" | string[], permissions = FULL, denied: string[] = []): Promise<Actor> => {
      const userId = (await admin.user.create({ data: { tenant_id: tenantId, name: "F", email: `${randomUUID()}@example.invalid` } })).id;
      const roleRow = await admin.role.create({ data: { tenant_id: tenantId, key: "finance", name: `F ${userId}`, scope: "tenant" } }).catch(async () =>
        admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "finance" } }),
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
    const yard = async () => (await admin.yard.create({ data: { tenant_id: tenantId, name: `P ${randomUUID().slice(0, 6)}`, address: "x" } })).id;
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
                (SELECT coalesce(sum(paid_amount), 0)::text FROM financial_titles WHERE tenant_id = $1::uuid) AS paid`,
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
  const cheque = (amount: number, account_id: string) => part(amount, account_id, "check", { cheque: { bank: "001", cheque_number: randomUUID().slice(0, 8) } });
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

  test("T-J4-02 índices de proteção existem com a forma exata", async () => {
    const found = await admin.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname IN
        ('financial_settlement_batches_tenant_actor_action_active_key', 'financial_cash_sessions_one_open_per_yard_account_key') ORDER BY 1`,
    );
    assert.deepEqual(found.map((row) => row.indexdef), [
      "CREATE UNIQUE INDEX financial_cash_sessions_one_open_per_yard_account_key ON public.financial_cash_sessions USING btree (tenant_id, yard_id, account_id) WHERE (status = 'open'::text)",
      "CREATE UNIQUE INDEX financial_settlement_batches_tenant_actor_action_active_key ON public.financial_settlement_batches USING btree (tenant_id, actor_user_id, client_action_id) WHERE true",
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

  test("T-J4-22 toda porta em dinheiro grava o caixa, e sem caixa recusa", async () => {
    const o = await organization();
    const actor = await o.user("org");
    const yardId = await o.yard();
    const a = await o.account([yardId]);
    const cash = { account_id: a, payment_method: "cash", yard_id: yardId };
    const loose = () => call(actor, "POST", "/financial-entries", { ...cash, direction: "out", amount: 7 });
    const pay = async () => call(actor, "POST", `/financial-titles/${await o.title(yardId)}/pay`, { ...cash, amount: 30 });
    for (const reply of [await loose(), await pay()]) assert.deepEqual(reason(reply), [422, "cash_session_required"]);
    assert.deepEqual(await o.rows(), { entries: 0, cheques: 0, batches: 0, paid: "0.00" });

    const first = await o.open(actor, yardId, a, 100);
    assert.equal((await loose()).status, 201);
    const paid = await pay();
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal((await settle(actor, yardId, [item(await o.title(yardId), part(60, a, "cash"), part(40, a))])).status, 201);
    const stamped = await admin.financialEntry.findMany({ where: { tenant_id: o.tenantId }, select: { payment_method: true, cash_session_id: true } });
    assert.deepEqual(
      stamped.map((row) => [row.payment_method, row.cash_session_id]).sort(),
      [["cash", first], ["cash", first], ["cash", first], ["pix", null]].sort(),
    );
    const closed = await call(actor, "POST", `/financial-cash-sessions/${first}/close`, { counted_amount: 183 });
    assert.deepEqual([closed.status, closed.body.data.expected_amount], [200, 183], "100 + 30 + 60 - 7");

    // O estorno entra no caixa aberto AGORA; sem caixa aberto, é recusado.
    const reverse = () => call(actor, "POST", `/financial-entries/${paid.body.data.id}/reverse`, {});
    assert.deepEqual(reason(await reverse()), [422, "cash_session_required"]);
    const second = await o.open(actor, yardId, a);
    const counter = await reverse();
    assert.deepEqual([counter.status, counter.body.data.cashSessionId, counter.body.data.yardId], [201, second, yardId]);

    // Lançamento antigo sem pátio: o dinheiro dele nunca passou por caixa, e o estorno também não passa.
    await call(actor, "POST", `/financial-cash-sessions/${second}/close`, { counted_amount: 0, difference_justification: "estorno" });
    const legacy = await admin.financialEntry.create({
      data: { tenant_id: o.tenantId, account_id: a, direction: "in", amount: 5, currency: "BRL", payment_method: "cash", occurred_at: new Date(), competencia: month },
    });
    const old = await call(actor, "POST", `/financial-entries/${legacy.id}/reverse`, {});
    assert.deepEqual([old.status, old.body.data.cashSessionId, old.body.data.yardId], [201, null, null]);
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
    assert.ok(legacyKeys.includes("financial_entries:create") && !legacyKeys.some((key) => key.startsWith("cheques:")));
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
    assert.deepEqual(await o.rows(), { entries, cheques: 0, batches: done[0]! + done[1]!, paid: `${entries * 100}${entries ? ".00" : ""}` });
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
    assert.deepEqual(await o.rows(), { entries: 0, cheques: 0, batches: 0, paid: "0" });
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
    const now = await o.open(actor, yardId, a);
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
      call(wide, "POST", "/cheques", { account_id: a, direction: "received", amount: 100, cheque_number: "1", bank: "001", ...extra });
    const fromBatch = async (yardId: string) => (await settle(wide, yardId, [item(await o.title(yardId), cheque(100, a))])).body.data.chequeIds[0] as string;

    const mine = [...(await cycle(await fromBatch(y1))), ...(await cycle((await loose({ yard_id: y1 })).body.data.id))];
    const others = [...(await cycle(await fromBatch(y2))), ...(await cycle((await loose({})).body.data.id))];
    const listed = await call(only1, "GET", "/financial-entries");
    assert.deepEqual(listed.body.items.map((row: { id: string }) => row.id).sort(), [...mine].sort());
    for (const id of others) assert.equal((await call(only1, "GET", `/financial-entries/${id}`)).status, 404);
  });
}
