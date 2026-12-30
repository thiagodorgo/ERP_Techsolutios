import { seedMemoryConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess, type ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { createMemoryAuctionService, getMemoryAuctionRepositoryForTests, resetAuctionRuntimeForTests } from "../src/modules/auction/auction.service.js";
import { AuctionError, type AuctionActorContext } from "../src/modules/auction/auction.types.js";
import { getMemoryPartyRepositoryForTests, resetPartyRuntimeForTests } from "../src/modules/parties/party.service.js";
import { resetProcessPartyRuntimeForTests, getMemoryProcessPartyRoleRepositoryForTests } from "../src/modules/parties/process-party.service.js";
import {
  createMemoryImpoundDocumentService,
  getMemoryImpoundDocumentRepositoryForTests,
  resetImpoundDocumentRuntimeForTests,
} from "../src/modules/impound/impound.document.service.js";
import { AUCTION_RELEASE_TERM_TITLE, ImpoundDocumentError } from "../src/modules/impound/impound.document.types.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

// B-LEG-M06-05a — retirada física pelo arrematante, porta de memória pelo serviço real (a corrida, a atomicidade e o
// RLS reais ficam nos arquivos -db). Fixture: processo semeado no estado pedido, venda efetiva semeada, pessoas reais
// no store de memória e ator com alcance ORGANIZATION (o alcance negativo é o T-A23, no arquivo de rotas).

const WRITE_PERMISSIONS = ["impound:read", "impound:transition", "auction:pickup"] as AuctionActorContext["permissions"];

type Fixture = {
  tenantId: string;
  processId: string;
  spotId: string;
  actor: AuctionActorContext;
  service: ReturnType<typeof createMemoryAuctionService>;
  winnerId: string;
  thirdId: string;
  noDocumentId: string;
};

async function party(tenantId: string, label: string, withDocument = true): Promise<string> {
  const created = await getMemoryPartyRepositoryForTests().create({
    tenantId,
    kind: "PERSON",
    displayName: `Pessoa Teste ${label}`,
    documentType: withDocument ? "CPF" : "NONE",
    documentKey: withDocument ? `0000000${String(label.charCodeAt(0)).padStart(4, "0")}` : undefined,
    identityConfidence: "CONFIRMED",
    isActive: true,
    documents: [],
    contacts: [],
    kinds: [],
  });
  return created.id;
}

async function setup(options: { status?: ImpoundStatus; frozen?: boolean; sold?: boolean; clock?: Date } = {}): Promise<Fixture> {
  resetImpoundRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetPartyRuntimeForTests();
  resetProcessPartyRuntimeForTests();
  resetYardRuntimeForTests();
  getMemoryUserAccessScopeStoreForTests().reset();
  const tenantId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const yard = getMemoryYardRepositoryForTests();
  const createdYard = await yard.createYard({ tenantId, name: "Pátio Leilão", address: "Rua Y, 2", timezone: "America/Sao_Paulo" });
  const area = await yard.createArea({ tenantId, yardId: createdYard.id, kind: "BLOCK", name: "Q1" });
  const spot = await yard.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  const now = new Date();
  const base: ImpoundProcess = {
    id: randomUUID(), tenantId, vehicleUnidentified: false, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal", enteredAt: new Date(now.getTime() - 90 * 86_400_000), custodySeqHead: 0, createdAt: now, updatedAt: now,
  };
  impound.seedProcessForTests(base);
  await impound.assignSpotAtomic({ tenantId, processId: base.id, spotId: spot.id, occurredAt: now });
  const placed = impound.processes.get(base.id)!;
  impound.seedProcessForTests({ ...placed, status: options.status ?? "AUCTION_CLOSED", frozenAt: options.frozen === false ? undefined : new Date(now.getTime() - 86_400_000) });
  if (options.sold !== false) {
    getMemoryAuctionRepositoryForTests().seedAttemptForTests({ id: randomUUID(), tenantId, processId: base.id, roundNumber: 1, outcome: "SOLD", winnerRef: "Arrematante 01", soldAmount: "9500.00", recordedBy: randomUUID(), createdAt: now, updatedAt: now });
  }
  const actor: AuctionActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: WRITE_PERMISSIONS };
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const service = createMemoryAuctionService();
  if (options.clock) {
    const fixed = options.clock;
    service.setPickupClockForTests(() => fixed);
  }
  const winnerId = await party(tenantId, "A");
  await seedMemoryConfirmedWinner(tenantId, base.id, winnerId);
  return { tenantId, processId: base.id, spotId: spot.id, actor, service, winnerId, thirdId: await party(tenantId, "B"), noDocumentId: await party(tenantId, "C", false) };
}

function selfBody(ctx: Fixture, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { winner_party_id: ctx.winnerId, collector_party_id: ctx.winnerId, transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora Teste" }, ...overrides };
}

function isAuction(status: number, reason: string) {
  return (error: unknown): boolean => error instanceof AuctionError && error.statusCode === status && error.reason === reason;
}

test("T-A02 — autorização idêntica é idempotente e divergente conflita", async () => {
  const ctx = await setup();
  const first = await ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx));
  assert.equal(first.created, true, "primeira gravação = 201");
  const replay = await ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx));
  assert.equal(replay.created, false, "reentrega idêntica = 200");
  assert.equal(replay.authorization.id, first.authorization.id, "mesmo ato");
  await assert.rejects(() => ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx, { observation: "outra" })), isAuction(409, "pickup_authorization_conflict"));
  const state = await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId);
  assert.equal(state.versionCount, 1, "um único ato gravado");
});

test("T-A03 — matriz falha fechado fora de AUCTION_CLOSED, venda efetiva e confirmação persistida", async () => {
  const rows: { name: string; options: Parameters<typeof setup>[0]; status: number; reason: string }[] = [
    { name: "venda ainda não consumada (AUCTIONED)", options: { status: "AUCTIONED" }, status: 409, reason: "pickup_requires_auction_closed" },
    { name: "processo já transferido", options: { status: "TRANSFERRED_OUT" }, status: 409, reason: "pickup_requires_auction_closed" },
    { name: "sem venda efetiva", options: { sold: false }, status: 409, reason: "pickup_sale_missing" },
    { name: "sem confirmação persistida (sem congelamento)", options: { frozen: false }, status: 409, reason: "pickup_payment_unconfirmed" },
  ];
  for (const row of rows) {
    const ctx = await setup(row.options);
    await assert.rejects(() => ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx)), isAuction(row.status, row.reason), row.name);
    const state = await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId);
    assert.equal(state.versionCount, 0, `${row.name}: nenhuma autorização`);
  }
  const missing = await setup();
  await assert.rejects(() => missing.service.authorizePickup(missing.actor, randomUUID(), selfBody(missing)), isAuction(404, "process_not_found"));
  const control = await setup();
  const ok = await control.service.authorizePickup(control.actor, control.processId, selfBody(control));
  assert.equal(ok.created, true, "controle: venda consumada autoriza");
});

test("T-A04 — restrição comum alerta e JUDICIAL_HOLD bloqueia sem exceção", async () => {
  const ctx = await setup();
  await getMemoryImpoundRepositoryForTests().createLegalRestriction({ tenantId: ctx.tenantId, processId: ctx.processId, type: "RENAJUD", reason: "Bloqueio de transferência", origin: "MANUAL", validFrom: new Date(Date.now() - 3_600_000), caseNumber: "0001234-55.2026.8.26.0001" });
  const result = await ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx));
  assert.equal(result.created, true, "RENAJUD comum não barra a autorização");
  assert.deepEqual(result.authorization.restrictionAlerts.map((alert) => alert.type), ["RENAJUD"], "o alerta é fotografado");
  assert.equal(JSON.stringify(result.authorization.restrictionAlerts).includes("0001234"), false, "nunca o número do processo judicial");

  const held = await setup({ status: "JUDICIAL_HOLD" });
  await assert.rejects(() => held.service.authorizePickup(held.actor, held.processId, selfBody(held)), isAuction(409, "pickup_requires_auction_closed"));
  assert.equal((await getMemoryAuctionRepositoryForTests().getPickupState(held.tenantId, held.processId)).versionCount, 0, "zero autorização sob ordem");
});

test("T-A07 — documento do retirante e autorização do terceiro são obrigatórios", async () => {
  const ctx = await setup();
  const third = { winner_party_id: ctx.winnerId, collector_party_id: ctx.thirdId, collector_relationship: "Procurador", authorization_document_reference: "PROC-2026/01" };
  await assert.rejects(() => ctx.service.authorizePickup(ctx.actor, ctx.processId, { ...third, collector_relationship: "  " }), isAuction(422, "collector_relationship_required"));
  await assert.rejects(() => ctx.service.authorizePickup(ctx.actor, ctx.processId, { ...third, authorization_document_reference: undefined }), isAuction(422, "authorization_document_required"));
  await assert.rejects(() => ctx.service.authorizePickup(ctx.actor, ctx.processId, { ...third, collector_party_id: ctx.noDocumentId }), isAuction(422, "collector_document_required"));
  await assert.rejects(() => ctx.service.authorizePickup(ctx.actor, ctx.processId, { ...third, winner_party_id: undefined }), isAuction(422, "winner_party_required"));
  assert.equal((await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId)).versionCount, 0, "nenhuma negativa grava");
  const ok = await ctx.service.authorizePickup(ctx.actor, ctx.processId, third);
  assert.equal(ok.created, true, "terceiro com relação, documento da autorização e documento próprio = 201");
  const recipients = await getMemoryProcessPartyRoleRepositoryForTests().findActiveByRole(ctx.tenantId, ctx.processId, "RECIPIENT");
  assert.deepEqual(recipients.map((role) => role.partyId), [ctx.thirdId], "terceiro vira RECIPIENT do processo");
});

test("T-A08 — servidor define instantes e ignora campos temporais extras", async () => {
  const t1 = new Date("2026-12-01T10:00:00.000Z");
  const t2 = new Date("2026-12-02T15:30:00.000Z");
  const ctx = await setup({ clock: t1 });
  const forged = "2020-01-01T00:00:00.000Z";
  const authorization = await ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx, { authorized_at: forged, occurred_at: forged }));
  assert.equal(authorization.authorization.authorizedAt.toISOString(), t1.toISOString(), "autorização = relógio do servidor t1");
  ctx.service.setPickupClockForTests(() => t2);
  const pickup = await ctx.service.recordPickup(ctx.actor, ctx.processId);
  assert.equal(pickup.pickup.pickedUpAt.toISOString(), t2.toISOString(), "retirada = t2");
  const events = await getMemoryImpoundRepositoryForTests().listEvents(ctx.tenantId, ctx.processId);
  const change = events.find((event) => event.type === "STATUS_CHANGE" && (event.payload as Record<string, unknown>).reason === "auction_pickup");
  assert.equal(change?.occurredAt.toISOString(), t2.toISOString(), "evento no mesmo instante da retirada");
  ctx.service.setPickupClockForTests(() => new Date("2027-01-01T00:00:00.000Z"));
  const replay = await ctx.service.recordPickup(ctx.actor, ctx.processId);
  assert.equal(replay.created, false);
  assert.equal(replay.pickup.pickedUpAt.toISOString(), t2.toISOString(), "reentrega não muda o tempo");
  assert.equal(getMemoryImpoundRepositoryForTests().processes.get(ctx.processId)?.status, "TRANSFERRED_OUT");
  const spot = (await getMemoryYardRepositoryForTests().listSpotsByYard({ tenantId: ctx.tenantId, yardId: getMemoryImpoundRepositoryForTests().processes.get(ctx.processId)!.yardId! })).find((row) => row.id === ctx.spotId);
  assert.equal(spot?.currentProcessId, undefined, "vaga liberada pela retirada");
});

test("T-A12 — saída genérica recusa AUCTION_CLOSED com exit_requires_auction_pickup", async () => {
  const ctx = await setup();
  const impoundService = createMemoryImpoundService();
  const impoundActor: ImpoundActorContext = { tenantId: ctx.tenantId, userId: ctx.actor.userId, roles: ["manager"], permissions: ["impound:read", "impound:create", "impound:transition", "release:approve"] as ImpoundActorContext["permissions"] };
  const authorization = await authorizedExit(impoundActor, ctx.processId);
  const before = getMemoryImpoundRepositoryForTests().processes.get(ctx.processId);
  await assert.rejects(
    () => impoundService.exitToOtherDestination(impoundActor, ctx.processId, { destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Saída genérica", ...authorization }),
    (error: unknown) => error instanceof ImpoundError && error.statusCode === 409 && error.reason === "exit_requires_auction_pickup",
  );
  assert.deepEqual(getMemoryImpoundRepositoryForTests().processes.get(ctx.processId), before, "o bypass não muda nada");
});

test("segregacao: quem registrou o arremate nao autoriza nem registra a saida (memoria)", async () => {
  const ctx = await setup({ sold: false });
  const now = new Date();
  getMemoryAuctionRepositoryForTests().seedAttemptForTests({ id: randomUUID(), tenantId: ctx.tenantId, processId: ctx.processId, roundNumber: 1, outcome: "SOLD", winnerRef: "Arrematante 01", soldAmount: "9500.00", recordedBy: ctx.actor.userId, createdAt: now, updatedAt: now });
  await seedMemoryConfirmedWinner(ctx.tenantId, ctx.processId, ctx.winnerId);
  const other: AuctionActorContext = { ...ctx.actor, userId: randomUUID() };
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: ctx.tenantId, userId: other.userId, actorUserId: other.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });

  await assert.rejects(() => ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx)), isAuction(403, "self_pickup_forbidden"));
  const authorized = await ctx.service.authorizePickup(other, ctx.processId, selfBody(ctx));
  assert.equal(authorized.created, true, "outra pessoa autoriza");
  await assert.rejects(() => ctx.service.recordPickup(ctx.actor, ctx.processId), isAuction(403, "self_pickup_forbidden"));
  const departed = await ctx.service.recordPickup(other, ctx.processId);
  assert.equal(departed.created, true, "outra pessoa registra a saida");
});

// B-LEG-M06-06 (G1, conserto 20:04) — o modo memória (padrão de desenvolvimento) espelha o Prisma: registrar a
// retirada cria a V1 do termo de liberação com o retrato do dia, ancora o ato e grava a trilha; a impressão sai
// da versão gravada. Sem o conserto, a retirada devolvia created=true sem criar o termo e a impressão morria
// em pickup_not_recorded.
test("T-R05-G1 — retirada em memória cria o termo de liberação e a impressão sai da versão gravada", async () => {
  const t1 = new Date("2026-12-01T10:00:00.000Z");
  const t2 = new Date("2026-12-02T15:30:00.000Z");
  const ctx = await setup({ clock: t1 });
  resetImpoundDocumentRuntimeForTests();
  const documents = getMemoryImpoundDocumentRepositoryForTests();

  const authorization = await ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx));
  assert.equal(authorization.created, true, "autorização gravada");
  assert.equal(documents.countDocumentVersionsForTests(), 0, "autorizar não cria o termo");

  await getMemoryPartyRepositoryForTests().update({
    tenantId: ctx.tenantId, partyId: ctx.winnerId, displayName: "Cadastro atualizado", updatedBy: ctx.actor.userId,
  });


  ctx.service.setPickupClockForTests(() => t2);
  const pickup = await ctx.service.recordPickup(ctx.actor, ctx.processId);
  assert.equal(pickup.created, true, "retirada gravada");

  const rows = await documents.listDocumentsForProcess(ctx.tenantId, ctx.processId);
  const term = rows.find((row) => row.documentType === "AUCTION_RELEASE_TERM");
  assert.ok(term, "a retirada cria o AUCTION_RELEASE_TERM em memória, igual ao Prisma");
  assert.equal(term.version, 1, "V1 nascida no ato");
  assert.equal(term.title, AUCTION_RELEASE_TERM_TITLE);
  assert.deepEqual(term.payload.sourceAct, { kind: "AUCTION_PICKUP", id: pickup.pickup.id }, "origem presa ao ato");
  assert.equal(term.payload.roundNumber, 1, "rodada da autorização vigente");
  const snapshot = term.payload.snapshot as Record<string, unknown>;
  assert.equal(snapshot.releasedAt, t2.toISOString(), "releasedAt = instante do ato (nunca o relógio da impressão)");
  assert.equal(snapshot.retriever !== undefined && snapshot.auctioneerName !== undefined, true, "retrato do dia montado");
  assert.deepEqual(snapshot.retriever, {
    name: "Pessoa Teste A", document: "00000000065", foreign: false, phone: null,
  });
  assert.deepEqual(snapshot.transport, {
    modality: "TOWED", plate: "ABC1D23", carrierName: "Transportadora Teste",
  });
  const act = await documents.findAuctionReleaseAct(ctx.tenantId, ctx.processId);
  assert.equal(act?.pickupId, pickup.pickup.id, "ato ancorado para a impressão");
  const audit = documents.actAuditLogEntriesForTests();
  assert.equal(audit.length, 1, "trilha de ato da criação do termo");
  assert.equal(audit[0].action, "impound.document.auction_release_term.created");
  assert.deepEqual(audit[0].metadata, { processId: ctx.processId, pickupId: pickup.pickup.id }, "metadados só com ids opacos");

  // A impressão serve a versão gravada na retirada (nunca pickup_not_recorded) e não cria segunda versão.
  const reader: ImpoundActorContext = {
    tenantId: ctx.tenantId, userId: randomUUID(), roles: ["manager"],
    permissions: ["impound:read", "release:process", "parties:read_personal", "reports:money:read"],
  };
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: ctx.tenantId, userId: reader.userId, actorUserId: reader.userId,
    scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const issued = await createMemoryImpoundDocumentService()
    .issueAndRegisterDocumentPrint(reader, ctx.processId, "AUCTION_RELEASE_TERM", {});
  assert.equal(issued.document.documentId, term.documentId, "impressão usa a V1 gravada na retirada");
  assert.deepEqual(issued.document.payload.snapshot, snapshot, "papel serve o retrato congelado do ato");
  assert.equal(issued.print.withPersonalData, true, "impressão com o dado pessoal do retirante preso ao ato");
  assert.equal(issued.print.partyId, pickup.pickup.pickedUpByPartyId);
  assert.equal(documents.countDocumentVersionsForTests(), 1, "imprimir não cria versão");
  assert.equal(documents.countPrintsForTests(), 1, "impressão registrada");

  // Reentrega idempotente não duplica o termo.
  const replay = await ctx.service.recordPickup(ctx.actor, ctx.processId);
  assert.equal(replay.created, false);
  assert.equal(documents.countDocumentVersionsForTests(), 1, "reentrega não cria segundo termo");
});

test("T-R05-G1-INCOMPLETO — termo sem modalidade recusa a retirada antes da baixa", async () => {
  const ctx = await setup();
  resetImpoundDocumentRuntimeForTests();
  const documents = getMemoryImpoundDocumentRepositoryForTests();
  const authorization = await ctx.service.authorizePickup(ctx.actor, ctx.processId, selfBody(ctx, { transport: {} }));
  assert.equal(authorization.created, true);

  await assert.rejects(
    () => ctx.service.recordPickup(ctx.actor, ctx.processId),
    (error: unknown) => error instanceof ImpoundDocumentError && error.reason === "term_snapshot_incomplete",
  );

  assert.equal(getMemoryImpoundRepositoryForTests().processes.get(ctx.processId)?.status, "AUCTION_CLOSED");
  const state = await getMemoryAuctionRepositoryForTests().getPickupState(ctx.tenantId, ctx.processId);
  assert.equal(state.pickup, undefined);
  assert.equal(documents.countDocumentVersionsForTests(), 0);
});
