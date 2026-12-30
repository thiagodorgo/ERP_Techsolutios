import type { Prisma } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { PrismaImpoundRepository } from "../impound/impound-prisma.repository.js";
import { mapEvent } from "../impound/impound.custody-chain-tx.js";
import { verifyChain } from "../impound/impound.hashchain.js";
import { isIntakeComplete } from "../impound/impound.intake.js";
import { PrismaNotificationRepository } from "../impound/impound.notifications-prisma.repository.js";
import type { ImpoundProcess } from "../impound/impound.types.js";
import { legacyRemovalState, readLegacyAuctionFacts } from "../release/release-legacy-billed-period.js";
import { ACTIVE_STATUSES as ACTIVE_RELEASE_STATUSES } from "../release/release-prisma.repository.js";
import { custodyDocumentationGap } from "./auction.custody-documentation.js";
import { LEGAL_RESTRICTION_TYPE_LABELS } from "../impound/impound.dto.js";
import { isNotificationTrailComplete } from "../impound/impound.notifications.js";
import { PrismaChargeRepository } from "../charging/charge-prisma.repository.js";
import type { ChargeStatement } from "../charging/charge.types.js";
import { ChargeError } from "../charging/charge.types.js";
import { auctionLotVehicleLabel, canAccessAuctionLotProcess } from "./auction.repository.js";
import { AuctionError, type AuctionDebtsSettledPort } from "./auction.types.js";
import { AUCTION_LISTABLE_STATUSES, hasRegisteredOwnerNotice, isOwnerInitialSatisfied } from "./auction.eligibility.js";
import type {
  AuctionEligibilityCandidatesPort,
  AuctionEligibilityPagesPort,
  AuctionEligibilityCandidateData,
  AuctionEventBalanceSnapshotPort,
  AuctionEventBalancePagePort,
} from "./auction.service.js";

const CANDIDATE_PAGE_SIZE = 256;

function groupRows<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = grouped.get(key);
    if (group) group.push(row);
    else grouped.set(key, [row]);
  }
  return grouped;
}

async function readCandidatePage(
  tx: Prisma.TransactionClient,
  impound: PrismaImpoundRepository,
  tenantId: string,
  processes: readonly ImpoundProcess[],
  eventId?: string,
): Promise<AuctionEligibilityCandidateData[]> {
  if (processes.length === 0) return [];
  const processIds = processes.map((item) => item.id);
  const selectProcesses = { tenant_id: tenantId, process_id: { in: processIds } };
  const [
    restrictions, notifications, events, anchors, releases, yards, inspections,
    confirmations, legacy, charges, lots,
  ] = await Promise.all([
    impound.listActiveLegalRestrictions(tenantId, processIds),
    new PrismaNotificationRepository(tx).listAuctionNotifications(tenantId, processIds),
    tx.custodyEvent.findMany({ where: selectProcesses, orderBy: { seq: "asc" } }),
    tx.$queryRaw<Array<{ process_id: string; seq: number; hash: string }>>`
      SELECT metadata->>'processId' AS process_id, (metadata->>'seq')::int AS seq, metadata->>'hash' AS hash
      FROM audit_logs
      WHERE tenant_id = ${tenantId}::uuid AND action = 'impound.custody_event.appended'
        AND entity = 'custody_event' AND metadata->>'processId' = ANY(${processIds}::text[])
      ORDER BY (metadata->>'seq')::int ASC
    `,
    tx.impoundRelease.findMany({
      where: { ...selectProcesses, status: { in: ACTIVE_RELEASE_STATUSES } }, select: { process_id: true },
    }),
    tx.yard.findMany({
      where: { tenant_id: tenantId, id: { in: [...new Set(processes.flatMap((item) => item.yardId ? [item.yardId] : []))] } },
      select: { id: true, timezone: true },
    }),
    impound.listInspectionReviewFacts(tenantId, processes),
    tx.legacyInspectionConfirmation.findMany({
      where: selectProcesses, select: { process_id: true, yard_id: true, transfer_seq: true },
    }),
    readLegacyAuctionFacts(tx, tenantId, processIds),
    tx.$queryRaw<Array<{ process_id: string; removal_posted: boolean; settled: boolean }>>`
      SELECT process_id, bool_or(kind = 'REMOVAL') AS removal_posted, bool_and(settled_at IS NOT NULL) AS settled
      FROM process_charges
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ANY(${processIds}::uuid[]) AND kind <> 'ADJUSTMENT'
      GROUP BY process_id
    `,
    eventId === undefined ? [] : tx.auctionLot.findMany({
      where: { ...selectProcesses, OR: [
        { status: "PLANNED", withdrawn_at: null },
        { event_id: eventId, withdrawn_at: { not: null } },
        { event_id: eventId, closed_at: { not: null } },
      ] },
      select: { process_id: true, event_id: true, withdrawn_at: true, closed_at: true },
    }),
  ]);
  const notificationsByProcess = groupRows(notifications, (row) => row.processId);
  const ownerIds = notifications.filter((row) => row.kind === "OWNER_INITIAL").map((row) => row.id);
  const returned = await tx.processNotificationDispatch.findMany({
    where: {
      ...selectProcesses, notification_id: { in: ownerIds }, voided_at: null,
      channel: { in: ["POSTAL", "SNE"] }, ar_number: { not: null }, returned_at: { not: null }, result: { not: null },
    },
    orderBy: [{ sent_at: "asc" }, { sequence: "asc" }],
    select: { process_id: true, notification_id: true, returned_at: true, ar_number: true },
  });
  const returnByOwner = new Map(returned.filter((row) => row.ar_number).map((row) =>
    [row.notification_id, row]));
  const eventsByProcess = groupRows(events, (row) => row.process_id);
  const anchorsByProcess = groupRows(anchors, (row) => row.process_id);
  const restrictionsByProcess = groupRows(restrictions, (row) => row.processId);
  const lotByProcess = groupRows(lots, (row) => row.process_id);
  const releasing = new Set(releases.map((row) => row.process_id));
  const timezoneByYard = new Map(yards.map((row) => [row.id, row.timezone]));
  const inspectionByProcess = new Map(inspections.map((row) => [row.processId, row]));
  const confirmationByProcess = new Map(confirmations.map((row) => [row.process_id, row]));
  const chargeByProcess = new Map(charges.map((row) => [row.process_id, row]));

  return processes.map((item) => {
    const profile = item.regime;
    const notifications = notificationsByProcess.get(item.id) ?? [];
    const owner = notifications.find((row) => row.kind === "OWNER_INITIAL");
    const ownerAr = owner && returnByOwner.get(owner.id);
    const rawEvents = eventsByProcess.get(item.id) ?? [];
    const chain = verifyChain({
      tenantId, processId: item.id, events: rawEvents.map(mapEvent),
      head: { seq: item.custodySeqHead, hash: item.custodyHashHead ?? null },
      crossAnchors: anchorsByProcess.get(item.id) ?? [],
    });
    const intake = inspectionByProcess.get(item.id);
    const photoSets = intake?.photos.filter((photo) => photo.stage === "ENTRY").map((photo) => photo.position) ?? [];
    const transferSeq = rawEvents.reduce((latest, row) => {
      const phase = (row.payload as { phase?: string } | null)?.phase;
      return row.type === "YARD_TRANSFER" && (phase == null || phase === "received") ? row.seq : latest;
    }, 0);
    const confirmation = confirmationByProcess.get(item.id);
    const inspectionComplete = isIntakeComplete(intake?.inspection, photoSets, intake?.profileRequiredSets ?? [])
      || (confirmation?.yard_id === item.yardId && confirmation?.transfer_seq === transferSeq);
    const oldPeriod = legacy.get(item.id)?.billed;
    const charge = chargeByProcess.get(item.id);
    const custodyGap = oldPeriod?.applies && oldPeriod.status !== "confirmed"
      ? "legacy_billed_period_unconfirmed"
      : custodyDocumentationGap({
        inspectionComplete, yardAssigned: item.yardId !== undefined,
        removalPosted: charge?.removal_posted === true || (oldPeriod !== undefined && legacyRemovalState(oldPeriod) === "settled_in_legacy"),
      });
    const lotsForProcess = lotByProcess.get(item.id) ?? [];
    const activeLot = lotsForProcess.find((lot) => lot.withdrawn_at === null && lot.closed_at === null);
    return {
      processId: item.id,
      status: item.status,
      scopeNotPublic: profile?.scope !== "PUBLIC_AGREEMENT",
      ownerInitialSatisfied: isOwnerInitialSatisfied(notifications),
      custodyGap,
      yardId: item.yardId ?? null,
      authorityId: item.profileId,
      enteredAt: item.enteredAt ?? null,
      ownerArAt: ownerAr && ownerAr.process_id === item.id ? ownerAr.returned_at ?? undefined : undefined,
      registeredNotice: hasRegisteredOwnerNotice(notifications),
      branchId: item.branchId ?? null,
      auctionEligibleDay: profile?.auctionEligibleDay ?? 0,
      plate: item.vehiclePlate ?? null,
      vehicleLabel: auctionLotVehicleLabel(item.vehicleBrand, item.vehicleModel),
      timezone: (item.yardId && timezoneByYard.get(item.yardId)) || "America/Sao_Paulo",
      restrictionAlerts: (restrictionsByProcess.get(item.id) ?? []).map((row) =>
        ({ type: row.type, label: LEGAL_RESTRICTION_TYPE_LABELS[row.type] })),
      notificationTrailComplete: profile !== undefined && isNotificationTrailComplete(profile, notifications),
      chainOk: chain.valid,
      hasActiveRelease: releasing.has(item.id),
      debtsSettled: charge?.settled ?? false,
      eventLots: eventId === undefined ? undefined : {
        activeEventId: activeLot?.event_id, withdrawn: lotsForProcess.some((lot) => lot.withdrawn_at !== null || lot.closed_at !== null),
      },
    };
  });
}

// B-LEI-INCLUSAO-MASSA (L1) — portas Prisma do AuctionEventService.
// As portas compõem consultas já cabeadas. O saldo usa o ATOR REAL da requisição:
// a cobrança recusa "system" (`anyUuid.test(actor.userId)` em charge.process-access.ts) e, sem ator,
// a massa recusaria tudo ou gravaria 0,00 em silêncio.
export async function createPrismaAuctionEligibilityPorts(): Promise<{
  readonly candidates: AuctionEligibilityCandidatesPort;
  readonly candidatePages: AuctionEligibilityPagesPort;
  readonly balance: AuctionEventBalanceSnapshotPort;
  readonly balancePage: AuctionEventBalancePagePort;
  readonly debtsSettled: AuctionDebtsSettledPort;
}> {
  const [{ prisma }, { createPrismaAuctionPorts }, { createDefaultChargeService }] = await Promise.all([
    import("../../database/prisma.js"),
    import("./auction-prisma.repository.js"),
    import("../charging/charge.service.js"),
  ]);
  const [ports, charge] = await Promise.all([createPrismaAuctionPorts(), createDefaultChargeService()]);
  const candidatePages: AuctionEligibilityPagesPort = async function* (tenantId, scope, selection) {
    for (let offset = 0; ; offset += CANDIDATE_PAGE_SIZE) {
      const page = await withTenantRls(prisma, tenantId, async (tx) => {
        const impound = new PrismaImpoundRepository(tx);
        const result = await impound.listProcesses({
          tenantId,
          statuses: AUCTION_LISTABLE_STATUSES,
          processIds: selection?.processIds,
          sortBy: "entered_at",
          sortDir: "asc",
          limit: CANDIDATE_PAGE_SIZE,
          offset,
          allowedYardIds: scope && !scope.organizationWide ? [...scope.yardIds] : undefined,
          allowedProfileIds: scope && !scope.organizationWide ? [...scope.authorityIds] : undefined,
        });
        const visible = result.items.filter((item) =>
          (!scope || canAccessAuctionLotProcess(scope, { yardId: item.yardId, authorityId: item.profileId }))
          && (selection?.plate === undefined || item.vehiclePlate?.toUpperCase() === selection.plate.toUpperCase()));
        return {
          candidates: await readCandidatePage(tx, impound, tenantId, visible, selection?.eventId),
          more: offset + result.items.length < result.total && result.items.length > 0,
        };
      }, { isolationLevel: "RepeatableRead" });
      yield page.candidates;
      if (!page.more) return;
    }
  };
  const candidates: AuctionEligibilityCandidatesPort = async (tenantId, scope, selection) => {
    const data: AuctionEligibilityCandidateData[] = [];
    for await (const page of candidatePages(tenantId, scope, selection)) data.push(...page);
    return data;
  };

  // Saldo na data do leilão lido com o usuário da requisição. Só `as_of_in_past` vira motivo
  // (eventDateInPast no service); qualquer outra falha sobe (não lê o saldo, não inclui).
  const balance: AuctionEventBalanceSnapshotPort = async (tenantId, processId, asOfDate, actor) => {
    try {
      const stmt = await charge.getStatement(actor, processId, new Date(), asOfDate);
      return balanceSnapshot(stmt);
    } catch (error) {
      if (error instanceof ChargeError && error.reason === "as_of_in_past") {
        throw new AuctionError(422, "AUCTION_INVALID", "as_of_in_past", "Auction date is in the past in the yard timezone.");
      }
      throw error;
    }
  };

  const balancePage: AuctionEventBalancePagePort = async (actor, ids, asOf, now) => {
    const balances = new Map<string, Awaited<ReturnType<AuctionEventBalanceSnapshotPort>> | "as_of_in_past">();
    for (let offset = 0; offset < ids.length; offset += CANDIDATE_PAGE_SIZE) {
      const page = await withTenantRls(prisma, actor.tenantId, (tx) => new PrismaChargeRepository(tx)
        .projectAuctionStatements(actor, ids.slice(offset, offset + CANDIDATE_PAGE_SIZE), async (ctx, lines, resolve) => {
          try {
            return balanceSnapshot(await charge.projectAuctionStatement(ctx, lines, now, asOf, resolve));
          } catch (error) {
            if (error instanceof ChargeError && error.reason === "as_of_in_past") return "as_of_in_past" as const;
            throw error;
          }
        }));
      for (const [id, projection] of page) balances.set(id, projection);
    }
    return balances;
  };
  return { candidates, candidatePages, balance, balancePage, debtsSettled: ports.debtsSettled };
}function balanceSnapshot(stmt: Pick<ChargeStatement, "projection" | "asOf" | "asOfSource">): Awaited<ReturnType<AuctionEventBalanceSnapshotPort>> {
  if (!stmt.projection) return null;
  return {
    projectionBalance: stmt.projection.balance,
    asOf: stmt.asOf,
    asOfSource: stmt.asOfSource,
    blocked: stmt.projection.blocked,
    blockedBy: stmt.projection.blockedBy,
  };
}
