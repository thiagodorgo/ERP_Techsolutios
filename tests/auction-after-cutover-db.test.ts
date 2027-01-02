import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo, Server } from "node:net";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// Executado somente pelo job PostgreSQL. São atos funcionais sobre a organização criada
// pelo próprio teste, com JWT; não há acesso a organizações ou recursos preexistentes.
if (!process.env.DATABASE_URL) {
  test("leilão depois da virada exige o banco descartável do GitHub", { skip: "backend-postgres fornece DATABASE_URL" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const { PrismaProcessPartyRoleRepository } = await import("../src/modules/parties/process-party-prisma.repository.js");
  const { PrismaNotificationDispatchRepository } = await import("../src/modules/impound/impound.notification-dispatch-prisma.repository.js");
  const { readRecyclingFactsTx, assertRecyclingTerm } = await import("../src/modules/auction/auction.recycling-term.js");
  const { createApp } = await import("../src/app.js");
  const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
  const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");

  test("L16b/L15/F4 -db: rota, histórico e retorno desfazem integralmente o ato que falha", async () => {
    const db = createPrismaClient(process.env.DATABASE_URL!);
    const mark = randomUUID();
    const tenant = await db.tenant.create({ data: { name: `Leilão teste ${mark}`, slug: `auction-after-${mark}`, modules: ["dashboard", "patios", "finance"] } });
    let server: Server | undefined;
    const roleIds: string[] = [];
    try {
      const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Atendente de teste", email: `auction-${mark}@example.invalid`, status: "active" } });
      const role = await db.role.create({ data: { tenant_id: tenant.id, key: "manager", name: "Gestão de teste", scope: "tenant" } });
      roleIds.push(role.id);
      for (const key of ["impound:read", "impound:notify", "impound:transition", "auction:record_result", "auction:pickup", "auction:send_lot"]) {
        const permission = await ensurePermission(db, key);
        await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
      await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
      const branchId = await insertFilialSql(db, tenant.id);
      const yard = await db.yard.create({ data: { tenant_id: tenant.id, branch_id: branchId, name: "Pátio de teste", address: "Endereço sintético", timezone: "America/Sao_Paulo" } });
      const profile = await db.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: "Perfil de teste", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H", daily_cap: "SIX_MONTHS", required_photo_sets: [] } });
      const enteredAt = new Date(Date.now() - 90 * 86_400_000), sentAt = new Date(enteredAt.getTime() + 86_400_000), returnedAt = new Date(sentAt.getTime() + 86_400_000);
      const process = await db.impoundProcess.create({ data: { tenant_id: tenant.id, profile_id: profile.id, regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day, regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days, regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements ?? [], yard_id: yard.id, origin_authority: "Autoridade municipal", vehicle_unidentified: false, vehicle_plate: "ABC1D23", status: "AUCTION_CLOSED", entered_at: enteredAt, frozen_at: new Date(), custody_seq_head: 0 } });
      const seller = await db.user.create({ data: { tenant_id: tenant.id, name: "Conferente da venda", email: `seller-${mark}@example.invalid`, status: "active" } });
      const sale = await db.auctionAttempt.create({ data: { tenant_id: tenant.id, process_id: process.id, round_number: 1, outcome: "SOLD", winner_ref: "Arrematante de teste", sold_amount: "5000.00", recorded_by: seller.id } });
      const firstParty = await db.party.create({ data: { tenant_id: tenant.id, kind: "PERSON", display_name: "Arrematante A", document_type: "CPF", document_key: "00000000191", is_active: true } });
      const secondParty = await db.party.create({ data: { tenant_id: tenant.id, kind: "PERSON", display_name: "Arrematante B", document_type: "CPF", document_key: "00000000272", is_active: true } });
      const notice = await db.processNotification.create({ data: { tenant_id: tenant.id, process_id: process.id, kind: "OWNER_INITIAL", status: "ISSUED", channel: "POSTAL", due_at: sentAt, issued_at: sentAt } });
      const dispatch = await db.processNotificationDispatch.create({ data: { tenant_id: tenant.id, process_id: process.id, notification_id: notice.id, sequence: 1, channel: "POSTAL", ar_number: "AR-TESTE-1", sent_at: sentAt, created_by: user.id } });
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email!, roles: ["manager"] });
      server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(db), db)).listen(0, "127.0.0.1");
      if (!server.listening) await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const post = async (path: string, body: unknown) => {
        const reply = await fetch(`${base}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/patios/leiloes" }, body: JSON.stringify(body) });
        return { status: reply.status, body: await reply.json() as { data?: { id: string; previousId?: string | null; interrupted?: boolean; rows?: { status: string; reason: string | null }[] }; error?: { reason?: string } } };
      };
      const missingWinner = await post(`/impound-processes/${process.id}/auction/pickup-authorization`, { winner_party_id: firstParty.id, collector_party_id: firstParty.id });
      assert.equal(missingWinner.status, 409, JSON.stringify(missingWinner.body));
      assert.equal(missingWinner.body.error?.reason, "sale_winner_party_missing");
      assert.equal(await db.auctionPickupAuthorization.count({where:{tenant_id:tenant.id,process_id:process.id}}),0);
      assert.equal(await db.processPartyRole.count({where:{tenant_id:tenant.id,process_id:process.id}}),0);
      const winnerPath = `/impound-processes/${process.id}/auction/winner`;
      const first = await post(winnerPath, { winner_party_id: firstParty.id, reason: "Conferencia do retorno" });
      assert.equal(first.status, 201, JSON.stringify(first.body));
      const roleBefore = await db.processPartyRole.findMany({ where: { tenant_id: tenant.id, process_id: process.id }, orderBy: { id: "asc" } });
      const originalCreate = PrismaProcessPartyRoleRepository.prototype.create;
      PrismaProcessPartyRoleRepository.prototype.create = async function (input) { if (input.processId === process.id) throw Object.assign(new Error("falha sintética na gravação do papel"), { code: "ECONNRESET" }); return originalCreate.call(this, input); };
      try { assert.equal((await post(winnerPath, { winner_party_id: secondParty.id, reason: "Correção do retorno" })).status, 500); }
      finally { PrismaProcessPartyRoleRepository.prototype.create = originalCreate; }
      assert.deepEqual(await db.processPartyRole.findMany({ where: { tenant_id: tenant.id, process_id: process.id }, orderBy: { id: "asc" } }), roleBefore);
      const corrected = await post(winnerPath, { winner_party_id: secondParty.id, reason: "Correção do retorno" });
      assert.equal(corrected.status, 201, JSON.stringify(corrected.body));
      assert.equal(corrected.body.data?.previousId, first.body.data?.id);
      const versions = await db.$queryRaw<Array<{ id: string; previous_id: string | null; reason: string | null; recorded_by: string }>>`SELECT id,previous_id,reason,recorded_by FROM auction_sale_winner_versions WHERE tenant_id=${tenant.id}::uuid AND process_id=${process.id}::uuid`;
      assert.equal(versions.length, 2);
      assert.equal(versions.find((row) => row.id === corrected.body.data?.id)?.reason, "Correção do retorno");
      assert.equal((await db.auctionAttempt.findFirstOrThrow({ where: { tenant_id: tenant.id, id: sale.id } })).sold_amount?.toString(), "5000");

      const input = { client_action_id: randomUUID(), rows: [{ plate: "ABC1D23", ar_number: "AR-TESTE-1", returned_at: returnedAt.toISOString(), result: "DELIVERED" }] };
      const eventsBefore = await db.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: process.id } });
      const originalReturn = PrismaNotificationDispatchRepository.prototype.recordReturn;
      PrismaNotificationDispatchRepository.prototype.recordReturn = async function (...args) { const result = await originalReturn.apply(this, args); if (args[1] === process.id) throw new Error("falha sintética depois de gravar retorno e cadeia"); return result; };
      try { const failed = await post("/auction-receipt-imports", input); assert.equal(failed.status, 200); assert.equal(failed.body.data?.interrupted, true); }
      finally { PrismaNotificationDispatchRepository.prototype.recordReturn = originalReturn; }
      assert.equal((await db.processNotificationDispatch.findFirstOrThrow({ where: { tenant_id: tenant.id, id: dispatch.id } })).returned_at, null);
      assert.equal(await db.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: process.id } }), eventsBefore);
      const applied = await post("/auction-receipt-imports", input);
      assert.equal(applied.status, 200, JSON.stringify(applied.body));
      assert.equal(applied.body.data?.rows?.[0].status, "APPLIED");
      assert.deepEqual((await post("/auction-receipt-imports", input)).body, applied.body);
      assert.equal(await db.custodyEvent.count({ where: { tenant_id: tenant.id, process_id: process.id } }), eventsBefore + 1);
      const facts = await withTenantRls(db, tenant.id, (tx) => readRecyclingFactsTx(tx, tenant.id, process.id));
      assert.equal(facts.ownerNotified, true);
      assert.equal(facts.ownerArAt?.toISOString(), returnedAt.toISOString());
      assert.equal(assertRecyclingTerm(facts, { legalBasis: "UNRECOVERABLE", authorityReference: "Ato de destinação de teste" }, new Date()), "UNRECOVERABLE");
      const { PrismaLotNoticeTx } = await import("../src/modules/auction/auction-lot-notice.prisma.js");
      const event = await db.auctionEvent.create({data:{tenant_id:tenant.id,branch_id:branchId,name:"Leilao de teste",auction_on:new Date(),status:"PUBLISHED",created_by:user.id,updated_by:user.id,client_action_id:randomUUID()}});
      const auctioneer = await db.officialAuctioneer.create({data:{tenant_id:tenant.id,name:"Destinatario de teste",created_by:user.id,updated_by:user.id}});
      const dispatchNotice = await db.auctionLotDispatch.create({data:{tenant_id:tenant.id,branch_id:branchId,event_id:event.id,auctioneer_id:auctioneer.id,recipient_email:"fixture@example.invalid",status:"CONFIRMED",created_by:user.id,updated_by:user.id}});
      const oldNotice = await db.auctionLotDispatchOutbox.create({data:{tenant_id:tenant.id,dispatch_id:dispatchNotice.id,idempotency_key:`${dispatchNotice.id}:withdrawal`,event_type:"auction.lot_dispatch.manual_withdrawal_notice_requested",status:"FAILED",created_at:new Date(Date.now()-25*3600000),payload:{title:"Veiculo retirado",message:"Retire o veiculo do leilao."}}});
      const retryInput={client_action_id:randomUUID(),reason:"Conferido com o destinatario",repeat_acknowledged:true};
      const retryPath=`/auction-events/${event.id}/lot-notices/${oldNotice.id}/retry`;
      const auditsBefore=await db.auditLog.count({where:{tenant_id:tenant.id}}), insertNotice=PrismaLotNoticeTx.prototype.insert;
      PrismaLotNoticeTx.prototype.insert=async function(row,actorId,reason){await insertNotice.call(this,row,actorId,reason);if(row.dispatchId===dispatchNotice.id)throw Object.assign(new Error("falha sintetica depois da tentativa e auditoria"),{code:"ECONNRESET"});};
      try{assert.equal((await post(retryPath,retryInput)).status,500);}finally{PrismaLotNoticeTx.prototype.insert=insertNotice;}
      assert.equal(await db.auctionLotDispatchOutbox.count({where:{tenant_id:tenant.id,dispatch_id:dispatchNotice.id}}),1);
      assert.equal(await db.auditLog.count({where:{tenant_id:tenant.id}}),auditsBefore);
      assert.equal((await post(retryPath,retryInput)).status,201);
      assert.equal((await post(retryPath,retryInput)).status,200);
      assert.equal(await db.auctionLotDispatchOutbox.count({where:{tenant_id:tenant.id,dispatch_id:dispatchNotice.id}}),2);
      assert.equal((await db.auctionLotDispatchOutbox.findFirstOrThrow({where:{tenant_id:tenant.id,id:oldNotice.id}})).status,"FAILED");
      const indexes = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public' AND indexname IN ('auction_winner_versions_root_key','auction_winner_versions_successor_key') ORDER BY indexname`;
      assert.deepEqual(indexes.map((row) => ({ ...row, indexdef: row.indexdef.replace(/\s+/g, " ").trim() })), [
        { indexname: "auction_winner_versions_root_key", indexdef: "CREATE UNIQUE INDEX auction_winner_versions_root_key ON public.auction_sale_winner_versions USING btree (tenant_id, sale_id) WHERE (previous_id IS NULL)" },
        { indexname: "auction_winner_versions_successor_key", indexdef: "CREATE UNIQUE INDEX auction_winner_versions_successor_key ON public.auction_sale_winner_versions USING btree (tenant_id, previous_id) WHERE (previous_id IS NOT NULL)" },
      ]);
    } finally {
      if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
      try { await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL); await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"); await sweepTenant(tx, tenant.id, roleIds); }, { timeout: 120_000 }); }
      finally { await db.$disconnect(); }
    }
  });
}
