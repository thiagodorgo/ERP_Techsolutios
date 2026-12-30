import { randomUUID } from "node:crypto";

import { resetAuctionEventRuntimeForTests, resetAuctionRuntimeForTests, getMemoryAuctionRepositoryForTests } from "../../src/modules/auction/auction.service.js";
import type { AuctionActorContext } from "../../src/modules/auction/auction.types.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../../src/modules/charging/charge.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../../src/modules/core-saas/services/user-access-scope.service.js";
import { createMemoryNotificationService, getMemoryNotificationRepositoryForTests, resetNotificationRuntimeForTests } from "../../src/modules/impound/impound.notifications.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../../src/modules/price-tables/price-table.service.js";
import { resetReleaseRuntimeForTests } from "../../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../../src/modules/yard/yard.service.js";

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Organização com as fábricas de memória do produto (serviço, cobrança, avisos e régua reais; nada dublado). */
export async function novaOrganizacaoDeLeilao(): Promise<{ tenantId: string }> {
  for (const reset of [
    resetImpoundRuntimeForTests, resetNotificationRuntimeForTests, resetReleaseRuntimeForTests, resetAuctionRuntimeForTests,
    resetAuctionEventRuntimeForTests, resetChargeRuntimeForTests, resetPriceTableRuntimeForTests, resetTariffRuntimeForTests, resetYardRuntimeForTests,
  ]) reset();
  return { tenantId: randomUUID() };
}

export async function novaPessoa(tenantId: string, alcance: { yardId: string } | "organização"): Promise<string> {
  const userId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId,
    scopes: [alcance === "organização" ? { scopeType: "ORGANIZATION", resourceId: null } : { scopeType: "YARD", resourceId: alcance.yardId }],
  });
  return userId;
}

export async function novoPatio(tenantId: string, name: string): Promise<string> {
  return (await getMemoryYardRepositoryForTests().createYard({ tenantId, name, address: "Rua Sintética, 1", timezone: "America/Sao_Paulo" })).id;
}

/** Veículo pronto para leilão: 90 dias de pátio, vistoria, reboque lançado, avisos emitidos e AR devolvido. `falta` tira um item. */
export async function novoVeiculo(tenantId: string, yardId: string, falta?: "vistoria" | "reboque" | "aviso"): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const enteredAt = new Date(Date.now() - 90 * DAY);
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const { id: processId } = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria", completedAt: enteredAt, actorId: undefined,
  });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: enteredAt, actorId: undefined },
    });
  }
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60,
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId,
  });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${processId}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40,
    currency: "BRL", origin: "test", status: "active",
  });
  const yards = getMemoryYardRepositoryForTests();
  const area = await yards.createArea({ tenantId, yardId, kind: "BLOCK", name: `Quadra ${processId}` });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: randomUUID().slice(0, 6) });
  await impound.assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: new Date() });

  if (falta !== "vistoria") {
    const inspection = await impound.upsertInspection({
      tenantId, processId, inspectedAt: new Date(enteredAt.getTime() + HOUR), bodyworkState: "Sem avarias", paintState: "Original",
      tiresState: "Bom", internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT",
    } as never);
    await impound.addInspectionPhoto({
      tenantId, processId, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT", fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: new Date(),
    });
    await impound.completeInspection({ tenantId, processId, occurredAt: new Date() });
  }
  if (falta !== "reboque") {
    await getMemoryChargeRepositoryForTests().createManualCharge({
      tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date(),
    });
  }
  if (falta !== "aviso") await emitirAvisos(tenantId, processId);
  return processId;
}

async function emitirAvisos(tenantId: string, processId: string): Promise<void> {
  const notifications = getMemoryNotificationRepositoryForTests();
  const returnedAt = new Date(Date.now() - 80 * DAY);
  for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"] as const) {
    const { notification } = await notifications.markDue({ tenantId, processId, kind, dueAt: new Date(), occurredAt: new Date() });
    const issuedAt = new Date(returnedAt.getTime() - 5 * DAY);
    await notifications.issue({
      tenantId, processId, notificationId: notification!.id, channel: "POSTAL", issuedAt, occurredAt: issuedAt,
      ...(kind === "OWNER_INITIAL" ? { firstDispatch: { arNumber: "AR0001", recipientLabel: "Destinatário sintético" } } : {}),
    });
    if (kind !== "OWNER_INITIAL") continue;
    const actor = { tenantId, userId: await novaPessoa(tenantId, "organização"), roles: ["manager"], permissions: ["impound:read", "impound:transition"] } as AuctionActorContext;
    const dispatches = createMemoryNotificationService().dispatchService!;
    const [dispatch] = await dispatches.list(actor, processId, notification!.id);
    await dispatches.recordReturn(actor, processId, notification!.id, dispatch!.id, { returned_at: returnedAt.toISOString(), result: "REFUSED" });
  }
}
