import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { canReadBranchResource, resolveReadableBranchResourceScope, type ReadableBranchResourceScope, type YardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import { resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { canAccessLotVehicles } from "./auction-lot-dispatch.scope.js";
import { AuctionError, type AuctionActorContext } from "./auction.types.js";
import { parseRequiredUuid } from "./auction.validators.js";

export type LotNotice = { id: string; tenantId: string; eventId: string; dispatchId: string; branchId: string | null; yardIds: (string | null)[]; rootId: string; title: string; message: string; status: "PENDING" | "FAILED" | "COMPLETED"; createdAt: Date; firstRequestedAt: Date; processedAt: Date | null; eventType: string; payload: Record<string, unknown>; idempotencyKey: string };
export interface LotNoticeTx {
  event(tenantId: string, eventId: string): Promise<{ branchId: string | null } | undefined>;
  list(tenantId: string, eventId: string): Promise<LotNotice[]>;
  find(tenantId: string, eventId: string, id: string): Promise<LotNotice | undefined>;
  insert(row: LotNotice, actorId: string, reason: string): Promise<void>;
}
export interface LotNoticeUnit { run<T>(tenantId: string, work: (tx: LotNoticeTx) => Promise<T>): Promise<T> }
function fail(status: number, reason: string, message: string): never { throw new AuctionError(status, "AUCTION_LOT_NOTICE_REFUSED", reason, message); }
type Reach = { scope: EffectiveUserAccessScope; readable: ReadableBranchResourceScope };
// O aviso cobre um envio inteiro: com um veículo fora do alcance, ou sem veículo que prove o pátio, ele some para quem
// não vê a empresa inteira.
function canRead({ scope, readable }: Reach, row: LotNotice) {
  return canReadBranchResource(readable, row.branchId) && (scope.organizationWide || row.yardIds.length > 0) && canAccessLotVehicles(scope, row.yardIds);
}
function lastByRoot(rows: LotNotice[]) {
  const roots = new Map<string, LotNotice>();
  for (const row of rows.sort((a,b) => a.createdAt.getTime()-b.createdAt.getTime() || a.id.localeCompare(b.id))) roots.set(row.rootId, row);
  return [...roots.values()].sort((a,b) => b.firstRequestedAt.getTime()-a.firstRequestedAt.getTime());
}
export class AuctionLotNoticeService {
  constructor(private readonly unit: LotNoticeUnit, private readonly scopes: UserAccessScopeReader, private readonly yards: YardBranchReader, private readonly now = () => new Date()) {}
  private async scope(actor: AuctionActorContext, write = false): Promise<Reach> {
    if (!actor.userId || !actor.permissions?.includes("impound:read") || (write && !actor.permissions?.includes("auction:send_lot"))) fail(403, "permission_required", "Você não tem permissão para esta ação.");
    const scope = await resolveEffectiveActorAccessScope(this.scopes, actor);
    return { scope, readable: await resolveReadableBranchResourceScope(scope, this.yards, actor.tenantId) };
  }
  private async event(tx: LotNoticeTx, tenantId: string, eventId: string, reach: Reach) {
    const event = await tx.event(tenantId, eventId);
    if (!event || !canReadBranchResource(reach.readable, event.branchId)) fail(404, "event_not_found", "Leilão não encontrado.");
  }
  async list(actor: AuctionActorContext, eventId: string, rawPage: unknown = 1) {
    const id = parseRequiredUuid(eventId, "eventId").toLowerCase(), reach = await this.scope(actor);
    const page = Number(rawPage), limit = 25;
    if (!Number.isSafeInteger(page) || page < 1) fail(422, "page_invalid", "Confira a página solicitada.");
    return this.unit.run(actor.tenantId, async tx => {
      await this.event(tx, actor.tenantId, id, reach);
      const rows = lastByRoot((await tx.list(actor.tenantId, id)).filter(row => canRead(reach, row))), now = this.now();
      return { page, limit, total: rows.length, items: rows.slice((page-1)*limit,page*limit).map(row => ({ id: row.id, title: row.title, message: row.message, status: row.status, requestedAt: row.firstRequestedAt.toISOString(), attemptedAt: row.processedAt?.toISOString() ?? null, overdue: row.status !== "COMPLETED" && now.getTime()-row.firstRequestedAt.getTime() >= 86_400_000, canRetry: row.status === "FAILED" && actor.permissions?.includes("auction:send_lot") === true })) };
    });
  }
  async retryNotice(actor: AuctionActorContext, eventId: string, noticeId: string, body: Record<string, unknown>) {
    const id = parseRequiredUuid(eventId, "eventId").toLowerCase(), notice = parseRequiredUuid(noticeId, "noticeId").toLowerCase(), action = parseRequiredUuid(body.client_action_id, "client_action_id").toLowerCase(), reach = await this.scope(actor, true);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (body.repeat_acknowledged !== true || reason.length < 1 || reason.length > 500 || Object.keys(body).some(key => !["client_action_id","reason","repeat_acknowledged"].includes(key))) fail(422,"notice_retry_invalid","Confirme o reenvio e informe o motivo, com até 500 caracteres.");
    return this.unit.run(actor.tenantId, async tx => {
      await this.event(tx, actor.tenantId, id, reach);
      const original = await tx.find(actor.tenantId, id, notice);
      if (!original || !canRead(reach, original)) fail(404,"notice_not_found","Aviso não encontrado.");
      const key = `${original.rootId}:notice-retry:${action}`, rows = await tx.list(actor.tenantId,id);
      // Com o aviso preso, a lista relê o pátio atual dos veículos.
      const current = rows.find(row => row.id === original.id);
      if (!current || !canRead(reach, current)) fail(404,"notice_not_found","Aviso não encontrado.");
      const prior = rows.find(row => row.idempotencyKey === key);
      if (prior) {
        if (prior.payload.retry_reason !== reason || prior.payload.retry_by !== actor.userId) fail(409,"notice_retry_conflict","Este pedido já foi usado para outro reenvio.");
        return { id: prior.id, created: false };
      }
      const latest = lastByRoot(rows.filter(row => row.rootId === original.rootId))[0];
      if (!latest || latest.id !== original.id || original.status !== "FAILED") fail(409,"notice_retry_not_available","O aviso mudou. Atualize a lista antes de reenviar.");
      const row: LotNotice = { ...original, id: randomUUID(), createdAt: this.now(), processedAt: null, status: "PENDING", idempotencyKey: key, payload: { ...original.payload, root_notice_id: original.rootId, first_requested_at: original.firstRequestedAt.toISOString(), retry_reason: reason, retry_by: actor.userId, retry_of: original.id } };
      await tx.insert(row, actor.userId!, reason);
      return { id: row.id, created: true };
    });
  }
}
export class MemoryLotNoticeUnit implements LotNoticeUnit, LotNoticeTx {
  readonly rows: LotNotice[] = [];
  readonly events = new Map<string,{tenantId: string; branchId: string | null}>();
  private readonly tails = new Map<string,Promise<void>>();
  async run<T>(tenantId: string, work: (tx: LotNoticeTx) => Promise<T>) {
    const previous=this.tails.get(tenantId) ?? Promise.resolve(); let release!:()=>void;
    const current=new Promise<void>(resolve=>{release=resolve;}); this.tails.set(tenantId,current);
    await previous;
    const before=this.rows.filter(row=>row.tenantId===tenantId);
    try { return await work(this); }
    catch(error) { this.rows.splice(0,this.rows.length,...this.rows.filter(row=>row.tenantId!==tenantId),...before); throw error; }
    finally { release(); if(this.tails.get(tenantId)===current)this.tails.delete(tenantId); }
  }
  async event(tenantId: string, eventId: string) {
    const seeded=this.events.get(eventId); if(seeded?.tenantId===tenantId)return seeded;
    const { getMemoryAuctionRepositoryForTests } = await import("./auction.service.js");
    const event=await getMemoryAuctionRepositoryForTests().getEvent(tenantId,eventId);return event ? {branchId:event.branchId} : undefined;
  }
  async list(tenantId: string, eventId: string) { return this.rows.filter(r=>r.tenantId===tenantId && r.eventId===eventId); }
  async find(tenantId: string,eventId: string,id: string) { return (await this.list(tenantId,eventId)).find(r=>r.id===id); }
  async insert(row: LotNotice) { if(this.rows.some(r=>r.tenantId===row.tenantId && r.idempotencyKey===row.idempotencyKey)) fail(409,"notice_retry_conflict","Este reenvio já foi solicitado."); this.rows.push(row); }
}
const memory = new MemoryLotNoticeUnit();
export function getMemoryLotNoticeUnitForTests() { return memory; }
export async function createDefaultAuctionLotNoticeService() {
  if(env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const [{ getMemoryUserAccessScopeStoreForTests }, { memoryEventYardBranches }] = await Promise.all([import("../core-saas/services/user-access-scope.service.js"),import("./auction.service.js")]);
    return new AuctionLotNoticeService(memory,getMemoryUserAccessScopeStoreForTests(),memoryEventYardBranches);
  }
  const [{ prisma }, { RlsUserAccessScopeRepository }, { PrismaLotNoticeUnit }, { RlsYardBranchReader }] = await Promise.all([import("../../database/prisma.js"),import("../core-saas/repositories/user-access-scope.repository.js"),import("./auction-lot-notice.prisma.js"),import("../core-saas/access-scope/branch-resource-scope.js")]);
  return new AuctionLotNoticeService(new PrismaLotNoticeUnit(prisma),new RlsUserAccessScopeRepository(prisma),new RlsYardBranchReader(prisma));
}
