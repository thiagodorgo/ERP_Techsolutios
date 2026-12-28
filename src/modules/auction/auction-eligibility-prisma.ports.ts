import { withTenantRls } from "../../database/rls.js";
import { LEGAL_RESTRICTION_TYPE_LABELS } from "../impound/impound.dto.js";
import { isNotificationTrailComplete } from "../impound/impound.notifications.js";
import { ChargeError } from "../charging/charge.types.js";
import { auctionLotVehicleLabel } from "./auction.repository.js";
import { AuctionError, type AuctionDebtsSettledPort } from "./auction.types.js";
import { PrismaAuctionSettledWithdrawal } from "./auction-settled-withdrawal-prisma.js";
import { hasRegisteredOwnerNotice } from "./auction.eligibility.js";
import type {
  AuctionEligibilityCandidatesPort,
  AuctionEligibilityCandidateData,
  AuctionEventBalanceSnapshotPort,
} from "./auction.service.js";

// B-LEI-INCLUSAO-MASSA (L1) — portas Prisma do AuctionEventService.
// As portas compõem consultas já cabeadas. O saldo usa o ATOR REAL da requisição:
// a cobrança recusa "system" (`anyUuid.test(actor.userId)` em charge.process-access.ts) e, sem ator,
// a massa recusaria tudo ou gravaria 0,00 em silêncio.
export async function createPrismaAuctionEligibilityPorts(): Promise<{
  readonly candidates: AuctionEligibilityCandidatesPort;
  readonly balance: AuctionEventBalanceSnapshotPort;
  readonly debtsSettled: AuctionDebtsSettledPort;
}> {
  const [{ createPrismaAuctionPorts }, { createPrismaImpoundRepository }, { createPrismaYardRepository }, { createDefaultChargeService }, { createDefaultNotificationService }, { prisma }] =
    await Promise.all([
      import("./auction-prisma.repository.js"),
      import("../impound/impound-prisma.repository.js"),
      import("../yard/yard-prisma.repository.js"),
      import("../charging/charge.service.js"),
      import("../impound/impound.notifications.service.js"),
      import("../../database/prisma.js"),
    ]);
  const [ports, impound, yards, charge, notificationService] = await Promise.all([
    createPrismaAuctionPorts(),
    createPrismaImpoundRepository(),
    createPrismaYardRepository(),
    createDefaultChargeService(),
    createDefaultNotificationService(),
  ]);

  const dispatch = notificationService.dispatchService!;
  const candidates: AuctionEligibilityCandidatesPort = async (tenantId, scope) => {
    // Entram ACTIVE_CUSTODY, AUCTION_ELIGIBLE e AUCTION_PREP (regra 2 do plano): a situação já marcada
    // apto não sai do leilão só por ter avançado da custódia.
    const result = await impound.listProcesses({
      tenantId,
      statuses: ["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP"],
      limit: 100_000,
      offset: 0,
      allowedYardIds: scope && !scope.organizationWide ? [...scope.yardIds] : undefined,
      allowedProfileIds: scope && !scope.organizationWide ? [...scope.authorityIds] : undefined,
    });
    const processIds = result.items.map((item) => item.id);
    const restrictions = await impound.listActiveLegalRestrictions(tenantId, processIds);
    const restrictionMap = new Map<string, Array<{ type: string; label: string }>>();
    for (const r of restrictions) {
      const arr = restrictionMap.get(r.processId) ?? [];
      arr.push({ type: r.type, label: LEGAL_RESTRICTION_TYPE_LABELS[r.type] });
      restrictionMap.set(r.processId, arr);
    }

    const candidatesData: AuctionEligibilityCandidateData[] = [];
    for (const item of result.items) {
      const profile = await ports.profile(tenantId, item.id);
      const notifications = await ports.notifications(tenantId, item.id);
      const ownerAr = await dispatch.getOwnerArSummary(tenantId, item.id);
      const chain = await ports.verifyChain(tenantId, item.id);
      const hasActiveRelease = await ports.hasActiveRelease(tenantId, item.id);
      const yard = item.yardId ? await yards.findYardById(tenantId, item.yardId) : undefined;
      const notificationTrailComplete = profile !== undefined && isNotificationTrailComplete(
        { ownerNotifDays: profile.ownerNotifDays, noticeEdictDay: profile.noticeEdictDay },
        notifications,
      );
      candidatesData.push({
        processId: item.id,
        yardId: item.yardId ?? null,
        authorityId: item.profileId,
        enteredAt: item.enteredAt ?? null,
        ownerArAt: ownerAr.deliveryOrAttemptAt,
        registeredNotice: hasRegisteredOwnerNotice(notifications),
        branchId: item.branchId ?? null,
        auctionEligibleDay: profile?.auctionEligibleDay ?? 0,
        plate: item.vehiclePlate ?? null,
        vehicleLabel: auctionLotVehicleLabel(item.vehicleBrand, item.vehicleModel),
        timezone: yard?.timezone ?? "America/Sao_Paulo",
        restrictionAlerts: restrictionMap.get(item.id) ?? [],
        notificationTrailComplete,
        chainOk: chain?.valid === true,
        hasActiveRelease,
      });
    }
    return candidatesData;
  };

  // Saldo na data do leilão lido com o usuário da requisição. Só `as_of_in_past` vira motivo
  // (eventDateInPast no service); qualquer outra falha sobe (não lê o saldo, não inclui).
  const balance: AuctionEventBalanceSnapshotPort = async (tenantId, processId, asOfDate, actor) => {
    try {
      const stmt = await charge.getStatement(actor, processId, new Date(), asOfDate);
      if (!stmt.projection) return null;
      return {
        projectionBalance: stmt.projection.balance,
        asOf: stmt.asOf,
        asOfSource: stmt.asOfSource,
        blocked: stmt.projection.blocked,
      };
    } catch (error) {
      if (error instanceof ChargeError && error.reason === "as_of_in_past") {
        throw new AuctionError(422, "AUCTION_INVALID", "as_of_in_past", "Auction date is in the past in the yard timezone.");
      }
      throw error;
    }
  };

  const debtsSettled: AuctionDebtsSettledPort = (tenantId, processId) =>
    withTenantRls(prisma, tenantId, (tx) => new PrismaAuctionSettledWithdrawal(tx).areDebtsSettled(tenantId, processId));

  return { candidates, balance, debtsSettled };
}