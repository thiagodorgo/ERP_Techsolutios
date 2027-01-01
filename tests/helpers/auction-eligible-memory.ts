import { randomUUID } from "node:crypto";
import { getMemoryImpoundRepositoryForTests } from "../../src/modules/impound/impound.service.js";
import { createMemoryNotificationService, getMemoryNotificationRepositoryForTests } from "../../src/modules/impound/impound.notifications.service.js";
import { getMemoryAuctionRepositoryForTests } from "../../src/modules/auction/auction.service.js";
import { getMemoryChargeRepositoryForTests } from "../../src/modules/charging/charge.service.js";
import { getMemoryPriceTableRepositoryForTests } from "../../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests } from "../../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../../src/modules/yard/yard.service.js";

export async function seedAuctionOwnerAr(tenantId: string, processId: string, enteredAt: Date) {
  const notifications = getMemoryNotificationRepositoryForTests();
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  const dispatches = createMemoryNotificationService().dispatchService!;
  const result = await notifications.markDue({ tenantId, processId, kind: "OWNER_INITIAL", dueAt: enteredAt, occurredAt: enteredAt });
  if (!result.notification) throw new Error("Notificação de teste ausente");
  await notifications.issue({ tenantId, processId, notificationId: result.notification.id, channel: "POSTAL", issuedAt: enteredAt, occurredAt: enteredAt, actorId: actor.userId, firstDispatch: { arNumber: "AR-SINTETICO", recipientLabel: "Proprietário sintético" } });
  const [dispatch] = await dispatches.list(actor, processId, result.notification.id);
  if (!dispatch) throw new Error("Envio de teste ausente");
  await dispatches.recordReturn(actor, processId, result.notification.id, dispatch.id, { returned_at: new Date(enteredAt.getTime() + 5 * 86400000).toISOString(), result: "DELIVERED" });
}

export async function seedEligibleProcess(tenantId: string, branchId?: string, { postRemoval = true } = {}): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const enteredAt = new Date(Date.now() - 120 * 86_400_000);
  const process = branchId
    ? await impound.createProcess({ tenantId, branchId, profileId, originAuthority: "Autoridade", vehicleUnidentified: true, unidentifiedReason: "Sem placa", openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: "process_opened" }, occurredAt: enteredAt } })
    : await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Sem placa", completedAt: enteredAt, actorId: undefined });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined } });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: enteredAt, actorId: undefined } });
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${randomUUID()}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40, currency: "BRL", origin: "test", status: "active" });
  const yard = getMemoryYardRepositoryForTests();
  const created = await yard.createYard({ tenantId, name: `Pátio ${randomUUID()}`, address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yard.createArea({ tenantId, yardId: created.id, kind: "BLOCK", name: "Q1" });
  const spot = await yard.createSpot({ tenantId, areaId: area.id, code: "S1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: enteredAt });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  const inspection = await impound.upsertInspection({ tenantId, processId: process.id, inspectedAt: enteredAt, bodyworkState: "Sem avarias", paintState: "Original", tiresState: "Bom", internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT" } as never);
  await impound.addInspectionPhoto({ tenantId, processId: process.id, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT", fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: enteredAt });
  await impound.completeInspection({ tenantId, processId: process.id, occurredAt: enteredAt });
  if (postRemoval) {
    await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: enteredAt });
  }
  const notifications = getMemoryNotificationRepositoryForTests();
  const ownerNoticeActor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  const dispatches = createMemoryNotificationService().dispatchService;
  if (!dispatches) throw new Error("Serviço de envios indisponível");
  for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"] as const) {
    const result = await notifications.markDue({ tenantId, processId: process.id, kind, dueAt: enteredAt, occurredAt: enteredAt });
    if (!result.notification) throw new Error("Notificação não criada");
    const ownerNotice = kind === "OWNER_INITIAL";
    await notifications.issue({
      tenantId, processId: process.id, notificationId: result.notification.id,
      channel: "POSTAL", issuedAt: enteredAt, occurredAt: enteredAt,
      ...(ownerNotice ? {
        actorId: ownerNoticeActor.userId,
        firstDispatch: { arNumber: "AR-TESTE", recipientLabel: "Proprietário sintético" },
      } : {}),
    });
    if (ownerNotice) {
      const [dispatch] = await dispatches.list(ownerNoticeActor, process.id, result.notification.id);
      if (!dispatch) throw new Error("Envio ao proprietário não criado");
      // O retorno inicia o prazo de 60 dias, inclusive com a régua sem AR desligada.
      const returnedAt = new Date(enteredAt.getTime() + 5 * 86_400_000);
      await dispatches.recordReturn(ownerNoticeActor, process.id, result.notification.id, dispatch.id, {
        returned_at: returnedAt.toISOString(),
        result: "DELIVERED",
      });
    }
  }
  return process.id;
}
