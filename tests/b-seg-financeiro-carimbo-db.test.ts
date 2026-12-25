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
import { buildApplicationName, withApplicationName } from "./helpers/pg-barrier.js";

const connectionString = process.env.DATABASE_URL?.trim();
const APP = buildApplicationName("fin-carimbo");

// As rotas exigem só as duas permissões de escrita; o alcance de organização inteira vem do serviço.
const PERMISSIONS = ["financial_titles:update", "financial_entries:update"] as const;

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

  test("T-CB-04 o que mudou depois da simulação não é gravado", async () => {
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

    const applied = ok(await call(actor, "POST", `/financial-yard-stamps/batches/${batch.batchId}/apply`, {}));
    assert.equal(applied.applied.length, 1);
    assert.equal(applied.changed.length, 1);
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
}