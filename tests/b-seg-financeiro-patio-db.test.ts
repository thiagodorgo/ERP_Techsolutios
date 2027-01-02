import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import { seedLedgerCharge } from "./helpers/payout-ledger-seed.js";
// B-SEG-FINANCEIRO-PATIO, parte A — cheque e título só do pátio de quem pede, no PostgreSQL, pela rota HTTP, sob papel
// NOSUPERUSER NOBYPASSRLS. Pátios 1 e 2 na mesma filial, e uma segunda organização. Toda recusa por pátio tem de ser
// IGUAL à do id inexistente (código, razão e mensagem) e não pode mudar nada no banco.
// Corrida é parada por TRAVA de outra conexão, nunca por relógio (tests/helpers/pg-barrier.ts).
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, createOrgWithUser, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedOrSettled, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { completarSegundoFator } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL?.trim();
const APP = buildApplicationName("fin-patio");
const APP_REVOGA = buildApplicationName("fin-patio-revoga");
const SOURCES = ["fuel-logs", "maintenance-orders", "fines", "insurance-policies"] as const;
type Source = (typeof SOURCES)[number];
const SOURCE_TYPE: Record<Source, string> = {
  "fuel-logs": "fuel_log",
  "maintenance-orders": "maintenance_order",
  fines: "fine",
  "insurance-policies": "insurance_policy",
};
const FULL = [
  "financial_entries:read", "financial_entries:create", "financial_entries:update", "financial_entries:reverse",
  "financial_titles:read", "financial_titles:create", "financial_titles:update", "financial_titles:delete",
  "cheques:read", "cheques:create", "cheques:update", "cheques:unlink_title",
  "suppliers:read", "suppliers:create", "customers:read", "customers:create",
  // B-SEG-FINANCEIRO-PATIO (F3/F4) — chaves das rotas novas montadas nesta suíte.
  "reports:read", "reports:money:read", "reports:export", "payouts:read", "screen:finance.payouts",
  "cost_centers:read", "financial_categories:read",
  "financial_accounts:read", "financial_accounts:create", "financial_accounts:update", "screen:finance.accounts",
  "financial_period:read", "financial_period:close", "financial_period:reopen",
];

if (!connectionString) {
  test("B-SEG-FINANCEIRO-PATIO no PostgreSQL", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";

  type Db = ReturnType<typeof createPrismaClient>;
  type Reply = { status: number; body: any };
  type Actor = { tenantId: string; userId: string };
  const admin: Db = createPrismaClient(connectionString);
  const revoga: Db = createPrismaClient(withApplicationName(connectionString, APP_REVOGA));
  let role: EphemeralRole;
  const servers: Server[] = [];
  let base = "";
  let appBase = "";
  const tenants: string[] = [];
  const month = new Date().toISOString().slice(0, 7);

  const listen = async (app: { listen(port: number, host: string): Server }): Promise<string> => {
    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  before(async () => {
    role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(withApplicationName(url, APP)));
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const posture = await admin.$queryRawUnsafe<unknown[]>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", role.roleName);
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const [{ default: express }, entries, cash, cheques, titles, payable, tenantContext, persistentRbac, summary, reports, classifications, accounts, periods] = await Promise.all([
      import("express"),
      import("../src/modules/financial-entries/index.js"),
      import("../src/modules/financial-cash-sessions/index.js"),
      import("../src/modules/cheques/index.js"),
      import("../src/modules/financial-titles/index.js"),
      import("../src/modules/financial-titles/payable-source.routes.js"),
      import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
      import("../src/modules/financial-summary/index.js"),
      import("../src/modules/reports/index.js"),
      import("../src/modules/registry/financial-classifications/index.js"),
      import("../src/modules/financial-accounts/index.js"),
      import("../src/modules/financial-period-closes/index.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      const actor = JSON.parse(request.header("x-test-actor")!) as Actor;
      request.actor = { ...actor, email: "fin@example.invalid", authType: "jwt", roles: [], permissions: [] } as typeof request.actor;
      next();
    });
    app.use("/api/v1", entries.createFinancialEntryRouter());
    app.use("/api/v1", cash.createFinancialCashSessionRouter());
    app.use("/api/v1", cheques.createChequeRouter());
    app.use("/api/v1", titles.createFinancialTitleRouter());
    // B-SEG-FINANCEIRO-PATIO (F3/F4) — as rotas de leitura/escrita que a parte B recorta.
    app.use("/api/v1", entries.createFinancialSettlementRouter());
    app.use("/api/v1", entries.createFinancialSettlementBatchRouter());
    app.use("/api/v1", summary.createFinancialSummaryRouter());
    app.use("/api/v1", reports.createReportRouter());
    app.use("/api/v1", (await import("../src/modules/payouts/payout.routes.js")).createPayoutRouter());
    app.use("/api/v1", classifications.createFinancialClassificationRouter());
    app.use("/api/v1", accounts.createFinancialAccountRouter());
    app.use("/api/v1", periods.createFinancialPeriodCloseRouter());
    app.use("/api/v1", (await import("../src/modules/fleet-cards/fleet-card.routes.js")).createFleetCardRouter());
    // A fábrica de produção das contas a pagar por origem, uma por módulo. A posse da fonte é do módulo dela e não é o que
    // se prova aqui: a fonte existe na organização e quem pede a vê.
    for (const source of SOURCES) {
      app.use(
        `/api/v1/${source}`,
        tenantContext.tenantContextMiddleware,
        persistentRbac.createPersistentRbacContextMiddleware(),
        payable.createPayableSourceRoutes({ sourceType: SOURCE_TYPE[source], resolveOwnership: async () => undefined }),
      );
    }
    base = `${await listen(app)}/api/v1`;

    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const store = new PrismaCoreSaasStore(
      admin,
      new repos.TenantRepository(admin),
      new repos.UserRepository(admin),
      new repos.RoleRepository(admin),
      new repos.UserRoleRepository(admin),
      new repos.AuditLogRepository(admin),
    );
    const core = new PrismaCoreSaasService(store, admin);
    // Depois das fábricas por origem: só a conferência do seguro é resolvida aqui.
    app.use("/api/v1", (await import("../src/modules/insurance-policies/index.js")).createInsurancePolicyRouter(core));
    appBase = await listen(createApp(core));
  });

  after(async () => {
    for (const server of servers) await closeServer(server);
    await role?.drop();
    await revoga.$disconnect();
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
  const ok = (reply: Reply, status = 200): any => {
    assert.equal(reply.status, status, JSON.stringify(reply.body));
    return reply.body.data ?? reply.body;
  };

  async function grant(actor: Actor, yardId: string | null): Promise<void> {
    await admin.userAccessScope.create({
      data: {
        tenant_id: actor.tenantId, user_id: actor.userId, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId,
        created_by: actor.userId, updated_by: actor.userId,
      },
    });
  }

  async function organization() {
    const slug = `fin-patio-${randomUUID()}`;
    const tenantId = (await admin.tenant.create({ data: { name: slug, slug, modules: ["finance"] } })).id;
    tenants.push(tenantId);
    const branchId = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: randomUUID().slice(0, 8) } })).id;
    // Papel só para o portão reconhecer um perfil: as permissões vêm por concessão individual.
    const roleId = (await admin.role.create({ data: { tenant_id: tenantId, key: "auditor", name: "F", scope: "tenant" } })).id;
    const yard = async () =>
      (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: `P ${randomUUID().slice(0, 6)}`, address: "x" } })).id;
    const user = async (scopes: "org" | string[], permissions = FULL): Promise<Actor> => {
      const userId = (await admin.user.create({ data: { tenant_id: tenantId, name: "F", email: `${randomUUID()}@example.invalid` } })).id;
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
      for (const key of permissions) {
        await admin.$executeRawUnsafe(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day', 'fin-patio', $2::uuid, $2::uuid)`,
          tenantId, userId, (await ensurePermission(admin, key)).id,
        );
      }
      for (const yardId of scopes === "org" ? [null] : scopes) await grant({ tenantId, userId }, yardId);
      return { tenantId, userId };
    };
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
    let nextChequeNumber = 0;
    const cheque = async (yardId: string | null, accountId: string, status = "registered", extra: Record<string, unknown> = {}) =>
      (
        await admin.cheque.create({
          data: {
            tenant_id: tenantId, yard_id: yardId, account_id: accountId, direction: "received", cheque_number: String(++nextChequeNumber), bank: "001",
            amount: 100, currency: "BRL", status, ...extra,
          },
        })
      ).id;
    /** Tudo o que uma recusa não pode mudar, linha a linha. */
    const snapshot = async () => {
      const rows: unknown[] = [];
      for (const table of ["financial_titles", "cheques", "financial_entries", "financial_title_launches", "financial_title_changes"]) {
        rows.push(await admin.$queryRawUnsafe(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE tenant_id = $1::uuid ORDER BY id`, tenantId));
      }
      return JSON.stringify(rows);
    };
    const unchanged = async (label: string, work: () => Promise<void>) => {
      const was = await snapshot();
      await work();
      assert.equal(await snapshot(), was, `${label}: algo mudou no banco`);
    };
    return { tenantId, yard, user, account, title, cheque, unchanged };
  }

  /** O pátio 1 (de quem pede), o pátio 2 e as contas: uma de cada, uma dividida e uma sem pátio. */
  async function world() {
    const o = await organization();
    const [y1, y2] = [await o.yard(), await o.yard()];
    const [a1, a2, both, office] = [await o.account([y1]), await o.account([y2]), await o.account([y1, y2]), await o.account([])];
    return { ...o, y1, y2, a1, a2, both, office, only1: await o.user([y1]), org: await o.user("org"), nobody: await o.user([]) };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const rawTitle = (extra: Record<string, unknown> = {}) => ({
    direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 90, issue_date: `${month}-01`, due_date: `${month}-28`, ...extra,
  });
  const rawParts = (extra: Record<string, unknown> = {}) => {
    const { amount: _amount, due_date: _due, ...rest } = rawTitle(extra);
    return { ...rest, total_amount: 100, installments: { count: 3, first_due_date: `${month}-28` } };
  };
  const rawCheque = (account_id: string, extra: Record<string, unknown> = {}) => ({
    account_id, direction: "received", amount: 100, cheque_number: randomUUID().slice(0, 8), bank: "001", is_sight: true, ...extra,
  });

  /** Segura uma trava numa conexão externa enquanto `body` roda, e solta no fim (ou quando `release` for chamado). */
  async function holding(lock: (tx: any) => Promise<unknown>, body: (release: () => Promise<void>, tx: any) => Promise<void>): Promise<void> {
    let open!: () => void;
    let locked!: (tx: unknown) => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const ready = new Promise<unknown>((resolve) => (locked = resolve));
    const transaction = admin.$transaction(
      async (tx) => {
        await lock(tx);
        locked(tx);
        await gate;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    const tx = await Promise.race([ready, transaction]);
    const release = async () => {
      open();
      await transaction;
    };
    try {
      await body(release, tx);
    } finally {
      await release();
    }
  }
  const blocked = (fragment: string, label: string, applicationName = APP) => waitForOwnBlockedStatement(admin, { applicationName, fragment, label });

  test("T-FP-01 lista e detalhe de cheque só do pátio de quem pede", async () => {
    const w = await world();
    const other = await organization();
    const mine = await w.cheque(w.y1, w.both);
    const hidden = [
      await w.cheque(w.y2, w.both), await w.cheque(null, w.both), await w.cheque(w.y2, w.both, "registered", { deleted_at: new Date() }),
      await other.cheque(null, await other.account([])),
    ];
    for (const query of ["", `?account_id=${w.both}`, "?include_deleted=true"]) {
      const list = ok(await call(w.only1, "GET", `/cheques${query}`));
      assert.deepEqual([list.items.map((row: any) => row.id), list.pagination.total], [[mine], 1], query);
    }
    const missing = await call(w.only1, "GET", `/cheques/${randomUUID()}`);
    assert.deepEqual(reason(missing), [404, "cheque_not_found"]);
    for (const id of hidden) assert.deepEqual(await call(w.only1, "GET", `/cheques/${id}`), missing);
    assert.equal(ok(await call(w.only1, "GET", `/cheques/${mine}`)).id, mine);
    assert.equal(ok(await call(w.org, "GET", "/cheques")).pagination.total, 3, "a organização vê os três vivos");
    assert.equal(ok(await call(w.nobody, "GET", "/cheques")).pagination.total, 0, "sem concessão, nada");
  });

  test("T-FP-02 nenhuma ação alcança cheque de outro pátio", async () => {
    const w = await world();
    const cheques = [
      await w.cheque(w.y2, w.both, "deposited", { title_id: await w.title(w.y2) }),
      await w.cheque(w.y2, w.both),
      await w.cheque(w.y2, w.both, "cleared"),
      await w.cheque(null, w.both),
      await w.cheque(null, w.both, "deposited"),
    ];
    const actions: Array<[string, string, unknown]> = [
      ["PATCH", "", { notes: "x" }],
      ["DELETE", "", undefined],
      ["POST", "/deposit", {}],
      ["POST", "/clear", { yard_id: w.y1 }],
      ["POST", "/bounce", { reason: "sem fundos", yard_id: w.y1 }],
      ["POST", "/cancel", {}],
      ["POST", "/unlink-title", { justification: "trocar o meio de pagamento" }],
    ];
    await w.unchanged("ações em cheque alheio", async () => {
      for (const [method, action, body] of actions) {
        const missing = await call(w.only1, method, `/cheques/${randomUUID()}${action}`, body);
        assert.deepEqual(reason(missing), [404, "cheque_not_found"], action);
        for (const id of cheques) assert.deepEqual(await call(w.only1, method, `/cheques/${id}${action}`, body), missing, `${method} ${action}`);
      }
    });
  });

  test("T-FP-03 cheque nasce com pátio ou é recusado", async () => {
    const w = await world();
    const inactive = await w.account([w.y2], { is_active: false });
    const foreignCurrency = await w.account([w.y2], { currency: "USD" });
    const hiddenTitles = [await w.title(w.y2), await w.title(null)];
    await w.unchanged("nascimento recusado", async () => {
      assert.deepEqual(reason(await call(w.only1, "POST", "/cheques", rawCheque(w.both))), [400, "yard_id_required"]);
      assert.deepEqual(reason(await call(w.org, "POST", "/cheques", rawCheque(w.both))), [400, "yard_id_required"]);
      const noAccount = await call(w.only1, "POST", "/cheques", rawCheque(randomUUID()));
      assert.deepEqual(reason(noAccount), [400, "invalid_account_reference"]);
      for (const account of [w.a2, w.office, inactive, foreignCurrency]) {
        assert.deepEqual(await call(w.only1, "POST", "/cheques", rawCheque(account)), noAccount, "conta alheia = inexistente, sem dizer situação nem moeda");
      }
      const noYard = await call(w.only1, "POST", "/cheques", rawCheque(w.both, { yard_id: randomUUID() }));
      assert.deepEqual(reason(noYard), [404, "yard_not_found"]);
      assert.deepEqual(await call(w.only1, "POST", "/cheques", rawCheque(w.both, { yard_id: w.y2 })), noYard);
      const noTitle = await call(w.only1, "POST", "/cheques", rawCheque(w.a1, { title_id: randomUUID() }));
      assert.deepEqual(reason(noTitle), [400, "invalid_title_reference"]);
      for (const title_id of hiddenTitles) assert.deepEqual(await call(w.only1, "POST", "/cheques", rawCheque(w.a1, { title_id })), noTitle);
    });
    const yardOf = async (reply: Reply) => (await admin.cheque.findUniqueOrThrow({ where: { id: ok(reply, 201).id } })).yard_id;
    assert.equal(await yardOf(await call(w.only1, "POST", "/cheques", rawCheque(w.a1))), w.y1);
    assert.equal(await yardOf(await call(w.only1, "POST", "/cheques", rawCheque(w.both, { yard_id: w.y1 }))), w.y1);
    assert.equal(await yardOf(await call(w.org, "POST", "/cheques", rawCheque(w.office))), null, "conta sem pátio, organização");
    assert.equal(ok(await call(w.only1, "GET", "/cheques")).pagination.total, 2, "quem registrou vê o que registrou");
  });

  test("T-FP-04 cheque antigo compensa e volta com um pátio", async () => {
    const w = await world();
    const money = async (id: string) => {
      const row = await admin.cheque.findUniqueOrThrow({ where: { id } });
      const ids = [row.cleared_entry_id, row.bounce_entry_id].filter((entryId): entryId is string => entryId !== null);
      const entries = await admin.financialEntry.findMany({ where: { id: { in: ids } } });
      return [row.status, row.yard_id, ...entries.map((entry) => entry.yard_id)];
    };
    const single = await w.cheque(null, w.a1, "deposited");
    ok(await call(w.org, "POST", `/cheques/${single}/clear`));
    assert.deepEqual(await money(single), ["cleared", w.y1, w.y1]);
    ok(await call(w.only1, "POST", `/cheques/${single}/bounce`, { reason: "sem fundos" }));
    assert.deepEqual(await money(single), ["bounced", w.y1, w.y1, w.y1], "a devolução cai no mesmo pátio");

    const divided = await w.cheque(null, w.both, "deposited");
    const old = await w.cheque(null, w.both, "cleared");
    await w.unchanged("conta de dois pátios sem escolha", async () => {
      assert.deepEqual(reason(await call(w.org, "POST", `/cheques/${divided}/clear`)), [400, "yard_id_required"]);
      assert.deepEqual(reason(await call(w.org, "POST", `/cheques/${old}/bounce`, { reason: "sem fundos" })), [400, "yard_id_required"]);
    });
    ok(await call(w.org, "POST", `/cheques/${divided}/clear`, { yard_id: w.y2 }));
    assert.deepEqual(await money(divided), ["cleared", w.y2, w.y2]);
    ok(await call(w.org, "POST", `/cheques/${old}/bounce`, { reason: "sem fundos", yard_id: w.y1 }));
    assert.deepEqual(await money(old), ["bounced", w.y1, w.y1], "compensado antes de existir pátio");
    const office = await w.cheque(null, w.office, "deposited");
    ok(await call(w.org, "POST", `/cheques/${office}/clear`));
    assert.deepEqual(await money(office), ["cleared", null, null], "conta sem pátio segue sem pátio");

    // Cheque do pátio 1 ligado a título que ainda não tem pátio: compensar e devolver recusam igual, e nada muda.
    const waiting = await w.cheque(w.y1, w.a1, "deposited", { title_id: await w.title(null) });
    const cleared = await w.cheque(w.y1, w.a1, "cleared", { title_id: await w.title(null, 100, { paid_amount: 100, status: "paid" }) });
    await w.unchanged("título sem pátio", async () => {
      const refusal = await call(w.only1, "POST", `/cheques/${waiting}/clear`);
      assert.deepEqual(reason(refusal), [422, "title_yard_pending"], JSON.stringify(refusal.body));
      assert.deepEqual(await call(w.only1, "POST", `/cheques/${cleared}/bounce`, { reason: "sem fundos" }), refusal);
    });
    ok(await call(w.org, "POST", `/cheques/${waiting}/clear`));
    ok(await call(w.org, "POST", `/cheques/${cleared}/bounce`, { reason: "sem fundos" }));
  });

  test("T-FP-05 concessão retirada no meio da compensação ou da alteração", async () => {
    const w = await world();
    const me = w.only1;
    const targets: Array<[string, () => Promise<string>, (id: string) => Promise<Reply>, string]> = [
      ["compensar", () => w.cheque(w.y1, w.a1, "deposited"), (id) => call(me, "POST", `/cheques/${id}/clear`), "cheque_not_found"],
      ["devolver o compensado", () => w.cheque(w.y1, w.a1, "cleared"), (id) => call(me, "POST", `/cheques/${id}/bounce`, { reason: "x" }), "cheque_not_found"],
      ["alterar título", () => w.title(w.y1), (id) => call(me, "PATCH", `/financial-titles/${id}`, { amount: 55 }), "title_not_found"],
      ["mudar situação", () => w.title(w.y1), (id) => call(me, "PATCH", `/financial-titles/${id}/status`, { status: "cancelled" }), "title_not_found"],
      ["excluir título", () => w.title(w.y1), (id) => call(me, "DELETE", `/financial-titles/${id}`), "title_not_found"],
    ];
    for (const [label, seed, act, notFound] of targets) {
      // Retirada ANTES da releitura: o pedido já passou da primeira conferência e espera na linha da pessoa.
      const id = await seed();
      await w.unchanged(`${label}: retirada antes`, async () => {
        await holding(
          (tx) => tx.$queryRaw`SELECT id FROM users WHERE id = ${me.userId}::uuid FOR NO KEY UPDATE`,
          async (release, tx) => {
            const waiting = act(id);
            await blocked("fin-patio scope-lock", `${label} na linha da pessoa`);
            await tx.userAccessScope.deleteMany({ where: { user_id: me.userId } });
            await release();
            assert.deepEqual(reason(await waiting), [404, notFound], label);
          },
        );
      });
      await grant(me, w.y1);
    }

    // Retirada DEPOIS: ela espera a escrita, que termina e vale.
    const [deposited, edited] = [await w.cheque(w.y1, w.a1, "deposited"), await w.title(w.y1)];
    const writes: Array<[string, string, string, string, () => Promise<Reply>]> = [
      ["compensar", "yards", w.y1, "financial_entries", () => call(me, "POST", `/cheques/${deposited}/clear`)],
      ["alterar título", "financial_titles", edited, "financial_titles", () => call(me, "PATCH", `/financial-titles/${edited}`, { amount: 55 })],
    ];
    for (const [label, table, rowId, waitsOn, act] of writes) {
      await holding(
        (tx) => tx.$queryRawUnsafe(`SELECT id FROM ${table} WHERE id = $1::uuid FOR UPDATE`, rowId),
        async (release) => {
          const writing = act();
          await blocked(waitsOn, `${label} depois da trava da pessoa`);
          const revoking = revoga.$transaction(
            async (tx) => {
              await tx.$queryRaw`SELECT id FROM users WHERE id = ${me.userId}::uuid FOR NO KEY UPDATE /* retirada */`;
              await tx.userAccessScope.deleteMany({ where: { user_id: me.userId } });
            },
            { timeout: 30_000 },
          );
          await blocked("/* retirada */", `${label}: a retirada espera`, APP_REVOGA);
          await release();
          ok(await writing);
          await revoking;
        },
      );
      await grant(me, w.y1);
    }
    assert.equal((await admin.cheque.findUniqueOrThrow({ where: { id: deposited } })).status, "cleared");
    assert.equal(Number((await admin.financialTitle.findUniqueOrThrow({ where: { id: edited } })).amount), 55);
  });

  test("T-FP-06 lista, totais, detalhe e histórico de título só do pátio", async () => {
    const w = await world();
    const mine = await w.title(w.y1, 10.01, { document: "77", account_id: w.both });
    const dead = await w.title(w.y1, 5, { deleted_at: new Date() });
    const hidden = [
      await w.title(w.y2, 20.02, { document: "77", account_id: w.both }),
      await w.title(null, 40.04, { document: "77", account_id: w.both }),
      await w.title(w.y2, 3, { deleted_at: new Date() }),
      await (await organization()).title(null),
    ];
    const list = async (who: Actor, query: string) => {
      const body = ok(await call(who, "GET", `/financial-titles${query}`));
      return [body.items.map((row: any) => row.id).sort(), body.pagination.total, body.aggregate?.amountCents];
    };
    for (const query of ["", `?account_id=${w.both}`]) assert.deepEqual(await list(w.only1, query), [[mine], 1, undefined], query);
    assert.deepEqual(await list(w.only1, "?include_deleted=true"), [[mine, dead].sort(), 2, undefined]);
    for (const query of ["?view=receivable_open", "?view=receivable_open&search=77", `?view=receivable_open&account_id=${w.both}`]) {
      assert.deepEqual(await list(w.only1, query), [[mine], 1, 1001], query);
      assert.deepEqual((await list(w.org, query)).slice(1), [3, 7007], query);
      assert.deepEqual(await list(w.nobody, query), [[], 0, 0], query);
    }
    assert.deepEqual(await list(w.nobody, ""), [[], 0, undefined]);
    for (const path of ["", "/history"]) {
      const missing = await call(w.only1, "GET", `/financial-titles/${randomUUID()}${path}`);
      assert.deepEqual(reason(missing), [404, "title_not_found"]);
      for (const id of hidden) assert.deepEqual(await call(w.only1, "GET", `/financial-titles/${id}${path}`), missing, path);
      ok(await call(w.only1, "GET", `/financial-titles/${mine}${path}`));
    }
  });

  test("T-FP-07 nenhuma escrita alcança título de outro pátio", async () => {
    const w = await world();
    const [hidden, mine] = [[await w.title(w.y2), await w.title(null)], await w.title(w.y1)];
    // Quem só altera um lado também recebe 404, nunca o 403 que confirmaria o título.
    const oneSide = await w.user([w.y1], ["financial_payables:update", "financial_payables:delete", "financial_payables:read"]);
    const writes = [["PATCH", "", { amount: 1 }], ["PATCH", "/status", { status: "cancelled" }], ["DELETE", "", undefined]] as const;
    await w.unchanged("escritas em título alheio", async () => {
      for (const [method, path, body] of writes) {
        for (const who of [w.only1, oneSide]) {
          const missing = await call(who, method, `/financial-titles/${randomUUID()}${path}`, body);
          assert.deepEqual(reason(missing), [404, "title_not_found"]);
          for (const id of hidden) assert.deepEqual(await call(who, method, `/financial-titles/${id}${path}`, body), missing, `${method} ${path}`);
        }
      }
      const noAccount = await call(w.only1, "PATCH", `/financial-titles/${mine}`, { account_id: randomUUID() });
      assert.deepEqual(reason(noAccount), [400, "invalid_account_reference"]);
      for (const account_id of [w.a2, w.office]) assert.deepEqual(await call(w.only1, "PATCH", `/financial-titles/${mine}`, { account_id }), noAccount);
      assert.deepEqual(reason(await call(w.org, "PATCH", `/financial-titles/${mine}`, { account_id: w.a2 })), [422, "account_not_linked_to_yard"]);
    });
    assert.equal(ok(await call(w.only1, "PATCH", `/financial-titles/${mine}`, { account_id: w.both })).accountId, w.both);
  });

  test("T-FP-08 pagar título fora do alcance é sempre 404", async () => {
    const w = await world();
    const receives = await w.user([w.y1], ["financial_entries:create", "financial_entries:read", "financial_receivables:read"]);
    const [payable, noYard, mine] = [await w.title(w.y2, 100, { direction: "payable" }), await w.title(null), await w.title(w.y1)];
    const pay = (who: Actor, id: string, account_id: string, extra: Record<string, unknown> = {}) =>
      call(who, "POST", `/financial-titles/${id}/pay`, { account_id, amount: 40, payment_method: "pix", ...extra });
    await w.unchanged("pagamentos recusados", async () => {
      for (const who of [receives, w.only1]) {
        for (const extra of [{}, { yard_id: w.y1 }, { yard_id: w.y2 }, { client_action_id: "chave" }]) {
          const missing = await pay(who, randomUUID(), w.a1, extra);
          assert.deepEqual(reason(missing), [404, "title_not_found"]);
          for (const id of [payable, noYard]) assert.deepEqual(await pay(who, id, w.a1, extra), missing);
        }
      }
    });
    assert.equal(ok(await pay(w.org, noYard, w.a1), 201).yardId, w.y1, "a organização paga o título sem pátio");
    assert.equal(ok(await pay(w.only1, mine, w.a1), 201).yardId, w.y1);
    // O estorno passa pelo título: a baixa de título sem pátio só a organização desfaz.
    const ofOrg = await admin.financialEntry.findFirstOrThrow({ where: { title_id: noYard } });
    assert.deepEqual(reason(await call(w.only1, "POST", `/financial-entries/${ofOrg.id}/reverse`)), [404, "title_not_found"]);
    ok(await call(w.org, "POST", `/financial-entries/${ofOrg.id}/reverse`), 201);
  });

  const postTitle = (who: Actor, extra: Record<string, unknown> = {}) => call(who, "POST", "/financial-titles", rawTitle(extra));
  const postParts = (who: Actor, extra: Record<string, unknown> = {}) =>
    call(who, "POST", "/financial-titles/installments", rawParts({ client_action_id: randomUUID(), ...extra }));
  const preview = (who: Actor, extra: Record<string, unknown> = {}) => call(who, "POST", "/financial-titles/installments/preview", rawParts(extra));

  test("T-FP-09 título novo leva o pátio certo", async () => {
    const w = await world();
    const two = await w.user([w.y1, w.y2]);
    // Quem tem um pátio usa o dele; quem tem dois escolhe; a organização decide se é despesa geral.
    assert.equal(ok(await postTitle(w.only1, { account_id: w.both }), 201).yardId, w.y1);
    assert.equal(ok(await postTitle(w.only1, { account_id: w.both, party_name: undefined, party: { name: "Cliente novo", document: "52998224725", phone: "11999990000" } }), 201).yardId, w.y1);
    assert.equal(ok(await postTitle(w.only1, { account_id: w.both }), 201).yardId, w.y1);
    assert.equal(ok(await postTitle(w.only1, { account_id: w.both, client_action_id: randomUUID() }), 201).yardId, w.y1);
    assert.deepEqual(ok(await postParts(w.only1, { account_id: w.both }), 201).titles.map((row: any) => row.yardId), [w.y1, w.y1, w.y1]);
    assert.equal(ok(await postTitle(two, { account_id: w.both, yard_id: w.y2 }), 201).yardId, w.y2);
    assert.equal(ok(await postTitle(two, { account_id: w.a2 }), 201).yardId, w.y2, "o único pátio da conta");
    assert.equal(ok(await postTitle(w.org, { account_id: w.office }), 201).yardId, null);
    assert.equal(ok(await postTitle(w.org, { account_id: w.a1 }), 201).yardId, w.y1);
    assert.equal(ok(await postTitle(w.org, { account_id: w.a1, yard_id: null }), 201).yardId, null, "nulo escrito é despesa geral");

    await w.unchanged("nascimento recusado", async () => {
      for (const send of [postTitle, postParts, preview]) {
        assert.deepEqual(reason(await send(two)), [400, "yard_id_required"]);
        assert.deepEqual(reason(await send(two, { account_id: w.both })), [400, "yard_id_required"]);
        assert.deepEqual(reason(await send(w.only1, { yard_id: null })), [400, "yard_id_required"]);
        assert.deepEqual(reason(await send(w.nobody)), [400, "yard_id_required"]);
        const noYard = await send(w.only1, { yard_id: randomUUID() });
        assert.deepEqual(reason(noYard), [404, "yard_not_found"]);
        assert.deepEqual(await send(w.only1, { yard_id: w.y2 }), noYard);
        for (const extra of [{}, { cost_center_id: randomUUID() }]) {
          const noAccount = await send(w.only1, { ...extra, account_id: randomUUID() });
          assert.equal(noAccount.status, 400);
          for (const account_id of [w.a2, w.office]) assert.deepEqual(await send(w.only1, { ...extra, account_id }), noAccount, "conta alheia = inexistente");
        }
        assert.deepEqual(reason(await send(w.only1, { account_id: w.a2 })), [400, "invalid_account_reference"]);
        assert.deepEqual(reason(await send(two, { account_id: w.a1, yard_id: w.y2 })), [422, "account_not_linked_to_yard"]);
      }
    });

    // A mesma chave com outro pátio é conflito.
    const key = randomUUID();
    const first = ok(await postTitle(two, { client_action_id: key, account_id: w.both, yard_id: w.y1 }), 201);
    assert.equal(ok(await postTitle(two, { client_action_id: key, account_id: w.both, yard_id: w.y1.toUpperCase() })).id, first.id);
    assert.deepEqual(reason(await postTitle(two, { client_action_id: key, account_id: w.both, yard_id: w.y2 })), [409, "client_action_conflict"]);
    assert.deepEqual(reason(await postTitle(two, { client_action_id: key, account_id: w.both })), [409, "client_action_conflict"]);

    // E título que saiu do alcance nunca volta, nas leituras fora da transação.
    const mover = await w.user([w.y1]);
    const [asked, derived, derivedParts, legacy] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    ok(await postTitle(mover, { client_action_id: asked, account_id: w.both, yard_id: w.y1 }), 201);
    ok(await postTitle(mover, { client_action_id: derived, account_id: w.a1 }), 201);
    ok(await postParts(mover, { account_id: w.a1, client_action_id: derivedParts }), 201);
    await w.title(w.y1, 90, { created_by: mover.userId, client_action_id: legacy });
    const repeats = () => Promise.all([
      postTitle(mover, { client_action_id: derived, account_id: w.a1 }),
      postParts(mover, { account_id: w.a1, client_action_id: derivedParts }),
      postTitle(mover, { client_action_id: legacy }),
    ]);
    for (const reply of await repeats()) assert.equal(reply.status, 200, "controle: no alcance, a repetição devolve o gravado");
    await admin.userAccessScope.deleteMany({ where: { user_id: mover.userId } });
    await grant(mover, w.y2);
    await w.unchanged("repetição depois de perder o pátio", async () => {
      assert.deepEqual(reason(await postTitle(mover, { client_action_id: asked, account_id: w.both, yard_id: w.y1 })), [404, "yard_not_found"]);
      for (const reply of await repeats()) {
        assert.deepEqual(reason(reply), [409, "client_action_conflict"], JSON.stringify(reply.body));
        assert.equal(reply.body.data, undefined);
      }
    });
  });

  test("T-FP-09 (corrida) o vencedor da mesma chave fora do alcance não volta", async () => {
    const w = await world();
    for (const [path, body, count] of [["/financial-titles", rawTitle({ account_id: w.both }), 1], ["/financial-titles/installments", rawParts({ account_id: w.both }), 3]] as const) {
      const sample = randomUUID();
      ok(await call(w.only1, "POST", path, { ...body, client_action_id: sample }), 201);
      const known = await admin.financialTitleLaunch.findFirstOrThrow({ where: { tenant_id: w.tenantId, client_action_id: sample } });
      for (const [yardId, expected] of [[w.y1, [200, undefined]], [w.y2, [409, "client_action_conflict"]]] as const) {
        const client_action_id = randomUUID();
        // O vencedor já gravou e ainda não confirmou: quem perde passa da leitura rápida e espera no índice da chave.
        await holding(
          async (tx) => {
            const launch = await tx.financialTitleLaunch.create({
              data: {
                tenant_id: w.tenantId, direction: "receivable", installments_count: count, total_amount: known.total_amount, client_action_id,
                request_fingerprint: known.request_fingerprint, created_by: w.only1.userId,
              },
            });
            for (let number = 1; number <= count; number += 1) {
              await tx.financialTitle.create({
                data: {
                  tenant_id: w.tenantId, yard_id: yardId, direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 30, currency: "BRL",
                  issue_date: new Date(), due_date: new Date(), paid_amount: 0, status: "open", competencia: month,
                  launch_id: launch.id, installment_number: number, installment_total: count, created_by: w.only1.userId,
                },
              });
            }
          },
          async (release) => {
            const loser = call(w.only1, "POST", path, { ...body, client_action_id });
            await blocked("financial_title_launches", "quem perde a chave");
            await release();
            assert.deepEqual(reason(await loser), expected, path);
          },
        );
      }
    }
  });

  test("T-FP-10 conta a pagar por origem segue o pátio do título", async () => {
    const w = await world();
    const two = await w.user([w.y1, w.y2]);
    const raw = (extra: Record<string, unknown> = {}) => ({ ...rawTitle(), party_type: "other", party_name: "Fornecedor", ...extra });
    for (const source of SOURCES) {
      const path = (id: string) => `/${source}/${id}/payable`;
      const [mine, theirs, general, empty] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      assert.equal(ok(await call(w.only1, "POST", path(mine), raw()), 201).yardId, w.y1);
      assert.equal(ok(await call(two, "POST", path(theirs), raw({ yard_id: w.y2 })), 201).yardId, w.y2);
      assert.equal(ok(await call(w.org, "POST", path(general), raw({ yard_id: null })), 201).yardId, null);
      await w.unchanged(source, async () => {
        assert.deepEqual(reason(await call(two, "POST", path(empty), raw())), [400, "yard_id_required"]);
        assert.deepEqual(reason(await call(w.only1, "POST", path(empty), raw({ yard_id: w.y2 }))), [404, "yard_not_found"]);
        const [none, missing] = [await call(w.only1, "GET", path(empty)), await call(w.only1, "DELETE", path(empty))];
        assert.deepEqual([none.body, reason(missing)], [{ data: null }, [404, "title_not_found"]]);
        for (const id of [theirs, general]) {
          assert.deepEqual(await call(w.only1, "GET", path(id)), none);
          assert.deepEqual(await call(w.only1, "DELETE", path(id)), missing);
          assert.deepEqual(reason(await call(w.only1, "POST", path(id), raw())), [409, "source_already_launched"], "a origem é visível; o título, não");
        }
      });
      assert.equal(ok(await call(w.only1, "GET", path(mine))).yardId, w.y1);
      ok(await call(w.only1, "DELETE", path(mine)));
      if (source === "fines") {
        // O "ou um, ou outro" da multa não se recorta: a dívida lançada em outro pátio continua impedindo a segunda.
        const { createDefaultFinancialTitleService } = await import("../src/modules/financial-titles/index.js");
        const service = await createDefaultFinancialTitleService();
        const guard = await service.findActiveBySource({ ...w.only1, roles: [], permissions: [] }, SOURCE_TYPE[source], theirs, "payable");
        assert.equal(guard?.sourceId, theirs);
      }
    }
  });

  // ---- T-FP-11 a 16: F3 (listas com totais) e F4 (contas e meses). ----

  test("T-FP-11 recebidos e pagos só do pátio, linhas e soma", async () => {
    const w = await world();
    const [mine, theirs, noYard] = [await w.title(w.y1, 100.5), await w.title(w.y2, 200.25), await w.title(null, 50)];
    for (const [id, accountId, amount] of [[mine, w.a1, 100.5], [theirs, w.a2, 200.25], [noYard, w.a1, 50]] as const) {
      ok(await call(w.org, "POST", `/financial-titles/${id}/pay`, { account_id: accountId, amount, payment_method: "pix" }), 201);
    }
    const list = async (who: Actor) => ok(await call(who, "GET", "/financial-settlements?view=received"));
    const restricted = await list(w.only1);
    assert.deepEqual([restricted.items.map((row: any) => row.titleId).sort(), restricted.aggregate], [[mine], { count: 1, amountCents: 10050 }]);
    const whole = await list(w.org);
    assert.equal(whole.aggregate.count, 3);
    assert.equal(whole.aggregate.amountCents, 10050 + 20025 + 5000);
    assert.equal((await list(w.nobody)).aggregate.count, 0, "sem concessão, nada");
  });

  test("T-FP-12 resumo do pátio, e painel do grupo igual", async () => {
    const w = await world();
    const mine = await w.title(w.y1, 100.5);
    const theirs = await w.title(w.y2, 200.25);
    await w.title(null, 50);
    const summary = async (who: Actor) => ok(await call(who, "GET", "/financial-summary"));
    const restricted = await summary(w.only1);
    assert.equal(restricted.receivable.openAmount, 100.5, "a receber só do pátio 1");
    assert.equal(restricted.receivable.openCount, 1);
    assert.equal(restricted.cash.consolidated, false, "a conta dividida fica fora do caixa");
    assert.equal(restricted.cash.accountCount, 1, "só a conta do pátio 1 entra no caixa");
    const whole = await summary(w.org);
    assert.equal(whole.receivable.openAmount, 350.75, "a organização soma os três");
    assert.equal("consolidated" in whole.cash, false, "quem vê tudo recebe o resumo com as chaves de sempre");
    assert.equal(whole.cash.accountCount, 4, "as quatro contas da organização (a1, a2, both e office)");
    const nobody = await summary(w.nobody);
    assert.equal(nobody.receivable.openCount, 0, "sem concessão, nada a receber");
    assert.equal(nobody.cash.accountCount, 0, "sem concessão, nenhuma conta no caixa");
  });

  test("T-FP-13 relatório e exportação não seguem a conta dividida", async () => {
    const w = await world();
    const [y1Title, y2Title] = [
      await w.title(w.y1, 10.01, { account_id: w.both, document: "DOC-Y1" }),
      await w.title(w.y2, 20.02, { account_id: w.both, document: "DOC-Y2" }),
    ];
    const list = async (who: Actor, query = "") => ok(await call(who, "GET", `/reports/financial-titles?view=receivable_open${query}`));
    // Conta de dois pátios: só o título do pátio 1 aparece, na tela E no arquivo.
    const restricted = await list(w.only1);
    assert.deepEqual([restricted.items.map((row: any) => row.id).sort(), restricted.total, restricted.totalAmount], [[y1Title], 1, "10.01"]);
    const whole = await list(w.org);
    assert.deepEqual([whole.items.map((row: any) => row.id).sort(), whole.total, whole.totalAmount], [[y1Title, y2Title].sort(), 2, "30.03"], "a organização vê os dois");
    // O filtro de pátio usa o pátio do título: o alheio é 403 e o próprio segue.
    assert.equal(ok(await call(w.only1, "GET", `/reports/financial-titles?view=receivable_open&yard_id=${w.y1}`)).total, 1);
    assert.deepEqual(reason(await call(w.only1, "GET", `/reports/financial-titles?view=receivable_open&yard_id=${w.y2}`)), [403, "scope_forbidden"]);
    // Exportação: o CSV traz só o documento do pátio 1.
    const file = await fetch(`${base}/reports/financial-titles/export?view=receivable_open&format=csv`, { headers: { "x-test-actor": JSON.stringify(w.only1) } });
    const text = await file.text();
    assert.equal(file.status, 200, text.slice(0, 300));
    assert.ok(text.includes("DOC-Y1"), "o arquivo tem o título do pátio 1");
    assert.ok(!text.includes("DOC-Y2"), "o arquivo não vaza o título do pátio 2 na conta dividida");

    // EB-2: equipe não amplia dinheiro. O título do pátio 2 nasce de uma OS da equipe E; quem só tem a equipe o vê (o
    // vínculo existe), e quem tem o pátio 1 MAIS a mesma equipe continua vendo só o pátio 1.
    const team = (await admin.team.create({ data: { tenant_id: w.tenantId, name: `Equipe ${randomUUID()}` } })).id;
    const order = (await admin.workOrder.create({ data: { tenant_id: w.tenantId, code: `OS-${randomUUID()}`, title: "EB-2", team_id: team } })).id;
    const teamTitle = await w.title(w.y2, 40.04, { work_order_id: order });
    const withTeam = async (yards: string[]) => {
      const who = await w.user(yards);
      await admin.userAccessScope.create({
        data: { tenant_id: w.tenantId, user_id: who.userId, scope_type: "TEAM", team_id: team, created_by: who.userId, updated_by: who.userId },
      });
      return who;
    };
    const ids = async (who: Actor) => (await list(who)).items.map((row: any) => row.id).sort();
    assert.deepEqual(await ids(await withTeam([])), [teamTitle], "controle: só a equipe alcança o título da OS dela");
    assert.deepEqual(await ids(await withTeam([w.y1])), [y1Title], "com pátio, a equipe não traz o título do pátio 2");
  });

  test("T-FP-14 uso e sugestão de classificação só do pátio", async () => {
    const w = await world();
    const cc = (await admin.costCenter.create({ data: { tenant_id: w.tenantId, name: "Operação" } })).id;
    const party = randomUUID();
    await w.title(w.y1, 100, { cost_center_id: cc, party_id: party });
    await w.title(w.y2, 200, { cost_center_id: cc, party_id: party });
    await w.title(null, 50, { cost_center_id: cc, party_id: party });
    const usage = async (who: Actor) => ok(await call(who, "GET", "/cost-centers/usage?direction=receivable"));
    const row = (body: any) => body.items.find((item: any) => item.id === cc);
    assert.equal(row(await usage(w.only1)).openAmountCents, "10000", "soma aberta sem o pátio 2");
    assert.equal(row(await usage(w.org)).openAmountCents, "35000", "a organização soma os três");
    const suggest = async (who: Actor) => ok(await call(who, "GET", `/financial-categories/suggestion?party_type=customer&party_id=${party}`));
    assert.equal((await suggest(w.only1)).costCenter.id, cc, "sugestão sem o pátio 2");
    assert.equal((await suggest(w.org)).costCenter.id, cc);
  });

  test("T-FP-15 contas: vê as do pátio, não altera a dividida", async () => {
    const w = await world();
    const list = ok(await call(w.only1, "GET", "/financial-accounts"));
    assert.deepEqual([list.items.map((a: any) => a.id).sort(), list.pagination.total], [[w.a1, w.both].sort(), 2]);
    const byId = (id: string) => list.items.find((a: any) => a.id === id);
    assert.equal(byId(w.a1).openingBalance, 0, "a conta inteira mostra a abertura");
    assert.equal(byId(w.both).openingBalance, null, "a dividida esconde a abertura");
    assert.equal(ok(await call(w.only1, "GET", `/financial-accounts/${w.both}`)).openingBalance, null);
    for (const id of [w.a2, w.office]) assert.deepEqual(reason(await call(w.only1, "GET", `/financial-accounts/${id}`)), [404, "account_not_found"]);
    await w.unchanged("alterar/inativar a dividida e criar", async () => {
      assert.deepEqual(reason(await call(w.only1, "PATCH", `/financial-accounts/${w.both}`, { name: "outro" })), [403, "account_scope_forbidden"]);
      assert.deepEqual(reason(await call(w.only1, "DELETE", `/financial-accounts/${w.both}`)), [403, "account_scope_forbidden"]);
      for (const id of [w.a2, w.office]) {
        assert.deepEqual(reason(await call(w.only1, "PATCH", `/financial-accounts/${id}`, { name: "x" })), [404, "account_not_found"], "alheia = inexistente na escrita");
        assert.deepEqual(reason(await call(w.only1, "DELETE", `/financial-accounts/${id}`)), [404, "account_not_found"]);
      }
      assert.deepEqual(reason(await call(w.only1, "POST", "/financial-accounts", { name: "nova", kind: "cash", currency: "BRL", opening_balance: 1 })), [403, "organization_scope_required"]);
    });
    ok(await call(w.only1, "PATCH", `/financial-accounts/${w.a1}`, { name: "Renomeada" }));
    assert.equal(ok(await call(w.org, "GET", "/financial-accounts")).pagination.total, 4, "a organização vê as quatro contas");

    // A guarda do saldo de abertura, dos dois lados: a organização recebe o 422 da conta com lançamento e altera as demais,
    // com pátio, dividida ou sem pátio; o restrito recebe o 404 na conta que não alcança, sem saber se ela tem lançamento.
    for (const [yard_id, account_id] of [[w.y1, w.a1], [w.y2, w.a2]]) {
      ok(await call(w.org, "POST", "/financial-entries", { yard_id, account_id, direction: "in", amount: 10, payment_method: "pix" }), 201);
    }
    const abertura = { opening_balance: 5 };
    assert.deepEqual(reason(await call(w.org, "PATCH", `/financial-accounts/${w.a2}`, abertura)), [422, "account_has_movements"]);
    assert.deepEqual(reason(await call(w.only1, "PATCH", `/financial-accounts/${w.a1}`, abertura)), [422, "account_has_movements"]);
    assert.deepEqual(reason(await call(w.only1, "PATCH", `/financial-accounts/${w.a2}`, abertura)), [404, "account_not_found"]);
    for (const id of [w.both, w.office]) assert.equal(ok(await call(w.org, "PATCH", `/financial-accounts/${id}`, abertura)).openingBalance, 5);
    ok(await call(w.org, "DELETE", `/financial-accounts/${w.office}`));
  });

  test("T-FP-16 mês: situação para todos, valores e fechamento só da organização", async () => {
    const w = await world();
    const period = month;
    ok(await call(w.org, "POST", `/financial-periods/${period}/close`, {}), 200);
    const list = ok(await call(w.only1, "GET", "/financial-periods"));
    assert.deepEqual([list.pagination.total, list.items[0]?.status], [1, "closed"]);
    const status = ok(await call(w.only1, "GET", `/financial-periods/${period}`));
    assert.equal(status.status, "closed");
    assert.equal(status.snapshot, null, "o retrato fica nulo ao restrito");
    assert.deepEqual(status.snapshotHistory, []);
    assert.equal(status.checklist, null, "as pendências ficam nulas ao restrito");
    const whole = ok(await call(w.org, "GET", `/financial-periods/${period}`));
    assert.notEqual(whole.snapshot, null, "a organização vê o retrato");
    assert.notEqual(whole.checklist, null, "a organização vê as pendências");
    await w.unchanged("fechar/reabrir recusados ao restrito", async () => {
      assert.deepEqual(reason(await call(w.only1, "POST", `/financial-periods/${period}/reopen`, { reason: "x" })), [403, "organization_scope_required"]);
      assert.deepEqual(reason(await call(w.only1, "POST", `/financial-periods/${month}/close`, {})), [403, "organization_scope_required"]);
    });
    assert.equal(ok(await call(w.org, "GET", `/financial-periods/${period}`)).status, "closed", "o mês segue fechado");
  });

  test("T-FP-17 concessão retirada no meio do estorno, da exclusão e do lote", async () => {
    const w = await world();
    const me = w.only1;
    const avulso = () =>
      call(me, "POST", "/financial-entries", { yard_id: w.y1, account_id: w.a1, direction: "in", amount: 10, payment_method: "pix" });

    // Estorno: a releitura presa da pessoa vê a retirada ANTES da escrita e recusa como inexistente.
    const estornado = ok(await avulso(), 201).id;
    await w.unchanged("estorno: retirada antes", async () => {
      await holding(lockUser(me.userId), async (release, tx) => {
        const waiting = call(me, "POST", `/financial-entries/${estornado}/reverse`, {});
        await blocked("fin-patio scope-lock", "estorno na linha da pessoa");
        await tx.userAccessScope.deleteMany({ where: { user_id: me.userId } });
        await release();
        assert.deepEqual(reason(await waiting), [404, "entry_not_found"]);
      });
    });
    await grant(me, w.y1);

    // Exclusão: mesma releitura.
    const excluido = ok(await avulso(), 201).id;
    await w.unchanged("exclusão: retirada antes", async () => {
      await holding(lockUser(me.userId), async (release, tx) => {
        const waiting = call(me, "DELETE", `/financial-entries/${excluido}`);
        await blocked("fin-patio scope-lock", "exclusão na linha da pessoa");
        await tx.userAccessScope.deleteMany({ where: { user_id: me.userId } });
        await release();
        assert.deepEqual(reason(await waiting), [404, "entry_not_found"]);
      });
    });
    await grant(me, w.y1);

    // Lote: o pátio é re-lido dentro da transação; retirada antes vira o 404 do título.
    const titulo = await w.title(w.y1);
    await w.unchanged("lote: retirada antes", async () => {
      await holding(lockUser(me.userId), async (release, tx) => {
        const waiting = call(me, "POST", "/financial-title-settlement-batches", {
          yard_id: w.y1, client_action_id: randomUUID(), occurred_at: new Date().toISOString(), direction: "in",
          titles: [{ financial_title_id: titulo, parts: [{ amount: 40, account_id: w.a1, payment_method: "pix" }] }],
        });
        await blocked("fin-patio scope-lock", "lote na linha da pessoa");
        await tx.userAccessScope.deleteMany({ where: { user_id: me.userId } });
        await release();
        assert.deepEqual(reason(await waiting), [404, "title_not_found"]);
      });
    });
  });

  // ---- T-FP-24 a 27: retirada de concessão nas escritas que faltavam, e a conta de outro pátio na baixa. ----
  const revokeAll = (userId: string) =>
    revoga.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE /* retirada */`;
        await tx.userAccessScope.deleteMany({ where: { user_id: userId } });
      },
      { timeout: 30_000 },
    );
  const lockUser = (userId: string) => (tx: any) => tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
  const pay = (who: Actor, id: string, account_id: string, extra: Record<string, unknown> = {}) =>
    call(who, "POST", `/financial-titles/${id}/pay`, { account_id, amount: 40, payment_method: "pix", ...extra });

  test("T-FP-24 concessão retirada no meio da baixa", async () => {
    const w = await world();
    const me = w.only1;
    // Retirada ANTES da releitura: a baixa passou da conferência de fora e espera na linha da pessoa.
    const before = await w.title(w.y1);
    await w.unchanged("baixa: retirada antes", async () => {
      await holding(lockUser(me.userId), async (release, tx) => {
        const waiting = pay(me, before, w.a1);
        await blocked("fin-patio scope-lock", "baixa na linha da pessoa");
        await tx.userAccessScope.deleteMany({ where: { user_id: me.userId } });
        await release();
        assert.deepEqual(reason(await waiting), [404, "title_not_found"]);
      });
    });
    await grant(me, w.y1);

    // Retirada DEPOIS: a baixa já leu o alcance e espera o título; a retirada espera a baixa, que vale.
    const after = await w.title(w.y1);
    await holding(
      (tx) => tx.$queryRaw`SELECT id FROM financial_titles WHERE id = ${after}::uuid FOR UPDATE`,
      async (release) => {
        const writing = pay(me, after, w.a1);
        await blocked("financial_titles", "baixa na linha do título");
        const revoking = revokeAll(me.userId);
        await blocked("/* retirada */", "a retirada espera a baixa", APP_REVOGA);
        await release();
        ok(await writing, 201);
        await revoking;
      },
    );
    assert.equal(await admin.financialEntry.count({ where: { title_id: after } }), 1);
  });

  test("T-FP-24 (impasse) baixa e compensação do cheque do mesmo título se serializam", async () => {
    const w = await world();
    const titleId = await w.title(w.y1);
    let chequeId = "";
    // FOR NO KEY UPDATE segura o FOR UPDATE da baixa e deixa o cheque nascer apontando para o título.
    await holding(
      (tx) => tx.$queryRaw`SELECT id FROM financial_titles WHERE id = ${titleId}::uuid FOR NO KEY UPDATE`,
      async (release) => {
        const paying = pay(w.only1, titleId, w.a1);
        await blocked("financial_titles", "baixa na linha do título");
        chequeId = await w.cheque(w.y1, w.a1, "deposited", { title_id: titleId });
        const clearing = call(w.org, "POST", `/cheques/${chequeId}/clear`);
        await waitForOwnBlockedOrSettled(admin, {
          applicationName: APP, queryFragment: "financial_titles", minBlocked: 2, loser: clearing, label: "baixa e compensação na fila do título",
        });
        await release();
        assert.deepEqual(reason(await paying), [422, "title_has_pending_cheque"]);
        ok(await clearing);
      },
    );
    assert.equal((await admin.cheque.findUniqueOrThrow({ where: { id: chequeId } })).status, "cleared");
    assert.equal(await admin.financialEntry.count({ where: { title_id: titleId } }), 1, "um lançamento só, o da compensação");
  });

  test("T-FP-25 cheque antigo sem pátio: quem perdeu a organização no meio não move o dinheiro", async () => {
    const w = await world();
    const boss = await w.user("org");
    const demote = async (tx: any) => {
      await tx.userAccessScope.deleteMany({ where: { user_id: boss.userId } });
      await tx.userAccessScope.create({
        data: { tenant_id: boss.tenantId, user_id: boss.userId, scope_type: "YARD", yard_id: w.y1, created_by: boss.userId, updated_by: boss.userId },
      });
    };
    for (const [status, action] of [["deposited", "clear"], ["cleared", "bounce"]] as const) {
      for (const [account, body] of [[w.a1, {}], [w.both, { yard_id: w.y1 }]] as const) {
        const id = await w.cheque(null, account, status);
        await w.unchanged(`${action} do cheque sem pátio`, async () => {
          await holding(lockUser(boss.userId), async (release, tx) => {
            const waiting = call(boss, "POST", `/cheques/${id}/${action}`, { reason: "x", ...body });
            await blocked("fin-patio scope-lock", `${action} na linha da pessoa`);
            await demote(tx);
            await release();
            assert.deepEqual(reason(await waiting), [404, "cheque_not_found"], action);
          });
        });
        await admin.userAccessScope.deleteMany({ where: { user_id: boss.userId } });
        await grant(boss, null);
      }
    }
  });

  test("T-FP-26 quem perde a chave e o pátio durante a espera recebe conflito, sem dados", async () => {
    const w = await world();
    for (const [path, body, count] of [["/financial-titles", rawTitle({ account_id: w.both }), 1], ["/financial-titles/installments", rawParts({ account_id: w.both }), 3]] as const) {
      const sample = randomUUID();
      ok(await call(w.only1, "POST", path, { ...body, client_action_id: sample }), 201);
      const known = await admin.financialTitleLaunch.findFirstOrThrow({ where: { tenant_id: w.tenantId, client_action_id: sample } });
      const client_action_id = randomUUID();
      await holding(
        async (tx) => {
          const launch = await tx.financialTitleLaunch.create({
            data: {
              tenant_id: w.tenantId, direction: "receivable", installments_count: count, total_amount: known.total_amount, client_action_id,
              request_fingerprint: known.request_fingerprint, created_by: w.only1.userId,
            },
          });
          for (let number = 1; number <= count; number += 1) {
            await tx.financialTitle.create({
              data: {
                tenant_id: w.tenantId, yard_id: w.y1, direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 30, currency: "BRL",
                issue_date: new Date(), due_date: new Date(), paid_amount: 0, status: "open", competencia: month,
                launch_id: launch.id, installment_number: number, installment_total: count, created_by: w.only1.userId,
              },
            });
          }
        },
        async (release) => {
          const loser = call(w.only1, "POST", path, { ...body, client_action_id });
          await blocked("financial_title_launches", "quem perde a chave");
          await revokeAll(w.only1.userId);
          await release();
          const reply = await loser;
          assert.deepEqual(reason(reply), [409, "client_action_conflict"], `${path} ${JSON.stringify(reply.body)}`);
          assert.equal(reply.body.data, undefined);
        },
      );
      await grant(w.only1, w.y1);
    }
  });

  test("T-FP-27 conta de outro pátio na baixa responde como a inexistente; pátio em maiúsculas é o mesmo", async () => {
    const w = await world();
    const accounts = [w.a2, w.office, await w.account([w.y2], { is_active: false }), await w.account([w.y2], { currency: "USD" })];
    const mine = await w.title(w.y1);
    await w.unchanged("baixa com conta alheia", async () => {
      const missing = await pay(w.only1, mine, randomUUID());
      assert.deepEqual(reason(missing), [400, "invalid_account_reference"]);
      for (const account of accounts) assert.deepEqual(await pay(w.only1, mine, account), missing);
      for (const account of accounts) assert.deepEqual(await pay(w.only1, mine, account, { yard_id: w.y1 }), missing);
      assert.deepEqual(reason(await pay(w.org, mine, accounts[2])), [422, "account_inactive"], "controle: a organização vê a situação");
      assert.deepEqual(reason(await pay(w.only1, mine, w.a1, { yard_id: w.y2.toUpperCase() })), [404, "title_not_found"]);
    });
    assert.equal(ok(await pay(w.only1, mine, w.a1, { yard_id: w.y1.toUpperCase() }), 201).yardId, w.y1);
  });

  // ---- T-FP-19: uma sonda por rota PATIO. Quem é do pátio 1 usa o recurso do 2; a resposta tem de ser a do inexistente. ----
  type Probe = (w: World) => Promise<readonly [alien: Reply, missing: Reply]>;
  const byId = (method: string, path: (id: string) => string, seed: (w: World) => Promise<string>, body?: (w: World) => unknown): Probe => async (w) => [
    await call(w.only1, method, path(await seed(w)), body?.(w)),
    await call(w.only1, method, path(randomUUID()), body?.(w)),
  ];
  const chequeProbe = (method: string, action = "", status = "registered", body: unknown = undefined): Probe =>
    byId(method, (id) => `/cheques/${id}${action}`, (w) => w.cheque(w.y2, w.both, status), () => body);
  const titleProbe = (method: string, path = "", body?: (w: World) => unknown): Probe =>
    byId(method, (id) => `/financial-titles/${id}${path}`, (w) => w.title(w.y2), body);
  const listProbe = (path: string, seed: (w: World) => Promise<string>): Probe => async (w) => {
    const missing = await call(w.only1, "GET", path);
    await seed(w);
    return [await call(w.only1, "GET", path), missing];
  };
  // O uso lista o cadastro inteiro da organização, inclusive o zerado: o registro nasce antes da leitura de base, e o que se
  // prova é que o TÍTULO do pátio 2 não muda nada para quem é do pátio 1.
  const usageProbe = (path: string, register: (w: World) => Promise<Record<string, unknown>>): Probe => async (w) => {
    const link = await register(w);
    return listProbe(path, (world) => world.title(world.y2, 100, link))(w);
  };
  const birthProbe = (path: string, body: (account: string) => unknown): Probe => async (w) => [
    await call(w.only1, "POST", path, body(w.a2)),
    await call(w.only1, "POST", path, body(randomUUID())),
  ];
  const sourceTitle = (source: Source) => async (w: World): Promise<string> => {
    const id = randomUUID();
    await w.title(w.y2, 100, { direction: "payable", source_type: SOURCE_TYPE[source], source_id: id });
    return id;
  };
  const batchesRoute = "/financial-title-settlement-batches";
  const batchInput = (yard_id: string, financial_title_id: string, account_id: string) => ({
    yard_id, client_action_id: randomUUID(), occurred_at: new Date().toISOString(), direction: "in",
    titles: [{ financial_title_id, parts: [{ account_id, amount: 100, payment_method: "pix" }] }],
  });
  const seedBatch = async (w: World): Promise<string> => {
    const title = await w.title(w.y2);
    return ok(await call(w.org, "POST", batchesRoute, batchInput(w.y2, title, w.a2)), 201).id;
  };
  /** Compra no cartão da frota cuja conta é do pátio 2: a fatura inteira é dele. */
  async function otherInvoice(w: World): Promise<string> {
    const tenant_id = w.tenantId;
    const card = await admin.fleetCard.create({ data: {
      tenant_id, label: `Sonda ${randomUUID().replace(/\d/g, "x")}`, label_key: randomUUID(), operator_name: "Operadora", closing_day: 10, due_day: 20,
    } });
    const vehicle = await admin.vehicle.create({ data: { tenant_id, plate: randomUUID().slice(0, 7).toUpperCase(), model: "Sonda" } });
    const log = await admin.fuelLog.create({ data: {
      tenant_id, vehicle_id: vehicle.id, operator_id: w.org.userId, fueled_at: new Date("2026-07-01T12:00:00Z"), fuel_type: "diesel",
      liters: 10, total_value: 100, odometer: 1000, payment_mode: "fleet_card", payment_due_date: new Date("2026-07-20"), fleet_card_id: card.id,
    } });
    await w.title(w.y2, 100, { direction: "payable", source_type: "fuel_log", source_id: log.id });
    return card.id;
  }
  let payoutPlate = 1000;
  async function otherPayout(w: World) {
    const tenant_id = w.tenantId;
    const start = new Date("2025-01-01T00:00:00Z");
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id, name: randomUUID(), scope: "PUBLIC_AGREEMENT" } });
    const setting = await admin.tenantPayoutSetting.findFirst({ where: { tenant_id } });
    if (!setting) await admin.tenantPayoutSetting.create({ data: {
      tenant_id, invoice_tax_rate: "5", municipal_tax_rate: "2", valid_from: start,
    } });
    const actorId = w.org.userId;
    const organizationAccountRef = "fixture-organization";
    const organization = await admin.payoutRecipient.findFirst({ where: { tenant_id, kind: "ORGANIZATION" } }) ?? await admin.payoutRecipient.create({ data: {
      tenant_id, yard_id: null, kind: "ORGANIZATION", display_name: randomUUID(), effective_from: start, created_by: actorId, updated_by: actorId,
      status: "ACTIVE", payment_account_ref: organizationAccountRef, account_confirmed_at: start,
    } });
    const charge = await seedLedgerCharge(admin, role.client, {
      tenantId: tenant_id, jurisdictionId: profile.id, organizationId: organization.id, organizationAccountRef,
    }, w.y2, "REP" + String(++payoutPlate), start, new Date("2026-06-01T00:00:00Z"));
    await charge.settle("2026-07-10T15:00:00Z");
    return charge.chargeId;
  }
  /** Uma apólice a conferir em viatura do pátio 2 e outra em viatura sem base: as duas são da organização, nenhuma do pátio 1. */
  async function otherPolicies(w: World): Promise<string[]> {
    const tenant_id = w.tenantId;
    const ids: string[] = [];
    for (const base_yard_id of [w.y2, null]) {
      const vehicle = await admin.vehicle.create({ data: { tenant_id, plate: randomUUID().slice(0, 7).toUpperCase(), model: "Sonda", base_yard_id } });
      ids.push((await admin.insurancePolicy.create({ data: {
        tenant_id, vehicle_id: vehicle.id, seguradora: "Seguradora", numero_apolice: randomUUID(), valor: 1200,
        vigencia_inicio: new Date("2026-07-01T12:00:00Z"), vigencia_fim: new Date("2027-07-01T12:00:00Z"),
      } })).id);
    }
    return ids;
  }
  const SONDAS: Record<string, Probe> = {
    "GET /api/v1/insurance-policies/payable-review": async (w) => {
      const path = "/insurance-policies/payable-review";
      const missing = await call(w.only1, "GET", path);
      const ids = await otherPolicies(w);
      const seen = ok(await call(w.org, "GET", path)).needsInstallmentSchedule.map((row: { id: string }) => row.id);
      assert.deepEqual(seen.sort(), ids.sort(), "a organização confere a do pátio 2 e a sem pátio");
      return [await call(w.only1, "GET", path), missing];
    },
    "GET /api/v1/fleet-cards/invoices": async (w) => {
      const missing = await call(w.only1, "GET", "/fleet-cards/invoices");
      await otherInvoice(w);
      assert.ok(ok(await call(w.org, "GET", "/fleet-cards/invoices")).items.some((row: { yardId: string }) => row.yardId === w.y2));
      return [await call(w.only1, "GET", "/fleet-cards/invoices"), missing];
    },
    "GET /api/v1/fleet-cards/invoices/titles": async (w) => {
      const card = await otherInvoice(w);
      const path = (yard: string) => `/fleet-cards/invoices/titles?fleet_card_id=${card}&due_date=2026-07-20&yard_id=${yard}`;
      assert.equal(ok(await call(w.org, "GET", path(w.y2))).items.length, 1);
      return [await call(w.only1, "GET", path(w.y2)), await call(w.only1, "GET", path(randomUUID()))];
    },
    "GET /api/v1/payouts": listProbe("/payouts", otherPayout),
    "GET /api/v1/payouts/summary": listProbe("/payouts/summary", otherPayout),
    "GET /api/v1/payouts/:payoutId": byId("GET", (id) => `/payouts/${id}`, otherPayout),
    "GET /api/v1/payouts/reconciliation/:intentId": byId("GET", (id) => `/payouts/reconciliation/${id}`, async (w) =>
      (await admin.payoutCharge.findUniqueOrThrow({ where: { id: await otherPayout(w) } })).intent_id),
    "GET /api/v1/financial-title-settlement-batches": async (w) => {
      const missing = await call(w.only1, "GET", batchesRoute);
      const batchId = await seedBatch(w);
      const page = ok(await call(w.org, "GET", `${batchesRoute}?yard_id=${w.y2}`));
      assert.ok(page.items.some((row: { id: string }) => row.id === batchId));
      return [await call(w.only1, "GET", batchesRoute), missing];
    },
    "GET /api/v1/financial-title-settlement-batches/:settlementBatchId": async (w) => {
      const batchId = await seedBatch(w);
      const path = `${batchesRoute}/${batchId}`;
      assert.equal(ok(await call(w.org, "GET", path)).id, batchId);
      return [await call(w.only1, "GET", path), await call(w.only1, "GET", `${batchesRoute}/${randomUUID()}`)];
    },
    "POST /api/v1/financial-title-settlement-batches/preview": async (w) => {
      const title = await w.title(w.y2);
      const path = `${batchesRoute}/preview`;
      const input = batchInput(w.y2, title, w.a2);
      assert.equal(ok(await call(w.org, "POST", path, input)).total, 100);
      return [
        await call(w.only1, "POST", path, input),
        await call(w.only1, "POST", path, { ...input, yard_id: randomUUID() }),
      ];
    },
    "GET /api/v1/cheques": listProbe("/cheques", (w) => w.cheque(w.y2, w.both)),
    "GET /api/v1/cheques/:chequeId": chequeProbe("GET"),
    "POST /api/v1/cheques": birthProbe("/cheques", (account) => rawCheque(account)),
    "PATCH /api/v1/cheques/:chequeId": chequeProbe("PATCH", "", "registered", { notes: "x" }),
    "DELETE /api/v1/cheques/:chequeId": chequeProbe("DELETE"),
    "POST /api/v1/cheques/:chequeId/deposit": chequeProbe("POST", "/deposit"),
    "POST /api/v1/cheques/:chequeId/clear": chequeProbe("POST", "/clear", "deposited"),
    "POST /api/v1/cheques/:chequeId/bounce": chequeProbe("POST", "/bounce", "cleared", { reason: "sem fundos" }),
    "POST /api/v1/cheques/:chequeId/cancel": chequeProbe("POST", "/cancel"),
    "POST /api/v1/cheques/:chequeId/unlink-title": chequeProbe("POST", "/unlink-title", "registered", { justification: "trocar o meio de pagamento" }),
    "GET /api/v1/financial-titles": listProbe("/financial-titles?view=receivable_open", (w) => w.title(w.y2)),
    "GET /api/v1/financial-titles/:financialTitleId": titleProbe("GET"),
    "GET /api/v1/financial-titles/:financialTitleId/history": titleProbe("GET", "/history"),
    "POST /api/v1/financial-titles": birthProbe("/financial-titles", (account_id) => rawTitle({ account_id })),
    "POST /api/v1/financial-titles/installments": birthProbe("/financial-titles/installments", (account_id) => rawParts({ account_id, client_action_id: "sonda" })),
    "POST /api/v1/financial-titles/installments/preview": birthProbe("/financial-titles/installments/preview", (account_id) => rawParts({ account_id })),
    "PATCH /api/v1/financial-titles/:financialTitleId": titleProbe("PATCH", "", () => ({ amount: 1 })),
    "PATCH /api/v1/financial-titles/:financialTitleId/status": titleProbe("PATCH", "/status", () => ({ status: "cancelled" })),
    "DELETE /api/v1/financial-titles/:financialTitleId": titleProbe("DELETE"),
    // O corpo é completo e válido na forma: a recusa vem do pátio do título, não de campo ausente.
    "POST /api/v1/financial-titles/:financialTitleId/classification": titleProbe("POST", "/classification", () => ({
      cost_center_id: randomUUID(), origin_category_id: randomUUID(), client_action_id: randomUUID(),
    })),
    "POST /api/v1/financial-titles/:financialTitleId/pay": titleProbe("POST", "/pay", (w) => ({ account_id: w.a1, amount: 10, payment_method: "pix" })),
    // B-SEG-FINANCEIRO-PATIO (F3/F4) — as listas, o relatório, a exportação, as classificações e as contas
    // recortam pelo pátio: planta-se no pátio 2 e a leitura do pátio 1 continua igual à do inexistente.
    "GET /api/v1/financial-settlements": listProbe("/financial-settlements?view=received", async (w) => {
      const title = await w.title(w.y2, 100);
      ok(await call(w.org, "POST", `/financial-titles/${title}/pay`, { account_id: w.a2, amount: 100, payment_method: "pix" }), 201);
      return title;
    }),
    "GET /api/v1/financial-summary": listProbe("/financial-summary", (w) => w.title(w.y2, 100)),
    "GET /api/v1/reports/cash-flow-projection": (w) => {
      const day = (offset: number) => new Date(Date.now() - 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
      return listProbe(`/reports/cash-flow-projection?from=${day(0)}&to=${day(1)}`, (world) => world.title(world.y2, 100))(w);
    },
    // B-LEG-M04-06 (06a, itens): o detalhe tem o MESMO recorte da série — título do pátio 2 não muda a
    // página, o total nem o totalAmount de quem é só do pátio 1 (resposta idêntica à do inexistente).
    "GET /api/v1/reports/cash-flow-projection/items": (w) => {
      const day = (offset: number) => new Date(Date.now() - 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
      return listProbe(`/reports/cash-flow-projection/items?from=${day(0)}&to=${day(1)}`, (world) => world.title(world.y2, 100))(w);
    },
    "GET /api/v1/reports/financial-titles": listProbe("/reports/financial-titles?view=receivable_open", (w) => w.title(w.y2, 100)),
    "GET /api/v1/reports/financial-titles/export": listProbe("/reports/financial-titles/export?view=receivable_open&format=csv", (w) => w.title(w.y2, 100)),
    "GET /api/v1/reports/exports/:exportJobId": byId("GET", (id) => `/reports/exports/${id}`, (w) => w.title(w.y2)),
    "GET /api/v1/cost-centers/usage": usageProbe("/cost-centers/usage?direction=receivable", async (w) => ({
      cost_center_id: (await admin.costCenter.create({ data: { tenant_id: w.tenantId, name: `Sonda ${randomUUID()}` } })).id,
    })),
    "GET /api/v1/financial-categories/origin-usage": usageProbe("/financial-categories/origin-usage?direction=receivable", async (w) => ({
      origin_category_id: (await admin.financialCategory.create({ data: { tenant_id: w.tenantId, kind: "ORIGEM", name: `Origem ${randomUUID()}` } })).id,
    })),
    "GET /api/v1/financial-categories/suggestion": async (w) => {
      const empty = await call(w.only1, "GET", `/financial-categories/suggestion?party_type=customer&party_id=${randomUUID()}`);
      const party = randomUUID();
      const cc = (await admin.costCenter.create({ data: { tenant_id: w.tenantId, name: `Sonda ${randomUUID()}` } })).id;
      await w.title(w.y2, 100, { party_id: party, cost_center_id: cc });
      return [await call(w.only1, "GET", `/financial-categories/suggestion?party_type=customer&party_id=${party}`), empty];
    },
    "GET /api/v1/financial-accounts": listProbe("/financial-accounts", (w) => w.account([w.y2])),
    "GET /api/v1/financial-accounts/:financialAccountId/posting-yards": byId("GET", (id) => `/financial-accounts/${id}/posting-yards`, (w) => w.account([w.y2])),
    "GET /api/v1/financial-accounts/:financialAccountId": byId("GET", (id) => `/financial-accounts/${id}`, (w) => w.account([w.y2])),
    "PATCH /api/v1/financial-accounts/:financialAccountId": byId("PATCH", (id) => `/financial-accounts/${id}`, (w) => w.account([w.y2]), () => ({ name: "x" })),
    "PUT /api/v1/financial-accounts/:financialAccountId/yards": byId(
      "PUT", (id) => `/financial-accounts/${id}/yards`, (w) => w.account([w.y2]), (w) => ({ yardIds: [w.y1] }),
    ),
    "DELETE /api/v1/financial-accounts/:financialAccountId": byId("DELETE", (id) => `/financial-accounts/${id}`, (w) => w.account([w.y2])),
    ...Object.fromEntries(
      SOURCES.flatMap((source): Array<[string, Probe]> => [
        [`GET /api/v1/${source}/:id/payable`, byId("GET", (id) => `/${source}/${id}/payable`, sourceTitle(source))],
        [`DELETE /api/v1/${source}/:id/payable`, byId("DELETE", (id) => `/${source}/${id}/payable`, sourceTitle(source))],
        // Lançar numa origem visível diz 409 quando já há título (T-FP-10); o que não se revela é o pátio pedido.
        [
          `POST /api/v1/${source}/:id/payable`,
          async (w) => {
            const send = (yard_id: string) => call(w.only1, "POST", `/${source}/${randomUUID()}/payable`, { ...rawTitle(), yard_id });
            return [await send(w.y2), await send(randomUUID())];
          },
        ],
      ]),
    ),
  };

  test("T-FP-19 toda rota PATIO tem sonda e responde como a inexistente", async (t) => {
    const { rotas } = JSON.parse(readFileSync("tests/fixtures/seg-financeiro-patio.json", "utf8")) as { rotas: Record<string, { classe: string }> };
    const patio = Object.keys(rotas).filter((rota) => rotas[rota]!.classe === "PATIO").sort();
    assert.deepEqual(Object.keys(SONDAS).sort(), patio, "rota PATIO sem sonda, ou sonda de rota que não é PATIO");
    const w = await world();
    for (const [rota, sonda] of Object.entries(SONDAS)) {
      await t.test(rota, async () => {
        const [alien, missing] = await sonda(w);
        assert.ok(missing.status === 200 ? rota.startsWith("GET ") : [400, 404].includes(missing.status), JSON.stringify(missing));
        assert.deepEqual(alien, missing);
      });
    }
  });

  test("seletor de lançamento usa vínculo e alcance na consulta persistida", async () => {
    const w = await world();
    const other = await organization();
    const financialRole = await w.user([w.y1], ["financial_entries:create"]);
    const viewer = await w.user([w.y1], ["financial_entries:read"]);
    const anotherFinanceRole = await other.user("org", ["financial_entries:create"]);
    const path = `/financial-accounts/${w.both}/posting-yards`;
    const mine = await admin.yard.findFirstOrThrow({ where: { tenant_id: w.tenantId, id: w.y1 }, select: { id: true, name: true } });
    assert.deepEqual(ok(await call(financialRole, "GET", path)), [mine]);
    assert.equal((await call(viewer, "GET", path)).status, 403);
    assert.equal((await call(anotherFinanceRole, "GET", path)).status, 404);
    assert.equal((await call(financialRole, "GET", `/financial-accounts/${w.a2}/posting-yards`)).status, 404);
  });

  test("T-FP-20 o dia do financeiro de um pátio", async () => {
    const w = await world();
    const me = w.only1;
    const [cash, bank] = [await w.account([w.y1]), w.a1];
    const session = ok(await call(me, "POST", "/financial-cash-sessions/open", { yard_id: w.y1, account_id: cash, opening_amount: 0 }), 201).id;
    const pay = async (id: string, account_id: string, amount: number, payment_method: string) =>
      ok(await call(me, "POST", `/financial-titles/${id}/pay`, { account_id, amount, payment_method }), 201);

    const receive = ok(await postTitle(me, { account_id: cash, amount: 100.1 }), 201);
    const owe = ok(await postTitle(me, { account_id: cash, direction: "payable", amount: 30.3 }), 201);
    const parts = ok(await postParts(me, { account_id: cash }), 201).titles;
    assert.deepEqual(parts.map((row: any) => Math.round(row.amount * 100)).reduce((sum: number, cents: number) => sum + cents, 0), 10000);
    await pay(receive.id, cash, 60.05, "cash");
    await pay(receive.id, bank, 40.05, "pix");
    await pay(owe.id, bank, 30.3, "transfer");
    const wrong = await pay(parts[0].id, bank, parts[0].amount, "pix");
    ok(await call(me, "POST", `/financial-entries/${wrong.id}/reverse`), 201);

    // Um cheque volta depois de compensado; o outro compensa de vez.
    const step = async (id: string, action: string, body: unknown = {}) => ok(await call(me, "POST", `/cheques/${id}/${action}`, body));
    const register = async () => ok(await call(me, "POST", "/cheques", rawCheque(bank, { title_id: parts[1].id, amount: parts[1].amount })), 201).id;
    const returned = await register();
    await step(returned, "deposit");
    await step(returned, "clear");
    await step(returned, "bounce", { reason: "sem fundos" });
    const good = await register();
    await step(good, "deposit");
    assert.equal((await step(good, "clear")).status, "cleared");
    ok(await call(me, "PATCH", `/financial-titles/${parts[2].id}`, { description: "conferido" }));

    const cents = (amount: number) => Math.round(amount * 100);
    const open = ok(await call(me, "GET", "/financial-titles?view=receivable_open"));
    assert.deepEqual([open.pagination.total, open.aggregate.balanceCents], [2, cents(parts[0].amount) + cents(parts[2].amount)]);
    assert.equal(ok(await call(me, "GET", "/financial-titles?view=payable_open")).pagination.total, 0);
    assert.equal(ok(await call(me, "GET", "/cheques")).pagination.total, 2);
    const entries = ok(await call(me, "GET", "/financial-entries?limit=100"));
    const net = entries.items.reduce((sum: number, row: any) => sum + (row.direction === "in" ? 1 : -1) * cents(row.amount), 0);
    assert.equal(net, 6005 + 4005 - 3030 + cents(parts[1].amount), "a soma do dia, em centavos");
    const [sql] = await admin.$queryRawUnsafe<Array<{ cents: string; alien: string }>>(
      `SELECT round(sum(CASE direction WHEN 'in' THEN amount ELSE -amount END) * 100)::text AS cents,
              count(*) FILTER (WHERE yard_id IS DISTINCT FROM $2::uuid)::text AS alien
         FROM financial_entries WHERE tenant_id = $1::uuid AND deleted_at IS NULL`,
      w.tenantId, w.y1,
    );
    assert.deepEqual([Number(sql!.cents), Number(sql!.alien)], [net, 0], "a soma bate no banco, toda no pátio");
    ok(await call(me, "POST", `/financial-cash-sessions/${session}/close`, { counted_amount: 60.05 }));
  });

  test("T-FP-23 com sessão real, a trava por área deixa entrar e o alheio responde como o inexistente", async () => {
    const slug = `fin-patio-real-${randomUUID().slice(0, 8)}`;
    const org = await createOrgWithUser(admin, {
      name: "Financeiro do pátio", slug, email: `${slug}@exemplo.test`, password: "SenhaForte#123", roleKey: "finance",
    });
    tenants.push(org.tenantId);
    await admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["finance"] } });
    const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    for (const key of ROLE_PERMISSIONS.finance) {
      await admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: (await ensurePermission(admin, key)).id } });
    }
    const yard = async (name: string) => (await admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(admin, org.tenantId), name, address: "x" } })).id;
    const accountId = (await admin.financialAccount.create({ data: { tenant_id: org.tenantId, name: "Conta", kind: "bank", currency: "BRL" } })).id;
    const seed = async (yardId: string, chequeNumber: string): Promise<Record<string, string>> => ({
      "financial-titles": (
        await admin.financialTitle.create({
          data: {
            tenant_id: org.tenantId, yard_id: yardId, direction: "receivable", party_type: "customer", party_name: "C", amount: 10,
            issue_date: new Date(), due_date: new Date(), status: "open", competencia: month,
          },
        })
      ).id,
      cheques: (
        await admin.cheque.create({
          data: { tenant_id: org.tenantId, yard_id: yardId, account_id: accountId, direction: "received", cheque_number: chequeNumber, bank: "001", amount: 10 },
        })
      ).id,
    });
    const [mineYard, otherYard] = [await yard("Um"), await yard("Dois")];
    await grant(org, mineYard);
    const [own, alien] = [await seed(mineYard, "1"), await seed(otherYard, "2")];

    let login = (await requestJson(appBase, "/api/v1/auth/login", {
      method: "POST",
      body: { tenantId: org.tenantId, email: org.email, password: org.password },
    })) as Reply;
    if (login.status === 401) login = await completarSegundoFator(appBase, org.email, login.body.error);
    const headers = { authorization: `Bearer ${ok(login).access_token}` };
    const get = (path: string) => requestJson(appBase, `/api/v1${path}`, { headers }) as Promise<Reply>;
    for (const area of ["financial-titles", "cheques"]) {
      const list = ok(await get(`/${area}`));
      assert.deepEqual([list.items.map((row: any) => row.id), list.pagination.total], [[own[area]], 1], area);
      ok(await get(`/${area}/${own[area]}`));
      const missing = await get(`/${area}/${randomUUID()}`);
      assert.equal(missing.status, 404, JSON.stringify(missing.body));
      const other = await get(`/${area}/${alien[area]}`);
      assert.deepEqual([other.status, other.body.error?.reason, other.body.error?.message], [404, missing.body.error?.reason, missing.body.error?.message]);
    }
    assert.equal((await get("/financial-titles/next-document?direction=receivable")).status, 403, "o que não recorta segue trancado");
  });

  // B-1: uma conta com vínculo atual ao pátio 1 pode guardar dinheiro de outro pátio ou legado sem pátio.
  for (const caso of ["sem pátio", "do pátio 2"] as const) {
    test(`T-FP-B1 caixa e conta não mostram saldo parcial como inteiro: ${caso}`, async () => {
      const o = await organization();
      const [y1, y2] = [await o.yard(), await o.yard()];
      const conta = await o.account([y1], { opening_balance: 100 });
      for (const [yard_id, amount] of [[y1, 50], [caso === "sem pátio" ? null : y2, 1000]] as const) {
        await admin.financialEntry.create({ data: { tenant_id: o.tenantId, account_id: conta, yard_id, direction: "in", amount, currency: "BRL", payment_method: "pix", occurred_at: new Date(), competencia: month } });
      }
      const restrito = await o.user([y1]);
      const org = await o.user("org");
      const balance = ok(await call(restrito, "GET", `/financial-accounts/${conta}/balance`));
      assert.deepEqual([balance.openingBalance, balance.in, balance.out, balance.balance, balance.consolidated], [null, null, null, null, false]);
      const cash = ok(await call(restrito, "GET", "/financial-summary")).cash;
      assert.deepEqual([cash.totalBalance, cash.accountCount, cash.consolidated], [0, 0, false]);
      const list = ok(await call(restrito, "GET", "/financial-accounts"));
      assert.equal(list.items.find((a: any) => a.id === conta).openingBalance, null);
      assert.equal(ok(await call(restrito, "GET", `/financial-accounts/${conta}`)).openingBalance, null);
      assert.deepEqual(reason(await call(restrito, "PATCH", `/financial-accounts/${conta}`, { name: "Outro" })), [403, "account_scope_forbidden"]);
      assert.deepEqual(reason(await call(restrito, "DELETE", `/financial-accounts/${conta}`)), [403, "account_scope_forbidden"]);
      const row = await admin.financialAccount.findUniqueOrThrow({ where: { id: conta } });
      assert.equal(row.is_active, true);
      assert.notEqual(row.name, "Outro");
      const dois = await o.user([y1, y2]);
      const doisCash = ok(await call(dois, "GET", "/financial-summary")).cash;
      if (caso === "do pátio 2") {
        assert.deepEqual([doisCash.totalBalance, doisCash.accountCount, "consolidated" in doisCash], [1150, 1, false]);
        assert.equal(ok(await call(dois, "GET", `/financial-accounts/${conta}/balance`)).balance, 1150);
      } else {
        assert.deepEqual([doisCash.totalBalance, doisCash.accountCount, doisCash.consolidated], [0, 0, false]);
        assert.equal(ok(await call(dois, "GET", `/financial-accounts/${conta}/balance`)).balance, null);
      }
      const orgCash = ok(await call(org, "GET", "/financial-summary")).cash;
      assert.deepEqual([orgCash.totalBalance, orgCash.accountCount, "consolidated" in orgCash], [1150, 1, false]);
      assert.equal(ok(await call(org, "GET", `/financial-accounts/${conta}/balance`)).balance, 1150);
      assert.equal(ok(await call(org, "GET", `/financial-accounts/${conta}`)).openingBalance, 100);
      ok(await call(org, "PATCH", `/financial-accounts/${conta}`, { name: "Organização" }));
      ok(await call(org, "DELETE", `/financial-accounts/${conta}`));
    });
  }
}
