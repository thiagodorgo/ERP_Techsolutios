import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// Pós-venda do leilão com sessão restrita a um pátio (JWT, app inteiro, trava por área ligada). Cada rota prova: o
// recurso do pátio A funciona; o do pátio B, o de outra organização e o que não existe recebem a MESMA resposta; e nada
// é gravado na recusa. Onde o recurso cobre vários pátios (evento, arquivo de retorno), a parte de B some sem aviso.
const PERMISSIONS = [
  "impound:read", "impound:notify", "impound:transition", "auction:record_result", "auction:send_lot",
  "charging:read", "charging:settle",
];

if (!process.env.DATABASE_URL) {
  test("pós-venda do leilão por pátio exige o banco descartável", { skip: "backend-postgres fornece DATABASE_URL" });
} else {
  const applicationName = buildApplicationName("ag-leilao-patio");
  process.env.DATABASE_URL = withApplicationName(process.env.DATABASE_URL, applicationName);
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "ag-leilao-patio-fixture-only";
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const { createApp } = await import("../src/app.js");
  const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");

  test("AG-LEILAO-PATIO-DB: as rotas do pós-venda recortam pelo pátio de quem pede", async (t) => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    (globalThis as { prisma?: typeof db }).prisma = db;
    const tenants: string[] = [], roleIds: string[] = [];
    let server: Server | undefined;
    t.after(async () => {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      try {
        for (const tenantId of tenants) {
          await db.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
            await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
            await sweepTenant(tx, tenantId, roleIds);
          }, { timeout: 120_000 });
        }
      } finally { await db.$disconnect(); }
    });

    const now = new Date(), day = 86_400_000;
    const sentAt = new Date(now.getTime() - 10 * day), returnedAt = new Date(now.getTime() - 8 * day);
    let serial = 0;

    const seedTenant = async (label: string) => {
      const mark = randomUUID();
      const tenant = await db.tenant.create({ data: { name: `Leilão por pátio ${label}`, slug: `ag-leilao-${mark}`, modules: ["dashboard", "patios", "finance"] } });
      tenants.push(tenant.id);
      const role = await db.role.create({ data: { tenant_id: tenant.id, key: "manager", name: "Gestão de teste", scope: "tenant" } });
      roleIds.push(role.id);
      for (const key of PERMISSIONS) {
        const permission = await ensurePermission(db, key);
        await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      const makeUser = async (yards: string[] | null) => {
        const email = `${randomUUID()}@example.invalid`;
        const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Atendente de teste", email, status: "active" } });
        await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
        const base = { tenant_id: tenant.id, user_id: user.id, created_by: user.id, updated_by: user.id };
        await db.userAccessScope.createMany({ data: yards === null
          ? [{ ...base, scope_type: "ORGANIZATION" }]
          : yards.map((yard_id) => ({ ...base, scope_type: "YARD", yard_id })) });
        const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email, roles: ["manager"] });
        return { id: user.id, token };
      };
      const seller = await db.user.create({ data: { tenant_id: tenant.id, name: "Autor da venda", email: `${randomUUID()}@example.invalid`, status: "active" } });
      const branch = await db.branch.create({ data: { tenant_id: tenant.id, name: "Filial 1", code: "F1" } });
      const otherBranch = await db.branch.create({ data: { tenant_id: tenant.id, name: "Filial 2", code: "F2" } });
      const account = await db.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta de teste", kind: "bank", currency: "BRL", is_active: true, opening_balance: 0 } });
      const makeYard = (branch_id: string, name: string) => db.yard.create({ data: { tenant_id: tenant.id, branch_id, name, address: name, financial_account_id: account.id, timezone: "America/Sao_Paulo" } });
      const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: [] } });
      const makeProcess = async (yardId: string | null, status: "AUCTION_CLOSED" | "AUCTIONED", eventId: string | null) => {
        serial += 1;
        const plate = `AGL${serial % 10}A${String(serial).padStart(2, "0")}`;
        const process = await db.impoundProcess.create({ data: {
          tenant_id: tenant.id, profile_id: profile.id, yard_id: yardId, branch_id: branch.id, status,
          origin_authority: "Autoridade municipal", vehicle_unidentified: false, vehicle_plate: plate,
          entered_at: now, frozen_at: now, custody_seq_head: 0,
          regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days,
          regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day,
          regime_auction_edict_business_days: profile.auction_edict_business_days,
          regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: [],
        } });
        await db.processCharge.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "REMOVAL", quantity: "1.00", unit_amount: "1000.00", total_amount: "1000.00", currency: "BRL" } });
        await db.auctionEdict.create({ data: { tenant_id: tenant.id, process_id: process.id, event_id: eventId, round_number: 1, conduct: "AUCTIONEER", status: "LOTTED" } });
        await db.auctionAttempt.create({ data: { tenant_id: tenant.id, process_id: process.id, round_number: 1, outcome: "SOLD", winner_ref: "Arrematante de teste", sold_amount: "5000.00", recorded_by: seller.id } });
        return { id: process.id, plate };
      };
      const makeEvent = (branch_id: string | null) => db.auctionEvent.create({ data: { tenant_id: tenant.id, branch_id, name: "Leilão de teste", auction_on: now, status: "PUBLISHED", created_by: seller.id, updated_by: seller.id, client_action_id: randomUUID() } });
      const makeLot = (event_id: string, process_id: string) => db.auctionLot.create({ data: { tenant_id: tenant.id, event_id, process_id, status: "PLANNED", created_by: seller.id, updated_by: seller.id } });
      const makeAr = async (processId: string, arNumber: string) => {
        const notice = await db.processNotification.create({ data: { tenant_id: tenant.id, process_id: processId, kind: "OWNER_INITIAL", status: "ISSUED", channel: "POSTAL", due_at: sentAt, issued_at: sentAt } });
        return db.processNotificationDispatch.create({ data: { tenant_id: tenant.id, process_id: processId, notification_id: notice.id, sequence: 1, channel: "POSTAL", ar_number: arNumber, sent_at: sentAt, created_by: seller.id } });
      };
      const auctioneer = await db.officialAuctioneer.create({ data: { tenant_id: tenant.id, name: "Leiloeiro de teste", created_by: seller.id, updated_by: seller.id } });
      const makeNotice = async (event: { id: string; branch_id: string | null }, lotIds: string[], title: string) => {
        const dispatch = await db.auctionLotDispatch.create({ data: { tenant_id: tenant.id, branch_id: event.branch_id, event_id: event.id, auctioneer_id: auctioneer.id, recipient_email: "fixture@example.invalid", status: "SUPERSEDED", created_by: seller.id, updated_by: seller.id } });
        for (const lot_id of lotIds) await db.auctionLotDispatchItem.create({ data: { tenant_id: tenant.id, dispatch_id: dispatch.id, lot_id } });
        return db.auctionLotDispatchOutbox.create({ data: { tenant_id: tenant.id, dispatch_id: dispatch.id, idempotency_key: `${dispatch.id}:withdrawal`, event_type: "auction.lot_dispatch.manual_withdrawal_notice_requested", status: "FAILED", payload: { title, message: "Retire o veículo do leilão." } } });
      };
      const makeParty = () => { serial += 1; return db.party.create({ data: { tenant_id: tenant.id, kind: "PERSON", display_name: "Arrematante", document_type: "CPF", document_key: serial === 1 ? "00000000191" : "00000000272", is_active: true } }); };
      return { id: tenant.id, branch, otherBranch, makeUser, makeYard, makeProcess, makeEvent, makeLot, makeAr, makeNotice, makeParty };
    };

    const home = await seedTenant("A"), foreign = await seedTenant("outra");
    const yardA = await home.makeYard(home.branch.id, "Pátio A"), yardB = await home.makeYard(home.branch.id, "Pátio B");
    const yardForeign = await foreign.makeYard(foreign.branch.id, "Pátio de fora");
    const one = await home.makeUser([yardA.id]), whole = await home.makeUser(null);
    const winner = await home.makeParty();
    const event = await home.makeEvent(home.branch.id), globalEvent = await home.makeEvent(null);
    const hiddenEvent = await home.makeEvent(home.otherBranch.id), foreignEvent = await foreign.makeEvent(null);

    server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
    if (!server.listening) await new Promise<void>((resolve) => server!.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    type Reply = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const call = async (who: { token: string }, path: string, body?: unknown): Promise<Reply> => {
      const reply = await fetch(`${base}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json", "x-screen-path": "/patios/leiloes" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: reply.status, body: await reply.json() as Reply["body"] };
    };
    const TABLES = [
      "impound_processes", "process_charges", "financial_entries", "financial_titles", "auction_accounting_receipts",
      "auction_sale_winner_versions", "process_party_roles", "custody_events", "auction_lot_dispatch_outboxes",
      "process_notification_dispatches", "auction_edicts",
    ];
    const snapshot = async () => {
      const state: Record<string, unknown> = {};
      for (const table of TABLES) {
        state[table] = await db.$queryRawUnsafe(`SELECT tenant_id::text, count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) AS digest FROM ${table} x WHERE tenant_id = ANY($1::uuid[]) GROUP BY tenant_id ORDER BY 1`, tenants);
      }
      return state;
    };
    /** Pátio B, outra organização e inexistente: mesma resposta 404 e nenhuma linha mexida. */
    const assertHidden = async (attempts: (() => Promise<Reply>)[], label: string) => {
      const before = await snapshot();
      const replies: Reply[] = [];
      for (const attempt of attempts) replies.push(await attempt());
      const missing = replies.at(-1)!;
      assert.equal(missing.status, 404, `${label}: inexistente ${JSON.stringify(missing.body)}`);
      for (const [index, reply] of replies.entries()) assert.deepEqual(reply, missing, `${label}: a recusa ${index} revela que o recurso existe`);
      assert.deepEqual(await snapshot(), before, `${label}: a recusa gravou`);
    };

    const soldA = await home.makeProcess(yardA.id, "AUCTION_CLOSED", event.id);
    const soldB = await home.makeProcess(yardB.id, "AUCTION_CLOSED", event.id);
    const soldNoYard = await home.makeProcess(null, "AUCTION_CLOSED", event.id);
    const soldForeign = await foreign.makeProcess(yardForeign.id, "AUCTION_CLOSED", foreignEvent.id);
    const hiddenProcesses = [soldB.id, soldNoYard.id, soldForeign.id, randomUUID()];

    await t.test("prestação de contas: leitura e registro", async () => {
      const path = (id: string) => `/impound-processes/${id}/auction/accounting`;
      const input = () => ({ client_action_id: randomUUID(), statement_reference: "PRESTACAO-A", received_cents: 33333 });
      await assertHidden(hiddenProcesses.map((id) => () => call(one, path(id))), "accounting GET");
      await assertHidden(hiddenProcesses.map((id) => () => call(one, path(id), input())), "accounting POST");
      const read = await call(one, path(soldA.id));
      assert.equal(read.status, 200, JSON.stringify(read.body));
      const saved = await call(one, path(soldA.id), input());
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
      assert.equal((await call(whole, path(soldB.id))).status, 200);
    });

    await t.test("arrematante da venda", async () => {
      const path = (id: string) => `/impound-processes/${id}/auction/winner`;
      const input = { winner_party_id: winner.id, reason: "Conferência do retorno" };
      await assertHidden(hiddenProcesses.map((id) => () => call(one, path(id), input)), "winner");
      const saved = await call(one, path(soldA.id), input);
      assert.equal(saved.status, 201, JSON.stringify(saved.body));
      assert.equal((await call(whole, path(soldB.id), input)).status, 201);
    });

    await t.test("retorno de AR em arquivo com veículos dos dois pátios", async () => {
      const arA = await home.makeAr(soldA.id, "AR-A"), arB = await home.makeAr(soldB.id, "AR-B");
      const arForeign = await foreign.makeAr(soldForeign.id, "AR-FORA");
      const row = (plate: string, ar_number: string) => ({ plate, ar_number, returned_at: returnedAt.toISOString(), result: "DELIVERED" });
      const rows = [row(soldA.plate, "AR-A"), row(soldB.plate, "AR-B"), row(soldForeign.plate, "AR-FORA"), row("ZZZ9Z99", "AR-NADA")];
      const imported = await call(one, "/auction-receipt-imports", { client_action_id: randomUUID(), rows });
      assert.equal(imported.status, 200, JSON.stringify(imported.body));
      const outcome = (reply: Reply) => reply.body.data.rows.map((item: { status: string; reason: string | null }) => [item.status, item.reason]);
      const hidden = ["WAITING", "receipt_not_matched"];
      assert.deepEqual(outcome(imported), [["APPLIED", null], hidden, hidden, hidden], "linha de B ou de fora aplicada ou revelada");
      assert.ok((await db.processNotificationDispatch.findUniqueOrThrow({ where: { id: arA.id } })).returned_at);
      for (const id of [arB.id, arForeign.id]) assert.equal((await db.processNotificationDispatch.findUniqueOrThrow({ where: { id } })).returned_at, null, "retorno de fora do pátio foi gravado");
      const stored = await call(one, `/auction-receipt-imports/${imported.body.data.id}`);
      assert.deepEqual(outcome(stored), outcome(imported));

      const byWhole = await call(whole, "/auction-receipt-imports", { client_action_id: randomUUID(), rows: [rows[1]] });
      assert.deepEqual(outcome(byWhole), [["APPLIED", null]]);
      const mine = await call(one, "/auction-receipt-imports");
      assert.equal(mine.status, 200, JSON.stringify(mine.body));
      const listed = JSON.stringify(mine.body);
      assert.ok(listed.includes(imported.body.data.id));
      assert.ok(!listed.includes(byWhole.body.data.id), "arquivo de outra pessoa na lista");
      await assertHidden([byWhole.body.data.id, randomUUID()].map((id) => () => call(one, `/auction-receipt-imports/${id}`)), "receipt GET");

      // O veículo vai para o pátio B: o arquivo guardado deixa de mostrar a linha dele a quem só alcança A.
      await db.impoundProcess.update({ where: { id: soldA.id }, data: { yard_id: yardB.id } });
      try { assert.deepEqual(outcome(await call(one, `/auction-receipt-imports/${imported.body.data.id}`))[0], hidden, "a leitura do arquivo não recorta pelo pátio atual"); }
      finally { await db.impoundProcess.update({ where: { id: soldA.id }, data: { yard_id: yardA.id } }); }
    });

    const payA = await home.makeProcess(yardA.id, "AUCTIONED", event.id), payB = await home.makeProcess(yardB.id, "AUCTIONED", event.id);
    const payGlobal = await home.makeProcess(yardA.id, "AUCTIONED", globalEvent.id), payRace = await home.makeProcess(yardA.id, "AUCTIONED", event.id);
    const payForeign = await foreign.makeProcess(yardForeign.id, "AUCTIONED", foreignEvent.id);
    const lotA = await home.makeLot(event.id, payA.id), lotB = await home.makeLot(event.id, payB.id);
    await home.makeLot(globalEvent.id, payGlobal.id);
    await home.makeLot(event.id, payRace.id);
    const lotForeign = await foreign.makeLot(foreignEvent.id, payForeign.id);
    const hiddenEvents = [hiddenEvent.id, foreignEvent.id, randomUUID()];
    const statusOf = async (id: string) => (await db.impoundProcess.findUniqueOrThrow({ where: { id } })).status;

    await t.test("confirmação de pagamentos em evento com lotes dos dois pátios", async () => {
      const path = (id: string) => `/auction-events/${id}/payments/confirm`;
      const input = (...process_ids: string[]) => ({ payment_confirmed: true, process_ids });
      await assertHidden(hiddenEvents.map((id) => () => call(one, path(id), input(payA.id))), "payments evento");
      const reply = await call(one, path(event.id), input(payA.id, payB.id, payForeign.id, randomUUID()));
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      const view = reply.body.rows.map((row: { status: string; reason?: string }) => [row.status, row.reason]);
      const hidden = ["WAITING", "LOT_NOT_IN_EVENT"];
      assert.deepEqual(view, [["APPLIED", undefined], hidden, hidden, hidden], "linha de B aplicada ou revelada");
      assert.equal(await statusOf(payA.id), "AUCTION_CLOSED");
      assert.equal(await statusOf(payB.id), "AUCTIONED");
      assert.equal(await statusOf(payForeign.id), "AUCTIONED");
      assert.equal(await db.custodyEvent.count({ where: { process_id: { in: [payB.id, payForeign.id] } } }), 0);
      // Já pago, o veículo de B continua oculto para quem só alcança A.
      assert.equal((await call(whole, path(event.id), input(payB.id))).body.rows?.[0].status, "APPLIED");
      const paid = await call(one, path(event.id), input(payB.id));
      assert.deepEqual(paid.body.rows.map((row: { status: string; reason?: string }) => [row.status, row.reason]), [hidden], "veículo de B já pago foi revelado");
      const all = await call(one, path(globalEvent.id), input(payGlobal.id));
      assert.equal(all.body.rows?.[0].status, "APPLIED", JSON.stringify(all.body));
    });

    await t.test("confirmação de pagamento relê o pátio sob a trava", async () => {
      let pending: Promise<Reply> | undefined;
      await db.$transaction(async (tx) => {
        await tx.impoundProcess.update({ where: { id: payRace.id }, data: { yard_id: yardB.id } });
        pending = call(one, `/auction-events/${event.id}/payments/confirm`, { payment_confirmed: true, process_ids: [payRace.id] });
        await waitForOwnBlockedStatement(db, { applicationName, fragment: "impound_processes", label: "confirmação espera a troca de pátio" });
      }, { timeout: 60_000 });
      const reply = await pending!;
      assert.deepEqual(reply.body.rows?.map((row: { status: string; reason?: string }) => [row.status, row.reason]), [["WAITING", "LOT_NOT_IN_EVENT"]], "veículo que mudou de pátio foi confirmado");
      assert.equal(await statusOf(payRace.id), "AUCTIONED");
    });

    await t.test("avisos ao leiloeiro: lista e reenvio", async () => {
      const own = await home.makeNotice(event, [lotA.id], "Aviso A"), other = await home.makeNotice(event, [lotB.id], "Aviso B");
      const mixed = await home.makeNotice(event, [lotA.id, lotB.id], "Aviso dos dois"), empty = await home.makeNotice(event, [], "Aviso sem veículo");
      const outside = await foreign.makeNotice(foreignEvent, [lotForeign.id], "Aviso de fora");
      const path = (id: string) => `/auction-events/${id}/lot-notices`;
      const input = () => ({ client_action_id: randomUUID(), reason: "Conferido com o destinatário", repeat_acknowledged: true });
      await assertHidden(hiddenEvents.map((id) => () => call(one, path(id))), "avisos evento");
      const mine = await call(one, path(event.id));
      assert.equal(mine.status, 200, JSON.stringify(mine.body));
      assert.deepEqual(mine.body.items.map((item: { id: string }) => item.id), [own.id], "aviso com veículo de B na lista");
      assert.equal(mine.body.total, 1);
      assert.equal((await call(whole, path(event.id))).body.total, 4);
      await assertHidden(hiddenEvents.map((id) => () => call(one, `${path(id)}/${own.id}/retry`, input())), "reenvio evento");
      await assertHidden([other.id, mixed.id, empty.id, outside.id, randomUUID()].map((id) => () => call(one, `${path(event.id)}/${id}/retry`, input())), "reenvio");
      const retried = await call(one, `${path(event.id)}/${own.id}/retry`, input());
      assert.equal(retried.status, 201, JSON.stringify(retried.body));
      assert.equal((await call(whole, `${path(event.id)}/${mixed.id}/retry`, input())).status, 201);
    });
  });
}
