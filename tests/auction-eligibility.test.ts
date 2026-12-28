import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { verifyChain } from "../src/modules/impound/impound.hashchain.js";
import {
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import {
  createMemoryNotificationService,
  getMemoryNotificationRepositoryForTests,
  resetNotificationRuntimeForTests,
} from "../src/modules/impound/impound.notifications.service.js";
import type { NotificationKind } from "../src/modules/impound/impound.notifications.types.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import {
  AuctionEventService,
  AuctionService,
  createMemoryAuctionService,
  getMemoryAuctionRepositoryForTests,
  resetAuctionRuntimeForTests,
} from "../src/modules/auction/auction.service.js";
import {
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import {
  getMemoryPriceTableRepositoryForTests,
  resetPriceTableRuntimeForTests,
} from "../src/modules/price-tables/price-table.service.js";
import {
  getMemoryTariffRepositoryForTests,
  resetTariffRuntimeForTests,
} from "../src/modules/tariffs/tariff.service.js";
import {
  getMemoryYardRepositoryForTests,
  resetYardRuntimeForTests,
} from "../src/modules/yard/yard.service.js";
import type { AuctionActorContext, AuctionProfile } from "../src/modules/auction/auction.types.js";
import type { ProfileScope } from "../src/modules/jurisdiction/jurisdiction.types.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const TARIFF = 40;

type Ctx = { tenantId: string; processId: string; profileId: string; dailyServiceCatalogId: string; enteredAt: Date };

async function actor(tenantId: string): Promise<AuctionActorContext> {
  const userId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  return { tenantId, userId, roles: ["manager"], permissions: ["impound:read", "impound:transition"] };
}

async function reset(): Promise<string> {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  return randomUUID();
}

async function seedTariff(tenantId: string, serviceCatalogId: string): Promise<void> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID().slice(0, 6)}`,
    currency: "BRL",
    version: 1,
    status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId,
    priceTableId: priceTable.id,
    serviceCatalogId,
    name: "Diária",
    billingMode: "DAILY", unitPrice: TARIFF,
    currency: "BRL",
    origin: "test",
    status: "active",
  });
}

async function assignYard(tenantId: string, processId: string): Promise<void> {
  const yard = getMemoryYardRepositoryForTests();
  const created = await yard.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await yard.createArea({ tenantId, yardId: created.id, kind: "BLOCK", name: "Q1" });
  const spot = await yard.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  await getMemoryImpoundRepositoryForTests().assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: new Date() });
}

async function completeInspection(tenantId: string, processId: string, inspectedAt: Date): Promise<void> {
  const impound = getMemoryImpoundRepositoryForTests();
  const inspection = await impound.upsertInspection({
    tenantId,
    processId,
    inspectedAt,
    bodyworkState: "Sem avarias",
    paintState: "Original",
    tiresState: "Bom",
    internalObjects: "nenhum",
    missingEquipment: "nenhum",
    signatureStatus: "ABSENT",
  } as never);
  await impound.addInspectionPhoto({
    tenantId,
    processId,
    inspectionId: inspection.id,
    stage: "ENTRY",
    position: "FRONT",
    fileUrl: "https://arquivos.invalid/frente.jpg",
    occurredAt: new Date(),
  });
  await impound.completeInspection({ tenantId, processId, occurredAt: new Date() });
}

async function addRemoval(tenantId: string, processId: string): Promise<void> {
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId,
    processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: "150.00",
    totalAmount: "150.00",
    currency: "BRL",
    occurredAt: new Date(),
  });
}

// Cria um processo em ACTIVE_CUSTODY (openFromRemovalAtomic→RECEPTION [entered_at=t0] + transição direta) e injeta o
// perfil do gate de leilão (scope + prazos). enteredAt controla o PISO de prazo.
async function makeActiveProcess(
  tenantId: string,
  options: { t0: Date; scope?: ProfileScope; ownerNotifDays?: number; noticeEdictDay?: number; auctionEligibleDay?: number },
): Promise<Ctx> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: options.t0,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId: tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: options.t0, actorId: undefined },
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "RECEPTION",
    to: "ACTIVE_CUSTODY",
    setEnteredAt: false,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined },
  });
  const profile: AuctionProfile = {
    scope: options.scope ?? "PUBLIC_AGREEMENT",
    ownerNotifDays: options.ownerNotifDays ?? 10,
    noticeEdictDay: options.noticeEdictDay ?? 30,
    auctionEligibleDay: options.auctionEligibleDay ?? 60,
  };
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, profile);
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId,
  });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  await seedTariff(tenantId, dailyServiceCatalogId);
  await assignYard(tenantId, process.id);
  await completeInspection(tenantId, process.id, new Date(options.t0.getTime() + HOUR));
  await addRemoval(tenantId, process.id);
  return { tenantId, processId: process.id, profileId, dailyServiceCatalogId, enteredAt: options.t0 };
}

// Marca um marco DEVIDO (DUE) e, se issue=true, o carimba ISSUED — encadeando NOTIFICATION na cadeia (I2). Ambos os
// caminhos são o que a trilha real produz (o sweep marca DUE; o operador emite ISSUED).
async function addNotification(tenantId: string, processId: string, kind: NotificationKind, issue: boolean, returnedAt?: Date): Promise<void> {
  const repo = getMemoryNotificationRepositoryForTests();
  const result = await repo.markDue({ tenantId, processId, kind, dueAt: new Date(), occurredAt: new Date() });
  if (issue && result.notification) {
    const issuedAt = returnedAt ? new Date(returnedAt.getTime() - 5 * MS_PER_DAY) : new Date();
    await repo.issue({
      tenantId,
      processId,
      notificationId: result.notification.id,
      channel: "POSTAL",
      issuedAt,
      occurredAt: issuedAt,
      ...(kind === "OWNER_INITIAL" && returnedAt
        ? { firstDispatch: { arNumber: "AR1912", recipientLabel: "Destinatário sintético" } }
        : {}),
    });
    if (kind === "OWNER_INITIAL" && returnedAt) {
      const service = createMemoryNotificationService().dispatchService!;
      const [dispatch] = await service.list(await actor(tenantId), processId, result.notification.id);
      await service.recordReturn(await actor(tenantId), processId, result.notification.id, dispatch!.id, {
        returned_at: returnedAt.toISOString(),
        result: "REFUSED",
      });
    }
  }
}

// Trilha COMPLETA (OWNER_INITIAL + COMPLEMENTARY_EDICT ISSUED) — satisfaz I6 + o PISO OWNER_INITIAL.
async function completeTrail(tenantId: string, processId: string, returnedAt = new Date(Date.now() - 90 * MS_PER_DAY)): Promise<void> {
  await addNotification(tenantId, processId, "OWNER_INITIAL", true, returnedAt);
  await addNotification(tenantId, processId, "COMPLEMENTARY_EDICT", true);
}

async function expectReason(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => (error as { reason?: string }).reason === reason, `expected reason ${reason}`);
}

// ── (1) elegível só com scope-público + D>=max(prazo,60) + trilha + OWNER_INITIAL ISSUED + cadeia + sem-release ────
test("(1) happy path: as 6 pré-condições satisfeitas ⇒ AUCTION_ELIGIBLE, NÃO congela (diárias correm), cadeia valid", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY) });
  await completeTrail(tenantId, ctx.processId);
  const auction = createMemoryAuctionService();
  const who = await actor(tenantId);

  const view = await auction.markEligible(who, ctx.processId);
  assert.equal(view.status, "AUCTION_ELIGIBLE");
  assert.equal(view.strikeCount, 0);
  assert.equal(view.maxAttempts, 2);

  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, ctx.processId);
  assert.equal(process?.status, "AUCTION_ELIGIBLE");
  assert.equal(process?.frozenAt, undefined, "elegibilidade NÃO é T_stop — frozen_at permanece nulo (diárias correm)");
  assert.ok(process?.enteredAt, "entered_at (t0) preservado — o motor de diárias segue");

  const snapshot = await getMemoryImpoundRepositoryForTests().readChainSnapshot(tenantId, ctx.processId);
  const result = verifyChain({ tenantId, processId: ctx.processId, events: snapshot!.events, head: snapshot!.head, crossAnchors: snapshot!.crossAnchors });
  assert.equal(result.valid, true, `cadeia deve permanecer valid (brokenAt=${result.brokenAt?.reason})`);
  assert.equal(snapshot!.events.filter((e) => e.type === "STATUS_CHANGE" && (e.payload as { reason?: string }).reason === "auction_eligible").length, 1);
});

// ── (2) BLOQUEIA por cada pré-condição faltante — 8 casos, cada 409 distinto (2 casos por PISO) ────────────────────
test("(2a) sem trilha ⇒ auction_notification_trail_incomplete", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY) });
  // scope público + D+60 ok + cadeia ok + sem release; falta SÓ a trilha (nenhuma notificação).
  await expectReason(createMemoryAuctionService().markEligible(await actor(tenantId), ctx.processId), "auction_notification_trail_incomplete");
});

test("(2b) OWNER_INITIAL presente mas NÃO emitido (DUE) + trilha completa ⇒ auction_owner_initial_missing (PISO)", async () => {
  const tenantId = await reset();
  // ownerNotifDays=0 ⇒ OWNER_INITIAL NÃO é required (fail-closed do motor); só COMPLEMENTARY_EDICT. Emito o EDICT →
  // trilha "completa" pelo perfil; OWNER_INITIAL existe como DUE (não emitido) → o PISO independente o barra.
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY), ownerNotifDays: 0, noticeEdictDay: 30 });
  await addNotification(tenantId, ctx.processId, "COMPLEMENTARY_EDICT", true);
  await addNotification(tenantId, ctx.processId, "OWNER_INITIAL", false); // DUE, não ISSUED
  await expectReason(createMemoryAuctionService().markEligible(await actor(tenantId), ctx.processId), "auction_owner_initial_missing");
});

test("(2c) antes de D+60 (auctionEligibleDay=60) ⇒ auction_deadline_not_reached", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 30 * MS_PER_DAY), auctionEligibleDay: 60 });
  await completeTrail(tenantId, ctx.processId, new Date(Date.now() - 30 * MS_PER_DAY));
  await expectReason(createMemoryAuctionService().markEligible(await actor(tenantId), ctx.processId), "auction_deadline_not_reached");
});

test("(2d) auctionEligibleDay=0 zerado ⇒ PISO 60 barra (auction_deadline_not_reached) — fecha o furo do prazo", async () => {
  const tenantId = await reset();
  // t0 = -30d. Sem PISO, auctionEligibleDay=0 ⇒ prazo=0 ⇒ elegível. COM o PISO 60d ⇒ deadline=t0+60d>now ⇒ barrado.
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 30 * MS_PER_DAY), auctionEligibleDay: 0 });
  await completeTrail(tenantId, ctx.processId, new Date(Date.now() - 30 * MS_PER_DAY));
  await expectReason(createMemoryAuctionService().markEligible(await actor(tenantId), ctx.processId), "auction_deadline_not_reached");
});

test("(2e) ownerNotifDays=0 zerado + OWNER_INITIAL ausente ⇒ PISO OWNER_INITIAL barra (auction_owner_initial_missing) — fecha o furo do PR-09", async () => {
  const tenantId = await reset();
  // ownerNotifDays=0 remove OWNER_INITIAL de requiredNotificationKinds; emito só o EDICT ⇒ trilha "completa" pelo
  // perfil, MAS o PISO exige OWNER_INITIAL emitido INDEPENDENTE do perfil ⇒ leilão sem notificar o dono é BARRADO.
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY), ownerNotifDays: 0, noticeEdictDay: 30 });
  await addNotification(tenantId, ctx.processId, "COMPLEMENTARY_EDICT", true);
  await expectReason(createMemoryAuctionService().markEligible(await actor(tenantId), ctx.processId), "auction_owner_initial_missing");
});

test("(2f) cadeia quebrada ⇒ auction_chain_broken", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY) });
  await completeTrail(tenantId, ctx.processId);
  // Serviço com verifyChain port injetado = cadeia INVÁLIDA (a corrupção real de bytes é provada em impound-hashchain;
  // aqui provamos o MAPEAMENTO flag→reason do gate).
  const repo = getMemoryAuctionRepositoryForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const broken = new AuctionService(
    repo,
    impound,
    (t, p) => repo.getAuctionProfile(t, p),
    (t, p) => getMemoryNotificationRepositoryForTests().listNotifications({ tenantId: t, processId: p }),
    async () => ({ processId: ctx.processId, valid: false, eventCount: 0, headHash: null, brokenAt: { seq: 1, reason: "hash_mismatch" }, checkedAt: new Date().toISOString() }),
    (t, p) => getMemoryReleaseRepositoryForTests().hasActiveRelease(t, p),
    async () => ({ examined: true, accrued: 0, errors: 0 }),
    async () => ({ dailyServiceConfigured: true, debtsSettled: false, reconciliationConsistent: true, settledTotal: "0.00", overAccruedDailyIds: [], persistedDailyCount: 0, nDueNow: 0, nAccrueAtFreeze: 0, dailyShortfall: 0, exigibleCount: 0 }),
    async () => true,
    async () => true,
    async () => true,
    getMemoryUserAccessScopeStoreForTests(),
    (t, p) => createMemoryNotificationService().dispatchService!.getOwnerArSummary(t, p),
  );
  await expectReason(broken.markEligible(await actor(tenantId), ctx.processId), "auction_chain_broken");
});

test("(2g) liberação em curso (dossiê FOR_REPAIR montado, processo ainda ACTIVE_CUSTODY) ⇒ auction_release_in_progress", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY) });
  await completeTrail(tenantId, ctx.processId);
  // O for-repair-montar cria um dossiê IN_PROGRESS SEM transicionar o processo → hasActiveRelease=true com o processo
  // ainda ACTIVE_CUSTODY. O gate re-verifica e barra (invariante: não elegível com liberação em curso).
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, ctx.profileId, []);
  const release = createMemoryReleaseService();
  await release.startForRepair(await actor(tenantId), ctx.processId, { repair_deadline: new Date(Date.now() + 30 * MS_PER_DAY).toISOString() });
  await expectReason(createMemoryAuctionService().markEligible(await actor(tenantId), ctx.processId), "auction_release_in_progress");
});

test("(2h) scope PRIVATE ⇒ auction_scope_not_public (pátio privado não roda o leilão do art. 328)", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY), scope: "PRIVATE_CONTRACT" });
  await completeTrail(tenantId, ctx.processId);
  await expectReason(createMemoryAuctionService().markEligible(await actor(tenantId), ctx.processId), "auction_scope_not_public");
});

test("T-P04/pending: a rota pagina só os pendentes do pátio e preserva a consulta padrão e individual", async (t) => {
  const tenantId = await reset();
  const userId = randomUUID();
  const yardId = randomUUID();
  const scopes = getMemoryUserAccessScopeStoreForTests();
  await scopes.replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yardId }] });
  const repo = new InMemoryAuctionEventRepository(async () => true, async () => false);
  const { event } = await repo.create(tenantId, userId, randomUUID(), {
    branchId: null, name: "Leilão", auctionOn: new Date(Date.now() + 10 * MS_PER_DAY),
    edictOn: null, classification: "SCRAP", legacyClassificationLabel: null,
  });
  const enteredAt = new Date(Date.now() - 90 * MS_PER_DAY);
  const candidate = {
    yardId, authorityId: randomUUID(), branchId: null, enteredAt, ownerArAt: enteredAt,
    auctionEligibleDay: 60, plate: null, vehicleLabel: null, timezone: "America/Sao_Paulo",
    restrictionAlerts: [], notificationTrailComplete: true, chainOk: true, hasActiveRelease: false,
  };
  const ready = { ...candidate, processId: randomUUID() };
  const incomplete = { ...candidate, processId: randomUUID(), notificationTrailComplete: false };
  const broken = { ...candidate, processId: randomUUID(), chainOk: false };
  const outside = { ...broken, processId: randomUUID(), yardId: randomUUID() };
  const service = new AuctionEventService(
    repo, scopes,
    async () => [ready, incomplete, outside, broken],
    async () => ({ projectionBalance: "180.00", asOf: event.auctionOn.toISOString(), asOfSource: "requested" }),
    { listYardBranches: async () => [{ yardId, branchId: null }] },
  );
  const app = express();
  app.use(createAuctionRouter(undefined, undefined, async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => closeServer(server));
  const url = `${await getBaseUrl(server)}/auction-events/${event.id}/eligible`;
  async function list(query: string): ReturnType<AuctionEventService["listEligible"]> {
    const response = await fetch(`${url}?${query}`, {
      headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": "impound:read" },
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  const first = await list("situation=pending&limit=1");
  assert.equal(first.total, 2);
  assert.deepEqual([first.offset, first.limit, first.items.length], [0, 1, 1]);
  const second = await list("situation=pending&limit=1&offset=1");
  assert.deepEqual([second.total, second.offset, second.items.length], [2, 1, 1]);
  assert.deepEqual([first.items[0], second.items[0]].map(({ process_id, eligible, reasons }) =>
    [process_id, eligible, reasons]), [
    [incomplete.processId, false, ["notification_incomplete"]],
    [broken.processId, false, ["chain_broken"]],
  ]);
  for (const item of [...first.items, ...second.items]) {
    assert.equal(item.balance_restricted, true);
    assert.equal("balance" in item || "balance_as_of" in item, false);
  }
  const standard = await list("");
  assert.equal(standard.total, 1);
  assert.deepEqual(standard.items.map(({ process_id, eligible }) => [process_id, eligible]), [[ready.processId, true]]);
  assert.deepEqual((await list(`process_id=${broken.processId}`)).items, second.items);
  assert.deepEqual((await list(`situation=pending&process_id=${broken.processId}`)).items, second.items);
  assert.equal((await list(`situation=pending&process_id=${ready.processId}`)).total, 0);
  assert.equal((await list(`situation=pending&process_id=${outside.processId}`)).total, 0);
});

// ── cross-tenant / not found ──────────────────────────────────────────────────────────────────────────────────
test("cross-tenant: eligibility em processo de outro tenant ⇒ 404 process_not_found", async () => {
  const tenantId = await reset();
  const ctx = await makeActiveProcess(tenantId, { t0: new Date(Date.now() - 90 * MS_PER_DAY) });
  await completeTrail(tenantId, ctx.processId);
  await expectReason(createMemoryAuctionService().markEligible(await actor(randomUUID()), ctx.processId), "process_not_found");
});
