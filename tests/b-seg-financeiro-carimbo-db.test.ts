import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-SEG-FINANCEIRO-CARIMBO (F1, servidor) — o carimbo de pátio do dinheiro legado, no PostgreSQL, pela rota HTTP,
// sob papel NOSUPERUSER NOBYPASSRLS. Recorte: só a organização inteira marca (403 aos demais); lote de outra
// organização é 404 igual a inexistente. TC's: T-CB-01..08 e T-CB-11 (a tela — T-CB-10 — é da F2).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import { Client } from "pg";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, countBlockedStatements, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL?.trim();
const APP = buildApplicationName("fin-carimbo");

// As rotas do carimbo exigem só as duas primeiras; as outras são das rotas reais de cheque e de pagamento; o alcance de organização inteira vem do serviço.
const PERMISSIONS = [
  "financial_titles:update", "financial_entries:update", "cheques:update", "financial_entries:create",
  "financial_titles:read", "financial_entries:read", "screen:finance.statement", "financial_entries:reverse", "cheques:read", "cheques:create", "cheques:unlink_title",
] as const;

if (!connectionString) {
  test("B-SEG-FINANCEIRO-CARIMBO no PostgreSQL", { skip: "Defina DATABASE_URL (PostgreSQL migrado)." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";

  type Db = ReturnType<typeof createPrismaClient>;
  type Reply = { status: number; body: any };
  type Actor = { tenantId: string; userId: string };

  const admin: Db = createPrismaClient(connectionString);
  let role: EphemeralRole;
  const servers: Server[] = [];
  let base = "";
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
    const [{ default: express }, { createFinancialYardStampRouter }] = await Promise.all([
      import("express"),
      import("../src/modules/financial-yard-stamps/index.js"),
    ]);
    const app = express();
    app.use(express.json());
    app.use((request, _response, next) => {
      const actor = JSON.parse(request.header("x-test-actor")!) as Actor;
      request.actor = { ...actor, email: "carimbo@example.invalid", authType: "jwt", roles: [], permissions: [] } as typeof request.actor;
      next();
    });
    app.use("/api/v1", createFinancialYardStampRouter());
    const { createChequeRouter } = await import("../src/modules/cheques/index.js");
    app.use("/api/v1", createChequeRouter());
    const { createFinancialEntryRouter } = await import("../src/modules/financial-entries/index.js");
    app.use("/api/v1", createFinancialEntryRouter());
    base = `${await listen(app)}/api/v1`;
  });

  after(async () => {
    for (const server of servers) await closeServer(server);
    await role?.drop();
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

  async function organization() {
    const slug = `carimbo-${randomUUID()}`;
    const tenantId = (await admin.tenant.create({ data: { name: slug, slug, modules: ["finance"] } })).id;
    tenants.push(tenantId);
    const branchId = (await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: randomUUID().slice(0, 8) } })).id;
    const roleId = (await admin.role.create({ data: { tenant_id: tenantId, key: "auditor", name: "F", scope: "tenant" } })).id;
    // Perfil normativo mínimo: o processo de custódia exige um (campo obrigatório, sem padrão de negócio).
    const profileId = (await admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: `P ${randomUUID().slice(0, 6)}`, scope: "PUBLIC_AGREEMENT" } })).id;

    const yard = async () =>
      (await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branchId, name: `P ${randomUUID().slice(0, 6)}`, address: "x" } })).id;
    const user = async (
      scope: "org" | "yard" | "none",
      yardId?: string,
      permissions: ReadonlyArray<(typeof PERMISSIONS)[number]> = PERMISSIONS,
    ): Promise<Actor> => {
      const userId = (await admin.user.create({ data: { tenant_id: tenantId, name: "F", email: `${randomUUID()}@example.invalid` } })).id;
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
      for (const key of permissions) {
        await admin.$executeRawUnsafe(
          `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 hour', now() + interval '1 day', 'carimbo', $2::uuid, $2::uuid)`,
          tenantId, userId, (await ensurePermission(admin, key)).id,
        );
      }
      await admin.userAccessScope.create({
        data: {
          tenant_id: tenantId, user_id: userId, created_by: userId, updated_by: userId,
          ...(scope === "org" ? { scope_type: "ORGANIZATION", yard_id: null } : scope === "yard" ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION", yard_id: null }),
        },
      });
      return { tenantId, userId };
    };
    const account = async (yards: string[]) => {
      const { id } = await admin.financialAccount.create({
        data: { tenant_id: tenantId, name: `C ${randomUUID()}`, kind: "cash", currency: "BRL", opening_balance: 0, is_active: true },
      });
      for (const yardId of yards) await admin.financialAccountYard.create({ data: { tenant_id: tenantId, account_id: id, yard_id: yardId } });
      return id;
    };
    const title = async (yardId: string | null, extra: Record<string, unknown> = {}) =>
      (
        await admin.financialTitle.create({
          data: {
            tenant_id: tenantId, yard_id: yardId, direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 100, currency: "BRL",
            issue_date: new Date(), due_date: new Date(), paid_amount: 0, status: "open", competencia: month, ...extra,
          },
        })
      ).id;
    const entry = async (yardId: string | null, accountId: string, extra: Record<string, unknown> = {}) =>
      (
        await admin.financialEntry.create({
          data: {
            tenant_id: tenantId, yard_id: yardId, account_id: accountId, direction: "in", amount: 100, currency: "BRL",
            payment_method: "cash", competencia: month, ...extra,
          },
        })
      ).id;
    let nextChequeNumber = 0;
    const cheque = async (yardId: string | null, accountId: string, extra: Record<string, unknown> = {}) =>
      (
        await admin.cheque.create({
          data: {
            tenant_id: tenantId, yard_id: yardId, account_id: accountId, direction: "received",
            cheque_number: String(++nextChequeNumber), bank: "001",
            amount: 100, currency: "BRL", status: "registered", ...extra,
          },
        })
      ).id;
    const workOrder = async () => (await admin.workOrder.create({ data: { tenant_id: tenantId, code: randomUUID().slice(0, 12), title: "OS" } })).id;
    const process = async (yardId: string | null, extra: Record<string, unknown> = {}) =>
      (
        await admin.impoundProcess.create({
          data: {
            owner_name: "Pessoa proprietária",
            vehicle_model: "Modelo sintético",
            vehicle_color: "Prata",
            tenant_id: tenantId, profile_id: profileId, yard_id: yardId, origin_authority: "Autoridade sintética",
            vehicle_plate: `T${randomUUID().slice(0, 6).toUpperCase()}`, status: "STOCKED",
            regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 5, regime_notice_edict_day: 10, regime_auction_eligible_day: 60,
            regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
            custody_seq_head: 1, custody_hash_head: "a".repeat(64), created_at: new Date(Date.now() - 48 * 3600_000), ...extra,
          },
        })
      ).id;
    const settle = async (processId: string, titleId: string, entryId: string, accountId: string, actorUserId: string, extra: Record<string, unknown> = {}) =>
      admin.impoundManualSettlement.create({
        data: {
          tenant_id: tenantId, process_id: processId, actor_user_id: actorUserId, client_action_id: randomUUID(), request_fingerprint: "a".repeat(64),
          title_id: titleId, entry_id: entryId, account_id: accountId, payment_method: "cash", amount: 100, paid_at: new Date(),
          receipt_snapshot: {}, created_by: actorUserId, ...extra,
        },
      });

    return { tenantId, yard, user, account, title, entry, cheque, workOrder, process, settle };
  }

  /** Família manual certa: título sem pátio + recebimento + pátio provado pela custódia. */
  async function certainFamily(org: Awaited<ReturnType<typeof organization>>, yardId: string, accountId: string, actor: Actor, amount = 100) {
    const titleId = await org.title(null, { amount });
    const entryId = await org.entry(null, accountId, { amount });
    const processId = await org.process(yardId);
    await org.settle(processId, titleId, entryId, accountId, actor.userId, { amount });
    return { titleId, entryId, processId };
  }

  type ConferenceItem = { type: "title" | "entry" | "cheque"; recordId: string; amountCents: number | null };

  function assertConference(
    response: { amountsByType: unknown },
    items: readonly ConferenceItem[],
    expected: Record<string, number>,
  ) {
    const amounts = new Map(items.map((item) => [`${item.type}:${item.recordId}`, item.amountCents]));
    assert.deepEqual(Object.fromEntries(amounts), expected);
    const totals = Object.fromEntries(["title", "entry", "cheque"].map((type) => {
      const cents = [...amounts].filter(([key]) => key.startsWith(`${type}:`)).map(([, amount]) => amount);
      return [type, {
        amountCents: cents.reduce<number>((sum, amount) => sum + (amount ?? 0), 0),
        unavailableCount: cents.filter((amount) => amount === null).length,
      }];
    }));
    assert.deepEqual(response.amountsByType, totals);
  }

  async function statementAmounts(actor: Actor, accountId: string) {
    const statement = ok(await call(actor, "GET", `/financial-accounts/${accountId}/statement`));
    assert.equal(statement.consolidated, true);
    return {
      items: statement.items.map(({ entry, saldoCorrenteCents }: {
        entry: { id: string; amount: number }; saldoCorrenteCents: number;
      }) => ({ id: entry.id, amount: entry.amount, saldoCorrenteCents })),
      opening: statement.openingBalanceCents,
      closing: statement.closingBalanceCents,
      balance: statement.accountBalanceCents,
      totals: statement.totals,
    };
  }

  const yardsOfTitle = async (titleId: string) => (await admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } })).yard_id;

  const listOf = async (actor: Actor) => ok(await call(actor, "GET", "/financial-yard-stamps/pending"));

  test("T-CB-01 só entra como certo o que tem prova", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    // 1) manual_settlement — recebimento com processo no pátio, criado antes do pagamento, sem mudança depois, conta que serve.
    const manual = await certainFamily(org, yardId, accountId, actor);

    // 2..5) work_order_title + title_propagation + reversal + cheque_settlement, todos na família do título de OS:
    // a custódia (um só processo com pátio na OS) é quem prova o pátio; o lançamento, o estorno e o cheque devolvido
    // (compensação e devolução) a seguem.
    const wo = await org.workOrder();
    const woTitle = await org.title(null, { work_order_id: wo });
    await org.process(yardId, { service_order_id: wo });
    const propEntry = await org.entry(null, accountId, { title_id: woTitle }); // title_propagation (lançamento)
    const revEntry = await org.entry(null, accountId, { reversal_of: propEntry }); // reversal
    const clearedEntry = await org.entry(null, accountId); // compensação
    const bounceEntry = await org.entry(null, accountId); // devolução
    const titleCheque = await org.cheque(null, accountId, { title_id: woTitle, cleared_entry_id: clearedEntry, bounce_entry_id: bounceEntry }); // title_propagation + cheque_settlement

    // Não é certo — processo sem pátio.
    const noYard = await org.title(null);
    const noYardEntry = await org.entry(null, accountId);
    const noYardProcess = await org.process(null);
    await org.settle(noYardProcess, noYard, noYardEntry, accountId, actor.userId);

    // Não é certo — transferido depois do pagamento (evento gravado depois).
    const movedTitle = await org.title(null);
    const movedEntry = await org.entry(null, accountId);
    const movedProcess = await org.process(yardId);
    await org.settle(movedProcess, movedTitle, movedEntry, accountId, actor.userId, { paid_at: new Date(Date.now() - 3600_000) });
    await admin.custodyEvent.create({
      data: {
        tenant_id: org.tenantId, process_id: movedProcess, seq: 2, type: "YARD_TRANSFER", payload: { from: null, to: yardId },
        occurred_at: new Date(), prev_hash: "b".repeat(64), hash: "c".repeat(64),
      },
    });

    // Não é certo — conta que hoje não serve ao pátio (vai para a pessoa).
    const otherYard = await org.yard();
    const alienAccount = await org.account([otherYard]);
    const alienTitle = await org.title(null);
    const alienEntry = await org.entry(null, alienAccount);
    const alienProcess = await org.process(yardId);
    await org.settle(alienProcess, alienTitle, alienEntry, alienAccount, actor.userId);

    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    assert.equal(batch.families.length, 3, "as duas famílias de origem certa e a Conta antiga entram; sem pátio e transferido ficam fora");

    const manualFamily = batch.families.find((family: any) => family.items.some((item: any) => item.recordId === manual.titleId));
    const woFamily = batch.families.find((family: any) => family.items.some((item: any) => item.recordId === woTitle));
    const alienFamily = batch.families.find((family: any) => family.items.some((item: any) => item.recordId === alienTitle));
    assert.equal(manualFamily.certain, true);
    assert.equal(manualFamily.yardId, yardId);
    assert.deepEqual(manualFamily.items.map((item: any) => item.recordId).sort(), [manual.titleId, manual.entryId].sort());

    assert.equal(woFamily.certain, true);
    assert.equal(woFamily.yardId, yardId);
    assert.deepEqual(
      woFamily.items.map((item: any) => item.recordId).sort(),
      [woTitle, propEntry, revEntry, titleCheque, clearedEntry, bounceEntry].sort(),
    );

    // Conta que hoje não serve ao pátio: tira a certeza, mas o pátio continua provado pela custódia (§3.2).
    assert.equal(alienFamily.certain, false);
    assert.equal(alienFamily.yardId, yardId, "o pátio provado sobrevive à conta que não serve");
    assert.equal(alienFamily.unlinkedAccountId, alienAccount);
    assert.equal(alienFamily.reason, "account_not_linked");
  });

  test("T-12 carimbo: PostgreSQL exige autor para a chave e conserva os lotes antigos sem chave", async () => {
    const org = await organization();
    const actor = await org.user("org", undefined, []);
    const otherActor = await org.user("org", undefined, []);
    const db = new Client({ connectionString });
    const actionId = randomUUID();
    const insert = (author: string | null, action: string | null) => db.query(
      `INSERT INTO financial_yard_stamp_batches (tenant_id, mode, created_by, client_action_id, draft_receipt)
       VALUES ($1, 'certain', $2, $3, $4::jsonb) RETURNING id`,
      [org.tenantId, author, action, action === null ? null : { fingerprint: "a".repeat(64), families: [] }],
    );
    await db.connect();
    try {
      await db.query("BEGIN");
      assert.equal((await insert(null, null)).rowCount, 1);
      assert.equal((await insert(null, null)).rowCount, 1);
      assert.equal((await insert(actor.userId, actionId)).rowCount, 1);
      assert.equal((await insert(otherActor.userId, actionId)).rowCount, 1);
      await db.query("SAVEPOINT before_duplicate");
      await assert.rejects(insert(actor.userId, actionId), { code: "23505" });
      await db.query("ROLLBACK TO SAVEPOINT before_duplicate");
      await assert.rejects(insert(null, actionId), { code: "23514" });
    } finally {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    }
  });

  test("T-CB-02 simular e conferir não muda nenhum registro", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    const { titleId, entryId } = await certainFamily(org, yardId, accountId, actor, 123.47);
    const chequeId = await org.cheque(null, accountId, { title_id: titleId, amount: 22.09 });
    const snapshot = () => admin.$transaction([
      admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } }),
      admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } }),
      admin.cheque.findUniqueOrThrow({ where: { id: chequeId } }),
    ]);
    const before = await snapshot();
    const statement = await statementAmounts(actor, accountId);
    assert.equal(statement.balance, 12347);
    const raw = { mode: "certain", client_action_id: randomUUID() };
    const draft = ok(await call(actor, "POST", "/financial-yard-stamps/batches", raw), 201);
    assert.equal(draft.families.length, 1);
    assert.equal(draft.families[0].origin, "manual_settlement");
    assert.equal(draft.families[0].amountCents, 12347);
    const expected = { [`title:${titleId}`]: 12347, [`entry:${entryId}`]: 12347, [`cheque:${chequeId}`]: 2209 };
    assertConference(draft, draft.families.flatMap((family: { items: ConferenceItem[] }) => family.items), expected);
    const replay = ok(await call(actor, "POST", "/financial-yard-stamps/batches", raw), 201);
    assert.deepEqual(replay, draft);
    const detail = ok(await call(actor, "GET", `/financial-yard-stamps/batches/${draft.batchId}`));
    assertConference(detail, detail.items, expected);
    assert.deepEqual(await snapshot(), before, "o retrato (inclusive updated_at) é igual");
    assert.deepEqual(await statementAmounts(actor, accountId), statement);
    assert.equal((await admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } })).yard_id, null);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } })).yard_id, null);
  });

  test("T-CB-02 lote certo limita 101 famílias, repete o rascunho e oferece a restante após aplicar", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const oldAccountId = await org.account([]);
    const actor = await org.user("org");
    const where = { tenant_id: org.tenantId };
    const route = "/financial-yard-stamps/batches";
    const families: Array<Awaited<ReturnType<typeof certainFamily>>> = [];
    for (let index = 0; index < 101; index++) {
      families.push(await certainFamily(org, yardId, accountId, actor));
    }
    families.sort((left, right) => left.titleId < right.titleId ? -1 : 1);
    const first = families.slice(0, 100);
    const remaining = families[100]!;
    const oldAccount = await certainFamily(org, yardId, oldAccountId, actor);
    const chequeId = await org.cheque(null, accountId, { title_id: first[0]!.titleId });
    const financialPicture = () => Promise.all([
      admin.financialTitle.findMany({ where, orderBy: { id: "asc" } }),
      admin.financialEntry.findMany({ where, orderBy: { id: "asc" } }),
      admin.cheque.findMany({ where, orderBy: { id: "asc" } }),
    ]);
    const before = await financialPicture();
    const beforeAudit = await admin.auditLog.count({ where });

    const manual = await call(actor, "POST", route, {
      mode: "manual",
      manual_reason: "Conferência de todas as famílias",
      records: families.map(({ titleId }) => ({ type: "title", record_id: titleId, yard_id: yardId })),
    });
    assert.deepEqual(reason(manual), [422, "too_many_families"]);
    assert.equal(await admin.financialYardStampBatch.count({ where }), 0);
    assert.equal(await admin.financialYardStampItem.count({ where }), 0);
    assert.equal(await admin.auditLog.count({ where }), beforeAudit);
    assert.deepEqual(await financialPicture(), before);

    const request = { mode: "certain", client_action_id: "limite-certo-primeiro" };
    const batch = ok(await call(actor, "POST", route, request), 201);
    assert.deepEqual(batch.families.map((family: { familyId: string }) => family.familyId), first.map(({ titleId }) => titleId));
    const batchPath = `${route}/${batch.batchId}`;
    const detail = ok(await call(actor, "GET", batchPath));
    assert.equal(detail.status, "draft");
    const expectedRecords = [...first.flatMap(({ titleId, entryId }) => [titleId, entryId]), chequeId].sort();
    assert.deepEqual(detail.items.map((item: { recordId: string }) => item.recordId).sort(), expectedRecords);
    assert.deepEqual(ok(await call(actor, "POST", route, request), 201), batch);
    assert.equal(await admin.financialYardStampBatch.count({ where }), 1);
    assert.deepEqual(await financialPicture(), before, "simular, conferir e repetir preservam até o updated_at");

    const applied = ok(await call(actor, "POST", `${batchPath}/apply`, {}));
    assert.deepEqual([...applied.applied].sort(), first.map(({ titleId }) => titleId));
    assert.deepEqual(applied.changed, []);
    assert.deepEqual(
      (await admin.financialTitle.findMany({ where: { ...where, yard_id: yardId }, orderBy: { id: "asc" } })).map(({ id }) => id),
      first.map(({ titleId }) => titleId),
    );
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: remaining.entryId } })).yard_id, null);
    assert.deepEqual(ok(await call(actor, "POST", route, request), 201), batch);
    assert.equal(await admin.financialYardStampBatch.count({ where }), 1);

    const next = ok(await call(actor, "POST", route, { ...request, client_action_id: "limite-certo-seguinte" }), 201);
    assert.deepEqual(
      next.families.map(({ familyId, certain, unlinkedAccountId }: { familyId: string; certain: boolean; unlinkedAccountId: string | null }) =>
        ({ familyId, certain, unlinkedAccountId })),
      [
        { familyId: remaining.titleId, certain: true, unlinkedAccountId: null },
        { familyId: oldAccount.titleId, certain: false, unlinkedAccountId: oldAccountId },
      ],
    );
  });

  test("T-CB-03 aplicar muda só o pátio e a soma fecha", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    const { titleId, entryId } = await certainFamily(org, yardId, accountId, actor, 231.19);
    const statement = await statementAmounts(actor, accountId);
    assert.equal(statement.balance, 23119);
    const beforeTitle = await admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } });
    const beforeEntry = await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } });
    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    const applied = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    assert.deepEqual(applied.applied, [batch.families[0].familyId]);
    assert.deepEqual(applied.changed, []);
    assert.equal(await yardsOfTitle(titleId), yardId);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } })).yard_id, yardId);
    // "Só o pátio" — nem o updated_at nem as colunas do dinheiro mudam.
    const afterTitle = await admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } });
    const afterEntry = await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } });
    assert.deepEqual(await statementAmounts(actor, accountId), statement);
    assert.equal(afterTitle.updated_at.getTime(), beforeTitle.updated_at.getTime(), "updated_at do título não muda");
    assert.equal(Number(afterTitle.amount), Number(beforeTitle.amount));
    assert.equal(afterTitle.status, beforeTitle.status);
    assert.equal(afterTitle.due_date.getTime(), beforeTitle.due_date.getTime());
    assert.equal(afterEntry.updated_at.getTime(), beforeEntry.updated_at.getTime(), "updated_at do lançamento não muda");
    assert.equal(Number(afterEntry.amount), Number(beforeEntry.amount));
    // Trilha e histórico.
    const batchRow = await admin.financialYardStampBatch.findUniqueOrThrow({ where: { id: batch.batchId } });
    assert.equal(batchRow.status, "applied");
    const history = await admin.financialTitleChange.findMany({ where: { tenant_id: org.tenantId, title_id: titleId } });
    assert.equal(history.length, 1);
    assert.equal(history[0].kind, "updated");
    const trail = await admin.auditLog.findFirst({ where: { tenant_id: org.tenantId, entity_id: batch.batchId, action: "financial_yard_stamp.applied" } });
    assert.ok(trail, "trilha gravada");
    assert.deepEqual(trail.metadata, { count: 2, sum_cents: 23119 });
  });

  test("T-CB-03 trilha conta o título uma vez com parcelas de balcão e estorno", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");
    const titleId = await org.title(null, { amount: 231.19 });
    const processId = await org.process(yardId);
    const first = await org.entry(null, accountId, { title_id: titleId, amount: 100.02 });
    const second = await org.entry(null, accountId, { title_id: titleId, amount: 131.17 });
    await org.settle(processId, titleId, first, accountId, actor.userId, { amount: 100.02 });
    await org.settle(processId, titleId, second, accountId, actor.userId, { amount: 131.17 });
    const reversal = await org.entry(null, accountId, { direction: "out", reversal_of: first, amount: 100.02 });
    const statement = await statementAmounts(actor, accountId);
    assert.equal(statement.balance, 13117);

    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    assert.equal(batch.families.length, 1);
    assert.equal(batch.families[0].amountCents, 23119);
    assertConference(batch, batch.families[0].items, {
      [`title:${titleId}`]: 23119,
      [`entry:${first}`]: 10002,
      [`entry:${second}`]: 13117,
      [`entry:${reversal}`]: 10002,
    });
    const applied = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    assert.deepEqual(applied.applied, [titleId]);
    assert.equal(await yardsOfTitle(titleId), yardId);
    const entries = await admin.financialEntry.findMany({ where: { tenant_id: org.tenantId, id: { in: [first, second, reversal] } } });
    assert.equal(entries.length, 3);
    assert.ok(entries.every((entry) => entry.yard_id === yardId));
    assert.deepEqual(await statementAmounts(actor, accountId), statement);
    const trail = await admin.auditLog.findFirstOrThrow({
      where: { tenant_id: org.tenantId, entity_id: batch.batchId, action: "financial_yard_stamp.applied" },
    });
    assert.deepEqual(trail.metadata, { count: 4, sum_cents: 23119 });
  });

  test("T-CB-03 família manual confere as três origens e aplica só o pátio", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");
    const titleId = await org.title(null, { amount: 210.37 });
    const entryId = await org.entry(null, accountId, { title_id: titleId, amount: 45.27 });
    const chequeId = await org.cheque(null, accountId, { title_id: titleId, amount: 63.11 });
    const snapshot = () => admin.$transaction([
      admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } }),
      admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } }),
      admin.cheque.findUniqueOrThrow({ where: { id: chequeId } }),
    ]);
    const before = await snapshot();
    const statement = await statementAmounts(actor, accountId);
    assert.equal(statement.balance, 4527);
    assert.deepEqual(statement.items, [{ id: entryId, amount: 45.27, saldoCorrenteCents: 4527 }]);
    const draft = ok(await call(actor, "POST", "/financial-yard-stamps/batches", {
      mode: "manual", manual_reason: "Conferência dos registros legados",
      records: [{ type: "title", recordId: titleId, yardId }],
    }), 201);
    const expected = { [`title:${titleId}`]: 21037, [`entry:${entryId}`]: 4527, [`cheque:${chequeId}`]: 6311 };
    assert.equal(draft.families.length, 1);
    assert.equal(draft.families[0].amountCents, 21037);
    assertConference(draft, draft.families[0].items, expected);
    const path = `/financial-yard-stamps/batches/${draft.batchId}`;
    const detail = ok(await call(actor, "GET", path));
    assertConference(detail, detail.items, expected);
    const applied = ok(await call(actor, "POST", `${path}/apply`, {}));
    assert.deepEqual(applied.applied, [titleId]);
    assert.deepEqual(await snapshot(), before.map((record) => ({ ...record, yard_id: yardId })));
    assert.deepEqual(await statementAmounts(actor, accountId), statement);
    const appliedDetail = ok(await call(actor, "GET", path));
    assert.equal(appliedDetail.status, "applied");
    assertConference(appliedDetail, appliedDetail.items, expected);
  });

  test("T-CB-04 o que mudou depois da simulação não é gravado: o lote inteiro recusa e a pessoa simula de novo", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    const { titleId: aTitle, entryId: aEntry } = await certainFamily(org, yardId, accountId, actor);
    const bTitle = await org.title(null);
    const bEntry = await org.entry(null, accountId);
    const bProcess = await org.process(yardId);
    await org.settle(bProcess, bTitle, bEntry, accountId, actor.userId);

    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    assert.equal(batch.families.length, 2);

    // B muda entre simular e aplicar: o processo ganha um evento de transferência DEPOIS do pagamento.
    await admin.custodyEvent.create({
      data: {
        tenant_id: org.tenantId, process_id: bProcess, seq: 2, type: "YARD_TRANSFER", payload: { from: null, to: yardId },
        occurred_at: new Date(), prev_hash: "b".repeat(64), hash: "c".repeat(64),
      },
    });

    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {})), [409, "batch_outdated"]);
    assert.deepEqual([await yardsOfTitle(aTitle), await yardsOfTitle(bTitle)], [null, null], "nada do lote é gravado");
    assert.equal((await admin.financialYardStampBatch.findUniqueOrThrow({ where: { id: batch.batchId } })).status, "draft");

    // Simulado de novo, só A entra.
    const again = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    const applied = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${again.batchId}/apply`, {}));
    assert.equal(applied.applied.length, 1);
    assert.equal(await yardsOfTitle(aTitle), yardId);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: aEntry } })).yard_id, yardId);
    // B não foi gravado (a prova mudou).
    assert.equal(await yardsOfTitle(bTitle), null);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: bEntry } })).yard_id, null);
  });

  test("T-CB-05 repetir o aplicar não grava duas vezes", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    const { titleId } = await certainFamily(org, yardId, accountId, actor);
    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    const replay = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    assert.equal(replay.replayed, true);
    assert.equal(await yardsOfTitle(titleId), yardId);
    const titles = await admin.financialTitleChange.findMany({ where: { tenant_id: org.tenantId, title_id: titleId } });
    assert.equal(titles.length, 1, "histórico em dobro não acontece");
  });

  test("T-CB-06 desfazer devolve o que não foi usado e diz o que ficou", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    // Duas famílias aplicadas; uma recebe lançamento DEPOIS do lote (usada), a outra fica intocada.
    const a = await certainFamily(org, yardId, accountId, actor);
    const b = await certainFamily(org, yardId, accountId, actor);
    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    const familyOf = (titleId: string) => batch.families.find((family: any) => family.items.some((item: any) => item.recordId === titleId))!.familyId as string;

    // Título B pago depois: um lançamento novo, gravado depois da aplicação, mesmo com ocorrência anterior.
    await org.entry(null, accountId, { title_id: b.titleId, occurred_at: new Date(Date.now() - 72 * 3600_000) });

    const undo = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/undo`, { reason: "marcação errada de pátio" }));
    assert.deepEqual([...undo.kept].sort(), [familyOf(b.titleId)]);
    assert.deepEqual([...undo.undone].sort(), [familyOf(a.titleId)]);

    // O intocado volta ao vazio; o usado fica.
    assert.equal(await yardsOfTitle(a.titleId), null);
    assert.equal(await yardsOfTitle(b.titleId), yardId);

    // Desfazer duas vezes: só uma.
    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/undo`, { reason: "outra justificativa" })), [409, "batch_not_draft"]);
  });

  test("T-CB-06-RELOGIO desfazer conserva a conciliação posterior com Node adiantado", async (t) => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");
    const untouched = await certainFamily(org, yardId, accountId, actor);
    const reconciled = await certainFamily(org, yardId, accountId, actor);
    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    const batchPath = `/financial-yard-stamps/batches/${batch.batchId}`;
    const familyOf = (titleId: string) => batch.families.find((family: any) => family.items.some((item: any) => item.recordId === titleId))!.familyId as string;

    const [{ dbBefore, nodeAhead }] = await admin.$queryRaw<Array<{ dbBefore: Date; nodeAhead: Date }>>`
      SELECT clock_timestamp() AS "dbBefore", clock_timestamp() + interval '10 minutes' AS "nodeAhead"
    `;
    t.mock.timers.enable({ apis: ["Date"], now: nodeAhead });
    try {
      const applied = ok(await call(actor, "POST", `${batchPath}/apply`, {}));
      assert.deepEqual([...applied.applied].sort(), [familyOf(untouched.titleId), familyOf(reconciled.titleId)].sort());
    } finally {
      t.mock.timers.reset();
    }

    // Um milissegundo garante a ordem mesmo na precisão de Date, sem esperar o relógio avançar.
    const [{ reconciledAt }] = await admin.$queryRaw<Array<{ reconciledAt: Date }>>`
      SELECT clock_timestamp() + interval '1 millisecond' AS "reconciledAt"
    `;
    assert.ok(reconciledAt < nodeAhead);
    await admin.financialEntry.update({
      where: { id: reconciled.entryId, tenant_id: org.tenantId },
      data: { reconciled: true, reconciled_at: reconciledAt, reconciled_by: actor.userId },
    });

    const undo = ok(await call(actor, "POST", `${batchPath}/undo`, { reason: "marcação errada de pátio" }));
    const reconciledFamily = familyOf(reconciled.titleId);
    assert.deepEqual(undo.kept, [reconciledFamily]);
    assert.deepEqual(undo.keptReasons, [{ familyId: reconciledFamily, reason: "reconciled_after" }]);
    assert.equal(await yardsOfTitle(reconciled.titleId), yardId);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: reconciled.entryId } })).yard_id, yardId);

    // O histórico que o próprio apply gravou tem o mesmo instante do lote e permite desfazer.
    const storedBatch = await admin.financialYardStampBatch.findUniqueOrThrow({ where: { id: batch.batchId, tenant_id: org.tenantId } });
    assert.ok(storedBatch.applied_at && storedBatch.applied_at >= dbBefore && storedBatch.applied_at < reconciledAt);
    const history = await admin.financialTitleChange.findMany({ where: { tenant_id: org.tenantId, title_id: untouched.titleId } });
    assert.equal(history.length, 1);
    assert.deepEqual(history[0].occurred_at, storedBatch.applied_at);
    assert.deepEqual(undo.undone, [familyOf(untouched.titleId)]);
    assert.equal(await yardsOfTitle(untouched.titleId), null);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: untouched.entryId } })).yard_id, null);
  });

  test("T-CB-07 marcar à mão, com a família inteira e a conta certa", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const otherYard = await org.yard();
    const accountId = await org.account([yardId]);
    const alienAccount = await org.account([otherYard]);
    const actor = await org.user("org");

    const titleId = await org.title(null);
    const entryId = await org.entry(null, accountId);

    // Conta que não serve ao pátio escolhido: 422 e nada gravado.
    const alienEntryId = await org.entry(null, alienAccount);
    const bad = await call(actor, "POST", "/financial-yard-stamps/batches", {
      mode: "manual", manual_reason: "Conferência do pátio",
      records: [{ type: "entry", record_id: alienEntryId, yard_id: yardId }],
    });
    const badBatch = ok(bad, 201);
    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${badBatch.batchId}/apply`, {})), [422, "account_not_linked_to_yard"]);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: alienEntryId } })).yard_id, null);

    // Pátio escolhido vai a cada registro marcado; a conta que serve passa.
    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", {
      mode: "manual", manual_reason: "Conferência do pátio",
      records: [
        { type: "title", record_id: titleId, yard_id: yardId },
        { type: "entry", record_id: entryId, yard_id: yardId },
      ],
    }), 201);
    const applied = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    assert.equal(applied.applied.length, 2);
    assert.equal(await yardsOfTitle(titleId), yardId, "o pátio escolhido vai à família inteira");
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } })).yard_id, yardId);
  });

  test("T-MOTIVO-02 · motivo persistido, auditoria mínima e reenvio pela rota", async () => {
    const org = await organization();
    const actor = await org.user("org");
    const reader = await org.user("org");
    const titleId = await org.title(null);
    const route = "/financial-yard-stamps/batches";
    const where = { tenant_id: org.tenantId };
    const auditWhere = { ...where, action: "financial_yard_stamp.draft_created" };
    const request = {
      mode: "manual",
      client_action_id: randomUUID(),
      records: [{ type: "title", record_id: titleId, yard_id: null }],
    };

    assert.deepEqual(reason(await call(actor, "POST", route, request)), [422, "manual_reason_required"]);
    assert.equal(await admin.financialYardStampBatch.count({ where }), 0);
    assert.equal(await admin.financialYardStampItem.count({ where }), 0);
    assert.equal(await admin.auditLog.count({ where: auditWhere }), 0);

    const manualReason = "Conferência documental do lote legado";
    const body = { ...request, manual_reason: `  ${manualReason}  ` };
    const created = ok(await call(actor, "POST", route, body), 201);
    const path = `${route}/${created.batchId}`;
    assert.equal(await admin.financialYardStampItem.count({ where }), 1);
    const stored = await admin.financialYardStampBatch.findFirstOrThrow({ where: { ...where, id: created.batchId } });
    assert.equal(stored.manual_reason, manualReason);
    assert.equal(ok(await call(reader, "GET", path)).manualReason, manualReason);

    ok(await call(actor, "POST", `${path}/apply`, {}));
    const history = ok(await call(reader, "GET", route));
    assert.equal(history.items.find((item: { id: string }) => item.id === created.batchId).manualReason, manualReason);
    assert.deepEqual(ok(await call(actor, "POST", route, { ...body, manual_reason: manualReason }), 201), created);
    for (const change of [{ manual_reason: "Outra conferência documental" }, { records: [] }]) {
      assert.deepEqual(reason(await call(actor, "POST", route, { ...body, ...change })), [409, "idempotency_conflict"]);
    }
    assert.equal(await admin.financialYardStampBatch.count({ where }), 1);
    assert.equal(await admin.financialYardStampItem.count({ where }), 1);
    assert.deepEqual(await admin.auditLog.findMany({
      where: auditWhere, select: { entity_id: true, metadata: true },
    }), [{ entity_id: created.batchId, metadata: { has_manual_reason: true } }]);

    const certain = ok(await call(actor, "POST", route, { mode: "certain", manual_reason: manualReason }), 201);
    assert.equal(ok(await call(reader, "GET", `${route}/${certain.batchId}`)).manualReason, null);
  });

  test("G2 geral da empresa sai da fila de outro leitor e volta quando o lote é desfeito", async () => {
    const org = await organization();
    const actor = await org.user("org");
    const reader = await org.user("org");
    const partyId = randomUUID();
    const titleId = await org.title(null, { party_id: partyId });
    const accountId = await org.account([]);
    const entryId = await org.entry(null, accountId, {
      title_id: titleId, occurred_at: new Date("2026-12-01T12:00:00Z"), amount: "100.01",
    });
    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", {
      mode: "manual", manual_reason: "Conferência do pátio", records: [{ type: "entry", record_id: entryId, yard_id: null }],
    }), 201);
    const path = `/financial-yard-stamps/batches/${batch.batchId}`;
    const totals = async () => (await listOf(reader)).map((row: { count: number }) => row.count);
    const queue = async (query = "") => ok(await call(reader, "GET", `/financial-yard-stamps/pending?view=records${query}`));
    const cards = async () => ok(await call(reader, "GET", "/financial-yard-stamps/pending?view=categories&limit=1")).categories;
    const filters = `&type=entry&account_id=${accountId}&party_id=${partyId}&from=2026-12-01&to=2026-12-01&limit=1`;
    const categoryCards = async (query = filters) =>
      ok(await call(reader, "GET", `/financial-yard-stamps/pending?view=categories${query}`)).categories;
    const summary = (category: string, count: number, amountCents: number) => ({ category, count, amountCents });
    const record = (category: string) => [
      { type: "entry", recordId: entryId, category, amountCents: 10001, unlinkedAccountId: null },
    ];
    assert.deepEqual(await totals(), [1, 1, 0], "rascunho ainda não remove nada");
    assert.deepEqual(await queue("&limit=1"), { records: [{ type: "entry", recordId: entryId }], nextOffset: 1 });
    assert.deepEqual(await queue("&offset=1&limit=1"), { records: [{ type: "title", recordId: titleId }], nextOffset: null });
    assert.deepEqual(await cards(), [
      summary("certain", 0, 0), summary("to_decide", 2, 20001), summary("company", 0, 0),
    ]);
    assert.deepEqual(await queue(`&category=to_decide${filters}`), { records: record("to_decide"), nextOffset: null });
    ok(await call(actor, "POST", `${path}/apply`, {}));
    assert.deepEqual(await totals(), [0, 0, 0]);
    assert.deepEqual(await queue(), { records: [], nextOffset: null });
    assert.deepEqual(await cards(), [
      summary("certain", 0, 0), summary("to_decide", 0, 0), summary("company", 2, 20001),
    ]);
    const firstPage = await queue("&category=company&limit=1");
    assert.deepEqual(firstPage, { records: record("company"), nextOffset: 1 });
    assert.deepEqual(await queue("&category=company&limit=1&offset=1"), {
      records: [{ type: "title", recordId: titleId, category: "company", amountCents: 10000, unlinkedAccountId: null }],
      nextOffset: null,
    });
    assert.deepEqual(await categoryCards(`${filters}&category=company`), [
      summary("company", 1, firstPage.records[0].amountCents),
    ]);
    assert.deepEqual(await queue(`&category=company${filters}`), { records: record("company"), nextOffset: null });
    assert.deepEqual(await queue(`&category=to_decide${filters}`), { records: [], nextOffset: null });
    for (const [field, misses] of [
      ["type", filters.replace("type=entry", "type=cheque")],
      ["account_id", filters.replace(accountId, randomUUID())],
      ["party_id", filters.replace(partyId, randomUUID())],
      ["period", filters.replaceAll("2026-12-01", "2026-12-02")],
    ]) {
      assert.deepEqual(await categoryCards(`${misses}&category=company`), [summary("company", 0, 0)], field);
      assert.deepEqual(await queue(`&category=company${misses}`), { records: [], nextOffset: null }, field);
    }
    assert.equal(ok(await call(reader, "GET", path)).status, "applied");
    assert.deepEqual([await yardsOfTitle(titleId), (await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } })).yard_id], [null, null]);
    const undo = ok(await call(reader, "POST", `${path}/undo`, { reason: "rever a decisão manual" }));
    assert.deepEqual(undo.undone, [titleId]);
    assert.deepEqual(await totals(), [1, 1, 0]);
    assert.deepEqual(await queue("&type=title"), { records: [{ type: "title", recordId: titleId }], nextOffset: null });
    assert.deepEqual(await categoryCards(), [
      summary("certain", 0, 0), summary("to_decide", 1, 10001), summary("company", 0, 0),
    ]);
    assert.deepEqual(await queue(`&category=company${filters}`), { records: [], nextOffset: null });
    assert.deepEqual(await queue(`&category=to_decide${filters}`), { records: record("to_decide"), nextOffset: null });
  });

  test("F2 cartões · origem certa e conta antiga seguem a simulação", async () => {
    const org = await organization();
    const actor = await org.user("org");
    const yardId = await org.yard();
    const active = await org.account([yardId]);
    const former = await org.account([]);
    const certain = await certainFamily(org, yardId, active, actor, 12.34);
    const old = await certainFamily(org, yardId, former, actor, 56.78);
    const get = async (query: string) => ok(await call(actor, "GET", `/financial-yard-stamps/pending?${query}`));
    assert.deepEqual((await get("view=categories&type=entry")).categories, [
      { category: "certain", count: 1, amountCents: 1234 },
      { category: "to_decide", count: 1, amountCents: 5678 },
      { category: "company", count: 0, amountCents: 0 },
    ]);
    assert.deepEqual((await get("view=records&type=entry&category=certain")).records, [
      { type: "entry", recordId: certain.entryId, category: "certain", amountCents: 1234, unlinkedAccountId: null },
    ]);
    assert.deepEqual((await get("view=records&type=entry&category=to_decide")).records, [
      { type: "entry", recordId: old.entryId, category: "to_decide", amountCents: 5678, unlinkedAccountId: former },
    ]);
    for (const query of ["view=categories&category=unknown", "view=records&category=company&category=certain"]) {
      assert.deepEqual(reason(await call(actor, "GET", `/financial-yard-stamps/pending?${query}`)), [400, "invalid_pending_category"]);
    }
  });

  for (const withTitle of [false, true]) {
    for (const timing of ["antes", "depois"]) {
      test(`G3 estorno ${timing} do Geral da empresa, ${withTitle ? "com título e cheque" : "avulso"}`, async () => {
        const org = await organization();
        const actor = await org.user("org");
        const reader = await org.user("org");
        const yardId = await org.yard();
        const accountId = await org.account([yardId]);
        const titleId = withTitle ? await org.title(null, { paid_amount: 100, status: "paid" }) : null;
        const entryId = await org.entry(null, accountId, { title_id: titleId });
        const chequeId = titleId ? await org.cheque(null, accountId, { title_id: titleId }) : null;
        const reverse = async () => ok(await call(actor, "POST", `/financial-entries/${entryId}/reverse`, {}), 201).id as string;
        const draft = async (recordId: string, yard: string | null) => ok(await call(actor, "POST", "/financial-yard-stamps/batches", {
          mode: "manual", manual_reason: "Conferência do pátio", records: [{ type: "entry", record_id: recordId, yard_id: yard }],
        }), 201);
        const pending = async () => ok(await call(reader, "GET", "/financial-yard-stamps/pending?view=records"));
        let reversalId = timing === "antes" ? await reverse() : null;
        const batch = await draft(entryId, null);
        const path = `/financial-yard-stamps/batches/${batch.batchId}`;
        ok(await call(actor, "POST", `${path}/apply`, {}));
        reversalId ??= await reverse();

        const entryIds = [entryId, reversalId].sort();
        const expected = [
          ...(chequeId ? [{ type: "cheque", recordId: chequeId }] : []),
          ...entryIds.map((recordId) => ({ type: "entry", recordId })),
          ...(titleId ? [{ type: "title", recordId: titleId }] : []),
        ];
        assert.deepEqual(await pending(), { records: [], nextOffset: null });
        const totals = async () => (await listOf(reader)).map((row: { count: number }) => row.count);
        assert.deepEqual(await totals(), [0, 0, 0]);
        const undo = ok(await call(reader, "POST", `${path}/undo`, { reason: "rever a família estornada" }));
        assert.deepEqual(undo.undone, [batch.families[0].familyId]);
        assert.deepEqual(undo.kept, []);
        assert.deepEqual(await pending(), { records: expected, nextOffset: null });
        assert.deepEqual(await totals(), [titleId ? 1 : 0, 2, chequeId ? 1 : 0]);

        const next = await draft(reversalId, yardId);
        ok(await call(actor, "POST", `/financial-yard-stamps/batches/${next.batchId}/apply`, {}));
        const entries = await admin.financialEntry.findMany({ where: { id: { in: entryIds } } });
        assert.deepEqual(entries.map((entry) => entry.yard_id), [yardId, yardId]);
        if (titleId) assert.equal(await yardsOfTitle(titleId), yardId);
        if (chequeId) assert.equal((await admin.cheque.findUniqueOrThrow({ where: { id: chequeId } })).yard_id, yardId);
      });
    }
  }

  test("T-CB-08 só quem vê a organização inteira", async () => {
    const org = await organization();
    const other = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const orgActor = await org.user("org");
    const restricted = await org.user("yard", yardId);

    const { titleId, entryId } = await certainFamily(org, yardId, accountId, orgActor);
    const myBatch = ok(await call(orgActor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);

    const paths = [
      ["GET", "/financial-yard-stamps/pending"],
      ["GET", "/financial-yard-stamps/pending?view=categories"],
      ["GET", "/financial-yard-stamps/pending?view=records&category=company"],
      ["GET", "/financial-yard-stamps/batches"],
      ["POST", "/financial-yard-stamps/batches"],
      ["GET", `/financial-yard-stamps/batches/${myBatch.batchId}`],
      ["POST", `/financial-yard-stamps/batches/${myBatch.batchId}/exclude`],
      ["POST", `/financial-yard-stamps/batches/${myBatch.batchId}/apply`],
      ["POST", `/financial-yard-stamps/batches/${myBatch.batchId}/undo`],
    ];

    // Restrito (só um pátio): 403 sem número.
    for (const [method, path] of paths) {
      const body = method === "POST" && path.endsWith("/undo") ? { reason: "justificativa suficiente" } : method === "POST" && path.endsWith("/exclude") ? { family_ids: [] } : undefined;
      assert.deepEqual(reason(await call(restricted, method, path, body)), [403, "organization_scope_required"], `${method} ${path}`);
    }

    // Outra organização: 404 igual a inexistente, sem dado.
    const foreign = await other.user("org");
    assert.deepEqual(reason(await call(foreign, "GET", `/financial-yard-stamps/batches/${randomUUID()}`)), [404, "batch_not_found"]);
    assert.deepEqual(reason(await call(foreign, "GET", `/financial-yard-stamps/batches/${myBatch.batchId}`)), [404, "batch_not_found"]);

    // A organização vê e marca.
    const pending = ok(await call(orgActor, "GET", "/financial-yard-stamps/pending"));
    assert.ok(Array.isArray(pending));
    ok(await call(orgActor, "POST", `/financial-yard-stamps/batches/${myBatch.batchId}/apply`, {}));
    assert.equal(await yardsOfTitle(titleId), yardId);

    const history = "/financial-yard-stamps/batches";
    for (const permission of ["financial_titles:update", "financial_entries:update"] as const) {
      const singlePermission = await org.user("org", undefined, [permission]);
      assert.deepEqual(reason(await call(singlePermission, "GET", history)), [403, "permission_required"]);
    }
    const listed = ok(await call(orgActor, "GET", history));
    assert.equal(listed.total, 1);
    assert.deepEqual(listed.items.map(({ id, appliedBy, status }: { id: string; appliedBy: string; status: string }) =>
      ({ id, appliedBy, status })), [{ id: myBatch.batchId, appliedBy: orgActor.userId, status: "applied" }]);
    assert.deepEqual(ok(await call(foreign, "GET", history)), { items: [], total: 0 });
    void entryId;
  });

  test("T-CB-11 conta antiga do pátio: confirma, grava e não religa", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const otherYard = await org.yard();
    const oldAccount = await org.account([]); // já não serve ao pátio
    const actor = await org.user("org");

    const { titleId, entryId, processId } = await (async () => {
      const t = await org.title(null);
      const e = await org.entry(null, oldAccount);
      const p = await org.process(yardId);
      await org.settle(p, t, e, oldAccount, actor.userId);
      return { titleId: t, entryId: e, processId: p };
    })();

    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    assert.equal(batch.families.length, 1, "a família da conta antiga entra no rascunho (pátio provado) para decidir");

    // Sem confirmação: 422.
    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {})), [422, "account_not_linked_to_yard"]);
    // Sem justificativa: 422.
    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, { confirm_former_account: true, justification: "curta" })), [422, "account_not_linked_to_yard"]);

    // Com as duas: grava o pátio sem criar vínculo.
    const applied = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {
      confirm_former_account: true, justification: "esta conta era deste pátio antes da troca de banco",
    }));
    assert.equal(applied.applied.length, 1);
    assert.equal(await yardsOfTitle(titleId), yardId);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } })).yard_id, yardId);
    const links = await admin.financialAccountYard.findMany({ where: { tenant_id: org.tenantId, account_id: oldAccount } });
    assert.equal(links.length, 0, "nenhum vínculo novo entre conta e pátio");
    const batchRow = await admin.financialYardStampBatch.findUniqueOrThrow({ where: { id: batch.batchId } });
    const confirmations = (batchRow.former_account_confirmations as Array<{ accountId: string }>) ?? [];
    assert.equal(confirmations.length, 1);
    assert.equal(confirmations[0].accountId, oldAccount);
    void processId;
  });

  // --- Sonda da junta (J2, J3, K4, K9) e as irmãs dela ---

  test("K4 devolucao depois de aplicar (marcacao a mao, rotas reais) deve ficar kept", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");
    const t = await org.title(null, { status: "paid", paid_amount: 100 });
    const cl = await org.entry(null, accountId, { title_id: t, payment_method: "check" });
    const ch = await org.cheque(null, accountId, { title_id: t, status: "cleared", cleared_entry_id: cl });
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records: [["title", t], ["cheque", ch], ["entry", cl]].map(([type, record_id]) => ({ type, record_id, yard_id: yardId, family_id: t })) }), 201);
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/apply`, {}));
    ok(await call(actor, "POST", `/cheques/${ch}/bounce`, { reason: "sem fundo na conferencia" }));
    const be = (await admin.cheque.findUniqueOrThrow({ where: { id: ch } })).bounce_entry_id!;
    const u = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/undo`, { reason: "justificativa do julgador" }));
    assert.equal(u.kept.length, 1);
    assert.deepEqual(u.keptReasons, [{ familyId: t, reason: "linked_record_after" }]);
    assert.deepEqual([await yardsOfTitle(t), await yardE(cl), await yardE(be)], [yardId, yardId, yardId], "compensação e devolução no mesmo pátio");
  });

  test("K4b modo certo com cheque compensado (lancamento com title_id, como o clear grava)", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");
    const wo = await org.workOrder();
    const t = await org.title(null, { work_order_id: wo, status: "paid", paid_amount: 100 });
    await org.process(yardId, { service_order_id: wo });
    const cl = await org.entry(null, accountId, { title_id: t, payment_method: "check" });
    await org.cheque(null, accountId, { title_id: t, status: "cleared", cleared_entry_id: cl });
    const other = await certainFamily(org, yardId, accountId, actor);
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    assert.equal(await admin.financialYardStampItem.count({ where: { batch_id: b.batchId, record_id: cl } }), 1, "a compensação entra uma vez só");
    const r = await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/apply`, {});
    assert.equal(r.status, 200);
    assert.deepEqual([await yardsOfTitle(t), await yardE(cl), await yardsOfTitle(other.titleId)], [yardId, yardId, yardId]);
  });

  test("K9 a mao com patio de outra organizacao", async () => {
    const org = await organization();
    const alien = await organization();
    const foreignYard = await alien.yard();
    const actor = await org.user("org");
    const t = await org.title(null);
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records: [{ type: "title", record_id: t, yard_id: foreignYard }] }), 201);
    const r = await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/apply`, {});
    assert.notEqual(r.status, 200);
    assert.equal(await yardsOfTitle(t), null);
  });

  const world = async () => {
    const org = await organization();
    const yardId = await org.yard();
    const yardB = await org.yard();
    const accountId = await org.account([yardId, yardB]);
    const actor = await org.user("org");
    return { org, yardId, yardB, accountId, actor };
  };
  const simApply = async (actor: Actor) => {
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/apply`, {}));
    return b;
  };
  const yardE = async (id: string) => (await admin.financialEntry.findUniqueOrThrow({ where: { id } })).yard_id;
  const transfer = (tenantId: string, processId: string) =>
    admin.custodyEvent.create({ data: { tenant_id: tenantId, process_id: processId, seq: 2, type: "YARD_TRANSFER", payload: {}, occurred_at: new Date(), prev_hash: "b".repeat(64), hash: "c".repeat(64) } });

  test("J2a titulo de OS anterior a transferencia nao e certo", async () => {
    const { org, yardB, actor } = await world();
    const wo = await org.workOrder();
    const t = await org.title(null, { work_order_id: wo, issue_date: new Date(Date.now() - 24 * 3600_000) });
    const p = await org.process(yardB, { service_order_id: wo });
    await transfer(org.tenantId, p);
    await simApply(actor);
    assert.equal(await yardsOfTitle(t), null);
  });

  test("J2b recebimento do balcao anterior a transferencia, com OS, nao e certo", async () => {
    const { org, yardB, accountId, actor } = await world();
    const wo = await org.workOrder();
    const t = await org.title(null, { work_order_id: wo, status: "paid", paid_amount: 100 });
    const e = await org.entry(null, accountId, { title_id: t });
    const p = await org.process(yardB, { service_order_id: wo });
    await org.settle(p, t, e, accountId, actor.userId, { paid_at: new Date(Date.now() - 3600_000) });
    await transfer(org.tenantId, p);
    await simApply(actor);
    assert.deepEqual([await yardsOfTitle(t), await yardE(e)], [null, null]);
  });

  test("J3 registro criado depois da simulacao recusa o lote inteiro; simulado de novo, entra no lote e volta no desfazer", async () => {
    const { org, yardId, accountId, actor } = await world();
    const { titleId, entryId } = await certainFamily(org, yardId, accountId, actor);
    const other = await certainFamily(org, yardId, accountId, actor);
    const stale = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    const late = await org.entry(null, accountId, { title_id: titleId });
    const refused = await call(actor, "POST", `/financial-yard-stamps/batches/${stale.batchId}/apply`, {});
    assert.deepEqual(reason(refused), [409, "batch_outdated"]);
    assert.deepEqual(refused.body.data, { families: [titleId] }, "diz qual família mudou");
    assert.deepEqual([await yardsOfTitle(titleId), await yardE(entryId), await yardE(late), await yardsOfTitle(other.titleId)], [null, null, null, null]);

    const b = await simApply(actor);
    assert.equal(await yardE(late), yardId);
    assert.equal(await admin.financialYardStampItem.count({ where: { batch_id: b.batchId, record_id: late } }), 1);
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/undo`, { reason: "justificativa do julgador" }));
    assert.equal(await yardE(late), null);
  });

  test("J3b registro a menos ou com outro valor tambem recusa o lote inteiro", async () => {
    const { org, yardId, accountId, actor } = await world();
    const { titleId } = await certainFamily(org, yardId, accountId, actor);
    const paid = await org.entry(null, accountId, { title_id: titleId });
    const refuses = async (label: string, change: () => Promise<unknown>) => {
      const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
      await change();
      assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {})), [409, "batch_outdated"], label);
      assert.deepEqual([await yardsOfTitle(titleId), await yardE(paid)], [null, null], label);
    };
    await refuses("lançamento com outro valor", () => admin.financialEntry.update({ where: { id: paid }, data: { amount: 90 } }));
    await refuses("título com outro valor", () => admin.financialTitle.update({ where: { id: titleId }, data: { amount: 90 } }));
    await refuses("lançamento a menos", () => admin.financialEntry.update({ where: { id: paid }, data: { deleted_at: new Date() } }));
  });

  test("J3c G1 a mao: membro ausente ou outro valor recusa o lote inteiro", async () => {
    const { org, yardId, accountId, actor } = await world();
    const titleId = await org.title(null);
    const records = [{ type: "title", record_id: titleId, yard_id: yardId }];
    const first = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records }), 201);
    const late = await org.entry(null, accountId, { title_id: titleId });
    const refused = await call(actor, "POST", `/financial-yard-stamps/batches/${first.batchId}/apply`, {});
    assert.deepEqual(reason(refused), [409, "manual_family_incomplete"]);
    assert.deepEqual(refused.body.data, { families: [{ familyId: titleId, missing: [{ type: "entry", recordId: late }] }] });
    assert.deepEqual([await yardsOfTitle(titleId), await yardE(late)], [null, null]);
    const stored = ok(await call(actor, "GET", `/financial-yard-stamps/batches/${first.batchId}`));
    assert.equal(stored.status, "draft");
    assert.ok(stored.items.every((item: { status: string }) => item.status === "proposed"));
    const second = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records }), 201);
    await admin.financialTitle.update({ where: { id: titleId }, data: { amount: 90 } });
    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${second.batchId}/apply`, {})), [409, "batch_outdated"]);
    assert.deepEqual([await yardsOfTitle(titleId), await yardE(late)], [null, null]);
  });

  test("J2c mudanca de patio anterior ao titulo nao tira a certeza; titulo com mudanca gravada depois, tira", async () => {
    const { org, yardB, actor } = await world();
    const titleOf = async (issuedHoursAgo: number, event: { occurred_at: Date; created_at: Date }) => {
      const wo = await org.workOrder();
      const issued = new Date(Date.now() - issuedHoursAgo * 3600_000);
      const id = await org.title(null, { work_order_id: wo, issue_date: issued, created_at: issued });
      const p = await org.process(yardB, { service_order_id: wo });
      await admin.custodyEvent.create({ data: { tenant_id: org.tenantId, process_id: p, seq: 2, type: "YARD_TRANSFER", payload: {}, prev_hash: "b".repeat(64), hash: "c".repeat(64), ...event } });
      return id;
    };
    const old = new Date(Date.now() - 30 * 3600_000);
    const before = await titleOf(24, { occurred_at: old, created_at: old });
    const writtenLater = await titleOf(24, { occurred_at: old, created_at: new Date() });
    await simApply(actor);
    assert.deepEqual([await yardsOfTitle(before), await yardsOfTitle(writtenLater)], [yardB, null]);
  });

  test("J2e recusa do balcao e final: o titulo de OS, certo por si, nao traz o recebimento de volta", async () => {
    const { org, yardB, accountId, actor } = await world();
    const wo = await org.workOrder();
    const t = await org.title(null, { work_order_id: wo, status: "paid", paid_amount: 100 });
    const e = await org.entry(null, accountId, { title_id: t });
    const p = await org.process(yardB, { service_order_id: wo, created_at: new Date() });
    await org.settle(p, t, e, accountId, actor.userId, { paid_at: new Date(Date.now() - 3600_000) }); // processo criado depois do pagamento
    await simApply(actor);
    assert.deepEqual([await yardsOfTitle(t), await yardE(e)], [null, null]);
  });

  test("J2d dois recebimentos do mesmo titulo: um recusado recusa os dois; os dois certos formam uma familia so", async () => {
    const { org, yardB, accountId, actor } = await world();
    const twice = async (firstPaidHoursAgo: number, moved: boolean) => {
      const t = await org.title(null);
      const entries = [await org.entry(null, accountId, { title_id: t }), await org.entry(null, accountId, { title_id: t })];
      const first = await org.process(yardB);
      await org.settle(first, t, entries[0], accountId, actor.userId, { paid_at: new Date(Date.now() - firstPaidHoursAgo * 3600_000) });
      if (moved) await transfer(org.tenantId, first);
      await org.settle(await org.process(yardB), t, entries[1], accountId, actor.userId);
      return [t, ...entries];
    };
    const refusedRecords = await twice(2, true);
    const certainRecords = await twice(2, false);
    const b = await simApply(actor);
    const yards = async ([t, ...entries]: string[]) => [await yardsOfTitle(t), ...(await Promise.all(entries.map(yardE)))];
    assert.deepEqual(await yards(refusedRecords), [null, null, null]);
    assert.deepEqual(await yards(certainRecords), [yardB, yardB, yardB]);
    assert.equal(await admin.financialYardStampItem.count({ where: { batch_id: b.batchId } }), 3);
  });

  /** Família certa de título de OS (o pátio vem da custódia) com lançamento, estorno, cheque, compensação e devolução. */
  const wholeFamily = async (org: Awaited<ReturnType<typeof organization>>, yardId: string, accountId: string) => {
    const wo = await org.workOrder();
    const t = await org.title(null, { work_order_id: wo });
    await org.process(yardId, { service_order_id: wo });
    const paid = await org.entry(null, accountId, { title_id: t });
    const reversal = await org.entry(null, accountId, { direction: "out", reversal_of: paid });
    const cleared = await org.entry(null, accountId, { title_id: t, payment_method: "check" });
    const bounce = await org.entry(null, accountId, { direction: "out", payment_method: "check" });
    const ch = await org.cheque(null, accountId, { title_id: t, status: "bounced", cleared_entry_id: cleared, bounce_entry_id: bounce });
    const entries = { "lançamento": paid, estorno: reversal, "compensação": cleared, "devolução": bounce };
    const setYard = async (member: string, yard: string | null) =>
      member === "cheque"
        ? admin.cheque.update({ where: { id: ch }, data: { yard_id: yard } })
        : admin.financialEntry.update({ where: { id: entries[member as keyof typeof entries] }, data: { yard_id: yard } });
    const yards = async () => [
      await yardsOfTitle(t), ...(await Promise.all(Object.values(entries).map(yardE))), (await admin.cheque.findUniqueOrThrow({ where: { id: ch } })).yard_id,
    ];
    return { t, members: [...Object.keys(entries), "cheque"], setYard, yards };
  };

  test("J4a membro que ja tem outro patio leva a familia inteira para a pessoa", async () => {
    const { org, yardId, yardB, accountId, actor } = await world();
    const family = await wholeFamily(org, yardId, accountId);
    const other = await certainFamily(org, yardId, accountId, actor);
    const proposed = async () => ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201).families.map((f: { familyId: string }) => f.familyId);
    for (const member of family.members) {
      await family.setYard(member, yardB);
      assert.deepEqual(await proposed(), [other.titleId], `${member} em outro pátio`);
      await family.setYard(member, null);
    }
    // Recebimento do balcão: a mesma regra.
    const counter = await org.entry(yardB, accountId, { title_id: other.titleId });
    assert.deepEqual(await proposed(), [family.t], "balcão com lançamento em outro pátio");
    await admin.financialEntry.update({ where: { id: counter }, data: { yard_id: null } });
    await family.setYard("cheque", yardB);
    await simApply(actor);
    assert.deepEqual(await family.yards(), [null, null, null, null, null, yardB], "nada da família foi gravado");
    assert.deepEqual([await yardsOfTitle(other.titleId), await yardE(counter)], [yardId, yardId], "a outra família entrou");
  });

  test("G1 rascunho manual fecha título, pagamento, estorno, cheque, compensação e devolução", async () => {
    const { org, yardId, accountId, actor } = await world();
    const family = await wholeFamily(org, yardId, accountId);
    const counterPayment = await org.entry(null, accountId);
    await org.settle(await org.process(yardId), family.t, counterPayment, accountId, actor.userId);
    const create = () => call(actor, "POST", "/financial-yard-stamps/batches", {
      mode: "manual", manual_reason: "Conferência do pátio", records: [{ type: "entry", record_id: counterPayment, yard_id: yardId }],
    });
    const incomplete = ok(await create(), 201);
    await admin.financialYardStampItem.updateMany({
      where: { tenant_id: org.tenantId, batch_id: incomplete.batchId, record_id: counterPayment },
      data: { status: "excluded" },
    });
    const refused = await call(actor, "POST", `/financial-yard-stamps/batches/${incomplete.batchId}/apply`, {});
    assert.deepEqual(reason(refused), [409, "manual_family_incomplete"]);
    assert.deepEqual(refused.body.data, { families: [{ familyId: family.t, missing: [{ type: "entry", recordId: counterPayment }] }] });
    assert.deepEqual([...(await family.yards()), await yardE(counterPayment)], Array(7).fill(null));
    const batch = ok(await create(), 201);
    assert.deepEqual(batch.families.map((row: { familyId: string; items: unknown[] }) => [row.familyId, row.items.length]), [[family.t, 7]]);
    assert.deepEqual(await family.yards(), Array(6).fill(null));
    const applied = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    assert.deepEqual(applied.applied, [family.t]);
    assert.deepEqual([...(await family.yards()), await yardE(counterPayment)], Array(7).fill(yardId));
  });

  test("J4b membro que ganha outro patio depois da simulacao recusa o lote inteiro", async () => {
    const { org, yardId, yardB, accountId, actor } = await world();
    const family = await wholeFamily(org, yardId, accountId);
    const other = await certainFamily(org, yardId, accountId, actor);
    for (const member of family.members) {
      const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
      await family.setYard(member, yardB);
      const reply = await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/apply`, {});
      assert.deepEqual(reason(reply), [409, "batch_outdated"], member);
      await family.setYard(member, null);
      assert.deepEqual([...(await family.yards()), await yardsOfTitle(other.titleId)], Array(7).fill(null), member);
    }
  });

  test("J4c membro que ja tem o mesmo patio nao tira a certeza nem e gravado de novo", async () => {
    const { org, yardId, accountId, actor } = await world();
    const family = await wholeFamily(org, yardId, accountId);
    await family.setYard("lançamento", yardId);
    await family.setYard("devolução", yardId);
    const b = await simApply(actor);
    assert.deepEqual(await family.yards(), Array(6).fill(yardId));
    assert.equal(await admin.financialYardStampItem.count({ where: { batch_id: b.batchId } }), 4, "só o que estava sem pátio");
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/undo`, { reason: "volta o que o lote gravou" }));
    assert.deepEqual(await family.yards(), [null, yardId, null, null, yardId, null], "desfazer não mexe no que o lote não gravou");
  });

  test("K4c estorno depois de aplicar, com cada registro em familia propria, segura a familia do original", async () => {
    const { org, yardId, accountId, actor } = await world();
    const original = await org.entry(null, accountId);
    const untouched = await org.entry(null, accountId);
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records: [original, untouched].map((record_id) => ({ type: "entry", record_id, yard_id: yardId })) }), 201);
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/apply`, {}));
    await org.entry(yardId, accountId, { direction: "out", reversal_of: original });
    const undo = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/undo`, { reason: "justificativa do julgador" }));
    assert.deepEqual([undo.kept, undo.undone], [[original], [untouched]]);
    assert.deepEqual([await yardE(original), await yardE(untouched)], [yardId, null]);
  });

  test("K4d devolucao em curso durante o desfazer: o desfazer espera e segura a familia", async () => {
    const { org, yardId, accountId, actor } = await world();
    const cleared = await org.entry(null, accountId);
    const ch = await org.cheque(null, accountId, { status: "cleared", cleared_entry_id: cleared });
    const records = [["cheque", ch], ["entry", cleared]].map(([type, record_id]) => ({ type, record_id, yard_id: yardId, family_id: ch }));
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records }), 201);
    ok(await call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/apply`, {}));
    let bounced = "";
    const undoing = await admin.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM cheques WHERE id = ${ch}::uuid FOR UPDATE`;
      const entry = await tx.financialEntry.create({
        data: { tenant_id: org.tenantId, yard_id: yardId, account_id: accountId, direction: "out", amount: 100, currency: "BRL", payment_method: "check", competencia: month },
      });
      bounced = entry.id;
      await tx.cheque.update({ where: { id: ch }, data: { status: "bounced", bounce_entry_id: entry.id } });
      const pending = call(actor, "POST", `/financial-yard-stamps/batches/${b.batchId}/undo`, { reason: "justificativa do julgador" });
      await waitForOwnBlockedStatement(admin, { applicationName: APP, fragment: "cheques", label: "desfazer espera a devolução" });
      return { pending };
    }, { timeout: 30_000 });
    assert.deepEqual(ok(await undoing.pending).kept, [ch]);
    assert.deepEqual([await yardE(cleared), await yardE(bounced)], [yardId, yardId]);
  });

  // --- Achados da conferência: cheque antigo ligado depois, família com dois pátios e corridas ---

  /** Dois pátios, conta só de A, conta só de B, conta dos dois, e duas pessoas da organização inteira. */
  const twoYards = async () => {
    const org = await organization();
    const A = await org.yard();
    const B = await org.yard();
    const [accA, accB, both] = [await org.account([A]), await org.account([B]), await org.account([A, B])];
    const [boss, payer] = [await org.user("org"), await org.user("org")];
    const workOrderTitle = async () => {
      const wo = await org.workOrder();
      const id = await org.title(null, { work_order_id: wo });
      await org.process(A, { service_order_id: wo });
      return id;
    };
    return { org, A, B, accA, accB, both, boss, payer, workOrderTitle };
  };
  type Pair = readonly [type: string, recordId: string, yardId: string | null];
  const manual = (actor: Actor, familyId: string, pairs: readonly Pair[]) =>
    call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records: pairs.map(([type, record_id, yard_id]) => ({ type, record_id, yard_id, family_id: familyId })) });
  const certain = async (actor: Actor) => ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201).batchId as string;
  const applyBatch = (actor: Actor, batchId: string) => call(actor, "POST", `/financial-yard-stamps/batches/${batchId}/apply`, {});
  const undoBatch = (actor: Actor, batchId: string) => call(actor, "POST", `/financial-yard-stamps/batches/${batchId}/undo`, { reason: "pátio marcado por engano" });
  const linkCheque = (actor: Actor, chequeId: string, titleId: string) => call(actor, "PATCH", `/cheques/${chequeId}`, { title_id: titleId });
  const pay = (actor: Actor, titleId: string, accountId: string) =>
    call(actor, "POST", `/financial-titles/${titleId}/pay`, { amount: 100, payment_method: "pix", account_id: accountId });
  const chequeRow = async (id: string) => admin.cheque.findUniqueOrThrow({ where: { id } });
  const batchStatus = async (id: string) => (await admin.financialYardStampBatch.findUniqueOrThrow({ where: { id } })).status;
  const moneyOf = async (titleId: string) => {
    const row = await admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } });
    const entries = await admin.financialEntry.findMany({ where: { title_id: titleId } });
    return { yard: row.yard_id, status: row.status, paid: Number(row.paid_amount), entries: entries.map((entry) => entry.yard_id) };
  };

  /** Prende o título por fora, põe os dois concorrentes na fila NESTA ordem (barreira de bloqueio) e solta. */
  const race = async (titleId: string, first: () => Promise<Reply>, second: () => Promise<Reply>): Promise<[Reply, Reply]> => {
    const waiting = async (expected: number) => {
      const deadline = Date.now() + 8_000;
      while ((await countBlockedStatements(admin, { applicationName: APP, fragment: "financial_titles" })) < expected) {
        if (Date.now() > deadline) assert.fail(`barreira: ${expected} concorrente(s) não esperaram pelo título`);
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    };
    const pending = await admin.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM financial_titles WHERE id = ${titleId}::uuid FOR UPDATE`;
      const one = first();
      await waiting(1);
      const two = second();
      await waiting(2);
      return { one, two };
    }, { timeout: 30_000 });
    return [await pending.one, await pending.two];
  };

  test("P2a cheque antigo do mesmo patio ligado depois de aplicar segura a familia no desfazer", async () => {
    const { org, A, accA, boss, payer, workOrderTitle } = await twoYards();
    const t = await workOrderTitle();
    const ch = await org.cheque(A, accA); // mais velho que o lote
    const batchId = await certain(boss);
    ok(await applyBatch(boss, batchId));
    ok(await linkCheque(payer, ch, t));
    const undo = ok(await undoBatch(boss, batchId));
    assert.deepEqual([undo.undone, undo.keptReasons], [[], [{ familyId: t, reason: "linked_record_after" }]]);
    assert.deepEqual([await yardsOfTitle(t), (await chequeRow(ch)).yard_id], [A, A]);
  });

  test("P2b cheque antigo sem patio, que herdou o patio do carimbo, nunca fica para tras num desfazer", async () => {
    const { org, A, both, boss, payer } = await twoYards();
    const t = await org.title(null);
    const ch = await org.cheque(null, both);
    const { batchId } = ok(await manual(boss, t, [["title", t, A]]), 201);
    ok(await applyBatch(boss, batchId));
    ok(await linkCheque(payer, ch, t));
    assert.equal((await chequeRow(ch)).yard_id, A, "o cheque herda o pátio do carimbo");
    const undo = ok(await undoBatch(boss, batchId));
    assert.deepEqual([undo.undone, undo.keptReasons], [[], [{ familyId: t, reason: "linked_record_after" }]]);
    assert.deepEqual([await yardsOfTitle(t), (await chequeRow(ch)).yard_id], [A, A], "título e cheque seguem juntos");
  });

  test("P2b2 cheque ja ligado antes, solto e ligado de novo depois de aplicar, tambem herda e segura a familia", async () => {
    const { org, A, both, boss, payer } = await twoYards();
    const t = await org.title(null);
    const ch = await org.cheque(null, both, { title_id: t });
    const { batchId } = ok(await manual(boss, t, [["title", t, A]]), 201);
    ok(await applyBatch(boss, batchId));
    ok(await call(payer, "POST", `/cheques/${ch}/unlink-title`, { justification: "troca da forma de pagamento" }));
    ok(await linkCheque(payer, ch, t));
    assert.equal((await chequeRow(ch)).yard_id, A);
    const undo = ok(await undoBatch(boss, batchId));
    assert.deepEqual([undo.undone, undo.keptReasons], [[], [{ familyId: t, reason: "linked_record_after" }]]);
  });

  test("P2b3 cheque que o proprio lote marcou nao conta como ligado depois: tudo volta ao vazio", async () => {
    const { org, A, both, boss } = await twoYards();
    const [t1, t2] = [await org.title(null), await org.title(null)];
    const [ch1, ch2] = [await org.cheque(null, both, { title_id: t1 }), await org.cheque(null, both, { title_id: t2 })];
    // A segunda família vem repartida no corpo; o vínculo real prevalece.
    const records = [["title", t1, t1], ["cheque", ch1, t1], ["title", t2, t2], ["cheque", ch2, ch2]].map(([type, record_id, family_id]) => ({ type, record_id, family_id, yard_id: A }));
    const { batchId } = ok(await call(boss, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records }), 201);
    ok(await applyBatch(boss, batchId));
    const yards = async () => [await yardsOfTitle(t1), (await chequeRow(ch1)).yard_id, await yardsOfTitle(t2), (await chequeRow(ch2)).yard_id];
    assert.deepEqual(await yards(), [A, A, A, A]);
    const undo = ok(await undoBatch(boss, batchId));
    assert.deepEqual([[...undo.undone].sort(), undo.kept], [[t1, t2].sort(), []]);
    assert.deepEqual(await yards(), [null, null, null, null]);
  });

  test("P2c cheque antigo ligado entre simular e aplicar recusa o lote inteiro, a mao e no modo certo", async () => {
    const { org, A, B, accA, accB, boss, payer, workOrderTitle } = await twoYards();
    const t = await org.title(null);
    const ch = await org.cheque(B, accB);
    const { batchId } = ok(await manual(boss, t, [["title", t, A]]), 201);
    ok(await linkCheque(payer, ch, t));
    const refused = await applyBatch(boss, batchId);
    assert.deepEqual([reason(refused), refused.body.data], [[409, "batch_outdated"], { families: [t] }]);
    assert.deepEqual([await yardsOfTitle(t), (await chequeRow(ch)).yard_id, await batchStatus(batchId)], [null, B, "draft"]);

    // No modo certo, o cheque que já é do mesmo pátio não entra no lote, mas a família também mudou.
    const wo = await workOrderTitle();
    const same = await org.cheque(A, accA);
    const certainId = await certain(boss);
    ok(await linkCheque(payer, same, wo));
    assert.deepEqual(reason(await applyBatch(boss, certainId)), [409, "batch_outdated"]);
    assert.equal(await yardsOfTitle(wo), null);
  });

  test("P5b a mao, a mesma familia com dois patios e recusada ao simular e ao aplicar, sem gravar nada", async () => {
    const { org, A, B, accB, boss } = await twoYards();
    const t = await org.title(null, { status: "paid", paid_amount: 100 });
    const e = await org.entry(null, accB, { title_id: t });
    const refused = await manual(boss, t, [["title", t, A], ["entry", e, B]]);
    assert.deepEqual([reason(refused), refused.body.data], [[422, "family_yard_mismatch"], { families: [t] }]);
    // A mesma família escrita com maiúsculas não escapa.
    const upper = [["title", t, A, t], ["entry", e, B, t.toUpperCase()]].map(([type, record_id, yard_id, family_id]) => ({ type, record_id, yard_id, family_id }));
    assert.deepEqual(reason(await call(boss, "POST", "/financial-yard-stamps/batches", { mode: "manual", manual_reason: "Conferência do pátio", records: upper })), [422, "family_yard_mismatch"]);
    assert.equal(await admin.financialYardStampBatch.count({ where: { tenant_id: org.tenantId } }), 0, "nenhum rascunho");

    // Rascunho que já está gravado com dois pátios: o aplicar também recusa.
    const { batchId } = ok(await manual(boss, t, [["title", t, B], ["entry", e, B]]), 201);
    await admin.financialYardStampItem.updateMany({ where: { batch_id: batchId, record_id: t }, data: { proposed_yard_id: A } });
    assert.deepEqual(reason(await applyBatch(boss, batchId)), [422, "family_yard_mismatch"]);
    assert.deepEqual([await yardsOfTitle(t), await yardE(e), await batchStatus(batchId)], [null, null, "draft"]);
  });

  test("P5b2 a mao, titulo num patio e cheque em outro, com conta que serve aos dois, e recusado", async () => {
    const { org, A, B, both, boss } = await twoYards();
    const t = await org.title(null);
    const ch = await org.cheque(null, both, { title_id: t });
    assert.deepEqual(reason(await manual(boss, t, [["title", t, A], ["cheque", ch, B]])), [422, "family_yard_mismatch"]);
    assert.deepEqual([await yardsOfTitle(t), (await chequeRow(ch)).yard_id], [null, null]);
  });

  test("R1 pagar por conta de outro patio atras do aplicar recebe a mesma recusa de quem chega depois", async () => {
    const { A, accA, accB, boss, payer, workOrderTitle } = await twoYards();
    const t = await workOrderTitle();
    const batchId = await certain(boss);
    const [applied, paid] = await race(t, () => applyBatch(boss, batchId), () => pay(payer, t, accB));
    assert.equal(applied.status, 200);
    assert.deepEqual(reason(paid), [422, "account_not_linked_to_yard"]);
    assert.deepEqual(await moneyOf(t), { yard: A, status: "open", paid: 0, entries: [] });
    assert.deepEqual(reason(await pay(payer, t, accB)), reason(paid), "em sequência, a mesma recusa");

    // Pela conta do mesmo pátio, a corrida termina com o dinheiro no pátio do título.
    const same = await workOrderTitle();
    const other = await certain(boss);
    const [appliedSame, paidSame] = await race(same, () => applyBatch(boss, other), () => pay(payer, same, accA));
    assert.deepEqual([appliedSame.status, paidSame.status], [200, 201]);
    assert.deepEqual(await moneyOf(same), { yard: A, status: "paid", paid: 100, entries: [A] });
  });

  test("R1b pagar atras do desfazer nao leva o patio que o titulo acabou de perder", async () => {
    const { both, boss, payer, workOrderTitle } = await twoYards();
    const t = await workOrderTitle();
    const batchId = await certain(boss);
    ok(await applyBatch(boss, batchId));
    const [undone, paid] = await race(t, () => undoBatch(boss, batchId), () => pay(payer, t, both));
    assert.deepEqual(ok(undone).undone, [t]);
    assert.deepEqual(reason(paid), [400, "yard_id_required"]);
    assert.deepEqual(await moneyOf(t), { yard: null, status: "open", paid: 0, entries: [] });
    assert.deepEqual(reason(await pay(payer, t, both)), reason(paid), "em sequência, a mesma recusa");
  });

  test("R5 ligar cheque de outro patio atras do aplicar recebe a mesma recusa de quem chega depois", async () => {
    const { org, A, B, accB, boss, payer, workOrderTitle } = await twoYards();
    const withYard = await workOrderTitle();
    const ch = await org.cheque(B, accB);
    const first = await certain(boss);
    const [applied, linked] = await race(withYard, () => applyBatch(boss, first), () => linkCheque(payer, ch, withYard));
    assert.equal(applied.status, 200);
    assert.deepEqual(reason(linked), [400, "invalid_title_reference"]);
    assert.deepEqual(reason(await linkCheque(payer, ch, withYard)), reason(linked), "em sequência, a mesma recusa");
    assert.deepEqual([await yardsOfTitle(withYard), (await chequeRow(ch)).title_id], [A, null]);

    // Cheque novo, já ligado ao título, em conta que só serve ao outro pátio.
    const t = await workOrderTitle();
    const second = await certain(boss);
    const create = () => call(payer, "POST", "/cheques", { account_id: accB, title_id: t, direction: "received", cheque_number: "77", bank: "001", amount: 100, currency: "BRL", is_sight: true });
    const [appliedToo, created] = await race(t, () => applyBatch(boss, second), create);
    assert.equal(appliedToo.status, 200);
    assert.deepEqual(reason(created), [422, "account_not_linked_to_yard"]);
    assert.deepEqual(reason(await create()), reason(created), "em sequência, a mesma recusa");
    assert.deepEqual([await yardsOfTitle(t), await admin.cheque.count({ where: { title_id: t } })], [A, 0]);
  });

  test("R6-controle sequencia depois do carimbo com pedido de outro patio", async () => {
    const { org, A, B, both, boss, payer } = await twoYards();
    const t = await org.title(null);
    const ch = await org.cheque(null, both, { title_id: t, status: "deposited" });
    const { batchId } = ok(await manual(boss, t, [["title", t, A], ["cheque", ch, A]]), 201);
    ok(await applyBatch(boss, batchId));
    const cleared = await call(payer, "POST", `/cheques/${ch}/clear`, { yard_id: B });
    assert.equal(cleared.status, 200);
    assert.deepEqual(await moneyOf(t), { yard: A, status: "paid", paid: 100, entries: [A] });
    assert.deepEqual([(await chequeRow(ch)).yard_id, (await chequeRow(ch)).status], [A, "cleared"]);
  });
  test("R6 compensar cheque antigo atras do carimbo respeita a mesma decisao sequencial", async () => {
    const { org, A, B, both, boss, payer } = await twoYards();
    const t = await org.title(null);
    const ch = await org.cheque(null, both, { title_id: t, status: "deposited" });
    const { batchId } = ok(await manual(boss, t, [["title", t, A], ["cheque", ch, A]]), 201);
    const clear = () => call(payer, "POST", `/cheques/${ch}/clear`, { yard_id: B });
    const [applied, cleared] = await race(t, () => applyBatch(boss, batchId), clear);
    assert.equal(applied.status, 200);
    assert.equal(cleared.status, 200);
    assert.deepEqual(await moneyOf(t), { yard: A, status: "paid", paid: 100, entries: [A] });
    assert.deepEqual([(await chequeRow(ch)).yard_id, (await chequeRow(ch)).status], [A, "cleared"]);
  });
  test("R6b conta antiga confirmada nao volta a receber: compensar recusa igual antes e depois do carimbo", async () => {
    const { org, A, B, accB, boss, payer, workOrderTitle } = await twoYards();
    for (const concurrent of [false, true]) {
      const t = await workOrderTitle();
      const ch = await org.cheque(null, accB, { title_id: t, status: "deposited" });
      const batchId = await certain(boss);
      const apply = () => call(boss, "POST", `/financial-yard-stamps/batches/${batchId}/apply`, {
        confirm_former_account: true, justification: "esta conta era deste pátio antes da troca de banco",
      });
      const clear = () => call(payer, "POST", `/cheques/${ch}/clear`, { yard_id: B });
      const [applied, cleared] = concurrent ? await race(t, apply, clear) : [await apply(), await clear()];
      assert.equal(applied.status, 200, applied.status === 200 ? "" : JSON.stringify(applied.body));
      assert.deepEqual(reason(cleared), [422, "account_not_linked_to_yard"]);
      assert.deepEqual(await moneyOf(t), { yard: A, status: "open", paid: 0, entries: [] });
      assert.deepEqual([(await chequeRow(ch)).yard_id, (await chequeRow(ch)).status], [A, "deposited"]);
    }
  });
  test("P3a dois lotes do mesmo titulo ao mesmo tempo: um grava, o outro recebe 409 e nada fica pela metade", async () => {
    const { org, A, B, boss, payer } = await twoYards();
    for (let round = 0; round < 6; round += 1) {
      const [t, own] = [await org.title(null), await org.title(null)]; // `own` só está no lote de B
      const forA = ok(await manual(boss, t, [["title", t, A]]), 201).batchId as string;
      const forB = ok(await manual(payer, t, [["title", t, B], ["title", own, B]]), 201).batchId as string;
      const [first, second] = await race(t, () => applyBatch(boss, forA), () => applyBatch(payer, forB));
      assert.equal(first.status, 200, "quem chegou primeiro grava");
      assert.deepEqual(reason(second), [409, "batch_outdated"]);
      assert.deepEqual([await yardsOfTitle(t), await yardsOfTitle(own)], [A, null]);
      assert.deepEqual([await batchStatus(forA), await batchStatus(forB)], ["applied", "draft"]);
      assert.equal(await admin.financialYardStampItem.count({ where: { batch_id: forB, status: "applied" } }), 0);
      assert.equal(await admin.financialTitleChange.count({ where: { title_id: t } }), 1);
    }
  });
}
