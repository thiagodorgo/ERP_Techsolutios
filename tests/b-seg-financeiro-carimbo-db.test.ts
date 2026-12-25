// B-SEG-FINANCEIRO-CARIMBO (F1, servidor) — o carimbo de pátio do dinheiro legado, no PostgreSQL, pela rota HTTP,
// sob papel NOSUPERUSER NOBYPASSRLS. Recorte: só a organização inteira marca (403 aos demais); lote de outra
// organização é 404 igual a inexistente. TC's: T-CB-01..08 e T-CB-11 (a tela — T-CB-10 — é da F2).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL?.trim();
const APP = buildApplicationName("fin-carimbo");

// As rotas do carimbo exigem só as duas primeiras; as outras duas são da devolução de cheque, pela rota real; o alcance de organização inteira vem do serviço.
const PERMISSIONS = ["financial_titles:update", "financial_entries:update", "cheques:update", "financial_entries:create"] as const;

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
    const user = async (scope: "org" | "yard" | "none", yardId?: string): Promise<Actor> => {
      const userId = (await admin.user.create({ data: { tenant_id: tenantId, name: "F", email: `${randomUUID()}@example.invalid` } })).id;
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
      for (const key of PERMISSIONS) {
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
    const cheque = async (yardId: string | null, accountId: string, extra: Record<string, unknown> = {}) =>
      (
        await admin.cheque.create({
          data: {
            tenant_id: tenantId, yard_id: yardId, account_id: accountId, direction: "received", cheque_number: "1", bank: "001",
            amount: 100, currency: "BRL", status: "registered", ...extra,
          },
        })
      ).id;
    const workOrder = async () => (await admin.workOrder.create({ data: { tenant_id: tenantId, code: randomUUID().slice(0, 12), title: "OS" } })).id;
    const process = async (yardId: string | null, extra: Record<string, unknown> = {}) =>
      (
        await admin.impoundProcess.create({
          data: {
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
  async function certainFamily(org: Awaited<ReturnType<typeof organization>>, yardId: string, accountId: string, actor: Actor) {
    const titleId = await org.title(null);
    const entryId = await org.entry(null, accountId);
    const processId = await org.process(yardId);
    await org.settle(processId, titleId, entryId, accountId, actor.userId);
    return { titleId, entryId, processId };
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

  test("T-CB-02 simular e conferir não muda nenhum registro", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    const { titleId, entryId } = await certainFamily(org, yardId, accountId, actor);
    const before = await admin.$queryRawUnsafe(
      `SELECT to_jsonb(t) AS row FROM financial_titles t WHERE tenant_id = $1::uuid AND id = $2::uuid
       UNION ALL SELECT to_jsonb(t) FROM financial_entries t WHERE tenant_id = $1::uuid AND id = $3::uuid`,
      org.tenantId, titleId, entryId,
    );
    ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "certain" }), 201);
    const after = await admin.$queryRawUnsafe(
      `SELECT to_jsonb(t) AS row FROM financial_titles t WHERE tenant_id = $1::uuid AND id = $2::uuid
       UNION ALL SELECT to_jsonb(t) FROM financial_entries t WHERE tenant_id = $1::uuid AND id = $3::uuid`,
      org.tenantId, titleId, entryId,
    );
    assert.deepEqual(after, before, "o retrato (inclusive updated_at) é igual");
    assert.equal((await admin.financialTitle.findUniqueOrThrow({ where: { id: titleId } })).yard_id, null);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: entryId } })).yard_id, null);
  });

  test("T-CB-03 aplicar muda só o pátio e a soma fecha", async () => {
    const org = await organization();
    const yardId = await org.yard();
    const accountId = await org.account([yardId]);
    const actor = await org.user("org");

    const { titleId, entryId } = await certainFamily(org, yardId, accountId, actor);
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
      mode: "manual",
      records: [{ type: "entry", record_id: alienEntryId, yard_id: yardId }],
    });
    const badBatch = ok(bad, 201);
    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${badBatch.batchId}/apply`, {})), [422, "account_not_linked_to_yard"]);
    assert.equal((await admin.financialEntry.findUniqueOrThrow({ where: { id: alienEntryId } })).yard_id, null);

    // Pátio escolhido vai a cada registro marcado; a conta que serve passa.
    const batch = ok(await call(actor, "POST", "/financial-yard-stamps/batches", {
      mode: "manual",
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
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", records: [["title", t], ["cheque", ch], ["entry", cl]].map(([type, record_id]) => ({ type, record_id, yard_id: yardId, family_id: t })) }), 201);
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
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", records: [{ type: "title", record_id: t, yard_id: foreignYard }] }), 201);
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

  test("J3c a mao: registro novo ligado a familia ou outro valor recusa o lote inteiro", async () => {
    const { org, yardId, accountId, actor } = await world();
    const titleId = await org.title(null);
    const records = [{ type: "title", record_id: titleId, yard_id: yardId }];
    const first = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", records }), 201);
    const late = await org.entry(null, accountId, { title_id: titleId });
    assert.deepEqual(reason(await call(actor, "POST", `/financial-yard-stamps/batches/${first.batchId}/apply`, {})), [409, "batch_outdated"]);
    const second = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", records }), 201);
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
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", records: [original, untouched].map((record_id) => ({ type: "entry", record_id, yard_id: yardId })) }), 201);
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
    const b = ok(await call(actor, "POST", "/financial-yard-stamps/batches", { mode: "manual", records }), 201);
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
}
