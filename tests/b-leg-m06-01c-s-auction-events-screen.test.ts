import { seedEligibleProcess as seedProcess } from "./helpers/auction-eligible-memory.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { env } from "../src/config/env.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

// B-LEG-M06-01 fatia 01c-S (servidor) — tela `screen:patios.auctions` só para perfis `legacy_*`.
// O manager (perfil não-legado) NÃO carrega a chave de tela do pátio: lê por impound:read e escreve por
// auction:manage sem depender da tela. A tela continua obrigatória para qualquer papel `legacy_*` (S2).
import { AuctionEventService, createMemoryAuctionService, getMemoryAuctionEventRepositoryForTests, getMemoryAuctionRepositoryForTests } from "../src/modules/auction/auction.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";

const permissions = "screen:patios.auctions,auction:manage,impound:read";

function futureDate(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

type Reply = { status: number; body: Record<string, unknown> };

async function withApp(run: (base: string) => Promise<void>): Promise<void> {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

// `permissionList = null` omite x-permissions: o papel decide pelo catálogo real.
async function request(base: string, method: string, path: string, tenantId: string, actorId: string,
  body?: unknown, permissionList: string | null = permissions, role = "tenant_admin"): Promise<Reply> {
  if (method === "POST" && path === "" && body && typeof body === "object") {
    const branch = await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial", code: randomUUID(), kind: "FILIAL", status: "active" });
    body = { branch_id: branch.id, edict_on: futureDate(1), ...body };
  }
  const response = await fetch(`${base}/api/v1/auction-events${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      "x-user-id": actorId,
      "x-role": role,
      ...(permissionList === null ? {} : { "x-permissions": permissionList }),
      "x-screen-path": "/patios/leiloes",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

function reason(reply: Reply): unknown {
  return (reply.body.error as { reason?: unknown } | undefined)?.reason;
}


async function seedDraft(tenantId: string, actorId: string, withLot = false): Promise<string> {
  const repo = getMemoryAuctionEventRepositoryForTests();
  const created = await repo.create(tenantId, actorId, randomUUID(), {
    branchId: null,
    name: "Leilão da tela",
    auctionOn: new Date(`${saoPauloTodayPlusDays(30)}T03:00:00.000Z`),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  if (withLot) await repo.addLot(tenantId, created.event.id, await seedProcess(tenantId), actorId, "CONSERVED", null);
  return created.event.id;
}

// B-LEG-M06-01c-P2 (CENSO) — rotas results/result-import/withdraw agora exigem evento no escopo do ator.
// Eventos com branchId null só passam com concessão ORGANIZATION (fail-closed).
async function grantOrg(tenantId: string, userId: string): Promise<void> {
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
}

// ── Seed nominal (P2-4): processo realmente LOTTED para SOLD escrever de fato se a guarda for retirada ──────────
const MS_PER_DAY = 86_400_000;
const HOUR = 3_600_000;
const TARIFF = 40;
type LottedCtx = { tenantId: string; processId: string; profileId: string };

function saoPauloTodayPlusDays(days: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date(Date.now()));
  return new Date(Date.parse(`${today}T12:00:00.000Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

function managerActor(tenantId: string, userId = randomUUID()): AuctionActorContext {
  return { tenantId, userId, roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "auction:manage", "auction:record_result", "auction:appraise", "screen:patios.auctions"] };
}

async function seedTariffMemory(tenantId: string, serviceCatalogId: string): Promise<void> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", version: 1, status: "published" });
  await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: priceTable.id, serviceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: TARIFF, currency: "BRL", origin: "test", status: "active" });
}

async function assignYardMemory(tenantId: string, processId: string, yardGroupId?: string): Promise<void> {
  const yard = getMemoryYardRepositoryForTests();
  const created = await yard.createYard({ tenantId, name: "Pátio Central", address: "Rua X, 1", timezone: "America/Sao_Paulo", yardGroupId });
  const area = await yard.createArea({ tenantId, yardId: created.id, kind: "BLOCK", name: "Q1" });
  const spot = await yard.createSpot({ tenantId, areaId: area.id, code: `S-${randomUUID().slice(0, 4)}` });
  await getMemoryImpoundRepositoryForTests().assignSpotAtomic({ tenantId, processId, spotId: spot.id, occurredAt: new Date() });
}

async function completeInspectionMemory(tenantId: string, processId: string, inspectedAt: Date): Promise<void> {
  const impound = getMemoryImpoundRepositoryForTests();
  const inspection = await impound.upsertInspection({ tenantId, processId, inspectedAt, bodyworkState: "Sem avarias", paintState: "Original", tiresState: "Bom", internalObjects: "nenhum", missingEquipment: "nenhum", signatureStatus: "ABSENT" } as never);
  await impound.addInspectionPhoto({ tenantId, processId, inspectionId: inspection.id, stage: "ENTRY", position: "FRONT", fileUrl: "https://arquivos.invalid/frente.jpg", occurredAt: new Date() });
  await impound.completeInspection({ tenantId, processId, occurredAt: new Date() });
}

async function addRemovalMemory(tenantId: string, processId: string): Promise<void> {
  await getMemoryChargeRepositoryForTests().createManualCharge({ tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", occurredAt: new Date() });
}

async function makeLottedProcess(tenantId: string, yardGroupId?: string): Promise<LottedCtx> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const enteredAt = new Date(Date.now() - 120 * MS_PER_DAY);
  const process = await impound.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante", unidentifiedReason: "Aguardando vistoria", completedAt: enteredAt, actorId: undefined });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined } });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "RECEPTION", to: "ACTIVE_CUSTODY", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "ACTIVE_CUSTODY", reason: null }, occurredAt: new Date(), actorId: undefined } });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", setEnteredAt: false, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "ACTIVE_CUSTODY", to: "AUCTION_ELIGIBLE", reason: "auction_eligible" }, occurredAt: new Date(), actorId: undefined } });
  getMemoryAuctionRepositoryForTests().setAuctionProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60 });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  impound.setProfileRequiredSetsForTests(tenantId, profileId, ["FRONT"]);
  await seedTariffMemory(tenantId, dailyServiceCatalogId);
  await assignYardMemory(tenantId, process.id, yardGroupId);
  await completeInspectionMemory(tenantId, process.id, new Date(enteredAt.getTime() + HOUR));
  await addRemovalMemory(tenantId, process.id);
  return { tenantId, processId: process.id, profileId };
}

async function lotted(ctx: LottedCtx, auction = createMemoryAuctionService(), who = managerActor(ctx.tenantId)): Promise<void> {
  await auction.registerEdict(who, ctx.processId, { round_number: 1, classification: "CONSERVED", edict_reference: "EDITAL-2026/010", edict_platform: "Leiloeiro Oficial", published_at: new Date().toISOString(), business_days: 15 });
  await auction.setAppraisal(who, ctx.processId, { round_number: 1, appraisal_amount: "10000.00", min_bid_amount: "8000.00" });
  await auction.prepareForAuction(who, ctx.processId, { round_number: 1 });
  await auction.lotForAuction(who, ctx.processId, { round_number: 1 });
}

test("D27-GRUPO-LEILAO: leilão em memória materializa os pátios do grupo", async () => {
  const tenantId = randomUUID();
  const groupId = randomUUID();
  const ctx = await makeLottedProcess(tenantId, groupId);
  const actor = managerActor(tenantId);
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "YARD_GROUP", resourceId: groupId }],
  });

  await lotted(ctx, createMemoryAuctionService(), actor);
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, ctx.processId);
  assert.equal(process?.status, "LOTTED");
});

const READ_ROLES = new Set([
  "super_admin", "tenant_admin", "manager", "technician", "field_dispatcher", "viewer",
  "platform_admin", "operator", "field_technician", "auditor",
  "legacy_consultation", "legacy_management_consultation", "legacy_yard_operator",
  "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager",
]);

const WRITE_ROLES = new Set([
  "super_admin", "tenant_admin", "manager", "platform_admin",
  "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor",
  "legacy_unit_manager", "legacy_unit_authority_manager",
]);

// T-01c-S-01 — manager (perfil NÃO-legado, sem a chave de tela do pátio) opera as 13 rotas de /auction-events
// pelo catálogo real: 5 leituras 200 e as 8 escritas nominais (cada uma com o seu resultado esperado, nunca 403).
test("T-01c-S-01 manager sem tela: 13 rotas de /auction-events operam pelo catálogo real (tela só legado)", async (t) => {
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  const tenantId = randomUUID();
  const managerId = randomUUID();
  await grantOrg(tenantId, managerId);

  const publishEvent = await seedDraft(tenantId, managerId, true);
  const patchEvent = await seedDraft(tenantId, managerId);
  const cancelEvent = await seedDraft(tenantId, managerId);
  const lotsEvent = await seedDraft(tenantId, managerId);
  const resultsEvent = await seedDraft(tenantId, managerId);
  const importEvent = await seedDraft(tenantId, managerId);
  const withdrawEvent = await seedDraft(tenantId, managerId);

  await withApp(async (base) => {
    const as = (method: string, path: string, body?: unknown) => request(base, method, path, tenantId, managerId, body, null, "manager");

    // 5 leituras.
    assert.equal((await as("GET", "")).status, 200);
    assert.equal((await as("GET", "/summary")).status, 200);
    assert.equal((await as("GET", `/${publishEvent}`)).status, 200);
    assert.equal((await as("GET", `/${publishEvent}/lots`)).status, 200);
    assert.equal((await as("GET", `/${publishEvent}/eligible`)).status, 200);

    // 8 escritas — nunca 403.
    const created = await as("POST", "", { name: "Novo pelo manager", auction_on: saoPauloTodayPlusDays(30), client_action_id: randomUUID() });
    assert.equal(created.status, 201, JSON.stringify(created));

    const patch = await as("PATCH", `/${patchEvent}`, { expectedVersion: 1, name: "Editado pelo manager" });
    assert.equal(patch.status, 200, JSON.stringify(patch));
    assert.equal(patch.body.version, 2);

    const cancel = await as("POST", `/${cancelEvent}/cancel`, { expectedVersion: 1, reason: "Certame suspenso" });
    assert.equal(cancel.status, 200, JSON.stringify(cancel));
    assert.equal(cancel.body.status, "CANCELLED");

    const lot = await as("POST", `/${lotsEvent}/lots`, { classification: "CONSERVED", process_id: await seedProcess(tenantId) });
    assert.equal(lot.status, 201, JSON.stringify(lot));

    const published = await as("POST", `/${publishEvent}/publish`, { expectedVersion: 1, edict_on: futureDate(15) });
    assert.equal(published.status, 200, JSON.stringify(published));
    assert.equal(published.body.status, "PUBLISHED");

    const results = await as("POST", `/${resultsEvent}/results`, { results: [] });
    assert.equal(results.status, 422, JSON.stringify(results));
    assert.equal(reason(results), "results_empty");

    const imported = await as("POST", `/${importEvent}/result-import`, { content: "" });
    assert.equal(imported.status, 422, JSON.stringify(imported));
    assert.equal(reason(imported), "file_empty");

    const withdrawn = await as("POST", `/${withdrawEvent}/lots/${randomUUID()}/withdraw`, { expectedVersion: 1, reason: "Retirada" });
    assert.equal(withdrawn.status, 404, JSON.stringify(withdrawn));
    assert.equal(reason(withdrawn), "lot_not_found");
  });

  // Mesmo caminho de produção (JWT assinado + gate de módulo): manager com módulo patios LÊ lista e resumo 200.
  const { abrirArnesDoGate } = await import("./helpers/san3-18-gate.js");
  const gate = await abrirArnesDoGate();
  try {
    const comPatios = gate.criarOrganizacao(["patios"]);
    const user = gate.criarUsuario(comPatios.id, ["manager"]);
    const token = await gate.token({ tenantId: comPatios.id, userId: user.id, email: user.email, roles: ["manager"] });
    const list = await gate.chamar("GET", "/api/v1/auction-events", { token, headers: { "x-screen-path": "/patios/leiloes" } });
    assert.equal(list.status, 200, JSON.stringify(list.body));
    const summary = await gate.chamar("GET", "/api/v1/auction-events/summary", { token, headers: { "x-screen-path": "/patios/leiloes" } });
    assert.equal(summary.status, 200, JSON.stringify(summary.body));
    assert.equal(typeof summary.body?.active, "number");
    assert.ok(Array.isArray(summary.body?.branches));
    assert.ok("next_event" in (summary.body ?? {}));
  } finally {
    await gate.fechar();
  }
});

// T-01c-S-02 — perfil `legacy_*` SEM a tela `screen:patios.auctions` no conjunto efetivo de permissões fica 403
// (permission_required) em TODAS as rotas, mesmo tendo impound:read/auction:manage; nada é escrito.
test("T-01c-S-02 legado sem tela: 403 nas 13 rotas e estado intacto; com tela (catálogo) lê 200", async () => {
  const tenantId = randomUUID();
  const seedActor = randomUUID();
  const eventId = await seedDraft(tenantId, seedActor, true);
  const repo = getMemoryAuctionEventRepositoryForTests();

  await withApp(async (base) => {
    // legado que TEM auction:manage + impound:read no catálogo, mas o conjunto explícito omite a tela.
    const stripped = async (method: string, path: string, body?: unknown) =>
      request(base, method, path, tenantId, randomUUID(), body, "impound:read,auction:manage", "legacy_yard_operator");
    const routes: Array<[string, string, unknown?]> = [
      ["GET", ""], ["GET", "/summary"], ["GET", `/${eventId}`], ["GET", `/${eventId}/lots`], ["GET", `/${eventId}/eligible`],
      ["POST", "", { name: "Invadir", auction_on: futureDate(30), client_action_id: randomUUID() }],
      ["PATCH", `/${eventId}`, { expectedVersion: 1, name: "Invadir" }],
      ["POST", `/${eventId}/cancel`, { expectedVersion: 1, reason: "Invadir" }],
      ["POST", `/${eventId}/lots`, { classification: "CONSERVED", process_id: randomUUID() }],
      ["POST", `/${eventId}/publish`, { expectedVersion: 1, edict_on: futureDate(15) }],
      ["POST", `/${eventId}/results`, { results: [] }],
      ["POST", `/${eventId}/result-import`, { content: "" }],
      ["POST", `/${eventId}/lots/${randomUUID()}/withdraw`, { expectedVersion: 1, reason: "Invadir" }],
    ];
    for (const [method, path, body] of routes) {
      const reply = await stripped(method, path, body);
      assert.equal(reply.status, 403, `${method} ${path} ${JSON.stringify(reply)}`);
      assert.equal(reason(reply), "permission_required");
    }

    // legado SOMENTE leitor, com x-permissions sem tela: leituras 403 também (a tela é exigida antes do impound:read).
    const consultation = (method: string, path: string) =>
      request(base, method, path, tenantId, randomUUID(), undefined, "impound:read", "legacy_consultation");
    assert.equal((await consultation("GET", "")).status, 403);
    assert.equal((await consultation("GET", `/${eventId}`)).status, 403);

    // Estado preservado: a rajada de 403 não escreveu.
    const after = await repo.get(tenantId, eventId);
    assert.equal(after?.status, "DRAFT");
    assert.equal(after?.version, 1);
    assert.equal((await repo.changes(tenantId, eventId)).length, 1);
    const lots = await repo.listLots(tenantId, eventId, 0, 10);
    assert.equal(lots.total, 1);

    // Controle positivo: o MESMO papel legado com a tela no catálogo (sem x-permissions) lê 200.
    const withScreen = (method: string, path: string) => request(base, method, path, tenantId, randomUUID(), undefined, null, "legacy_yard_operator");
    assert.equal((await withScreen("GET", "")).status, 200);
    assert.equal((await withScreen("GET", `/${eventId}`)).status, 200);
  });
});

// T-01c-S-04 — matriz 32 papéis × 13 rotas contra o mapa aprovado: leitura 17, escrita 9, ninguém perde.
test("T-01c-S-04 matriz 32x13: leituras 17, escritas 9, nenhuma regressão (PERDEM=0)", async (t) => {
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  const allRoles = Object.keys(ROLE_PERMISSIONS).sort();
  assert.equal(allRoles.length, 32);

  const readOk = new Set<string>();
  const writeOk = new Set<string>();

  await withApp(async (base) => {
    for (const role of allRoles) {
      const tenantId = randomUUID();
      const actorId = randomUUID();
      await grantOrg(tenantId, actorId);
      const eventId = await seedDraft(tenantId, actorId, true);
      const as = (method: string, path: string, body?: unknown) => request(base, method, path, tenantId, actorId, body, null, role);

      const canRead = READ_ROLES.has(role);
      const reads = [
        await as("GET", ""),
        await as("GET", "/summary"),
        await as("GET", `/${eventId}`),
        await as("GET", `/${eventId}/lots`),
        await as("GET", `/${eventId}/eligible`),
      ];
      for (const reply of reads) assert.equal(reply.status, canRead ? 200 : 403, `${role} leitura ${JSON.stringify(reply)}`);
      if (reads.every((reply) => reply.status === 200)) readOk.add(role);

      const canWrite = WRITE_ROLES.has(role);
      const writes = [
        await as("POST", "", { name: `Novo ${role}`.slice(0, 50), auction_on: saoPauloTodayPlusDays(30), client_action_id: randomUUID() }),
        await as("PATCH", `/${eventId}`, { expectedVersion: 1, name: "Editado" }),
        await as("POST", `/${eventId}/cancel`, { expectedVersion: 1, reason: "Cancelado" }),
        await as("POST", `/${eventId}/lots`, { classification: "CONSERVED", process_id: await seedProcess(tenantId) }),
        await as("POST", `/${eventId}/publish`, { expectedVersion: 1, edict_on: futureDate(15) }),
        await as("POST", `/${eventId}/results`, { results: [] }),
        await as("POST", `/${eventId}/result-import`, { content: "" }),
        await as("POST", `/${eventId}/lots/${randomUUID()}/withdraw`, { expectedVersion: 1, reason: "Retirada" }),
      ];
      for (const reply of writes) assert.equal(reply.status === 403, !canWrite, `${role} escrita ${JSON.stringify(reply)}`);
      if (writes.every((reply) => reply.status !== 403)) writeOk.add(role);
    }
  });

  assert.deepEqual([...readOk].sort(), [...READ_ROLES].sort(), "papéis que leem");
  assert.deepEqual([...writeOk].sort(), [...WRITE_ROLES].sort(), "papéis que escrevem");
  assert.equal(readOk.size, 17, "leituras");
  assert.equal(writeOk.size, 9, "escritas");
});

// T-01c-S-05 — fora do pátio/filial do ator OU de outra organização: publish 404 ANTES de qualquer escrita.
test("T-01c-S-05 publish por ator de fora do escopo devolve 404 e não escreve", async (t) => {
  const original = env.AUCTION_INTERNAL_CONDUCT_ENABLED;
  t.after(() => { env.AUCTION_INTERNAL_CONDUCT_ENABLED = original; });
  env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
  const tenantId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const seedActor = randomUUID();

  // (a) Filial: ator reduzido à filial A não publica evento da filial B (mesmo 404 de evento inexistente).
  const branchA = (await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial A", code: `A-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial B", code: `B-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const eventB = await repo.create(tenantId, seedActor, randomUUID(), {
    branchId: branchB,
    name: "Evento B",
    auctionOn: new Date(`${futureDate(30)}T12:00:00.000Z`),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  await repo.addLot(tenantId, eventB.event.id, await seedProcess(tenantId), seedActor, "CONSERVED", null);

  const service = new AuctionEventService(repo, branchReader(branchA));
  const err404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
  await assert.rejects(
    service.publish(actor(tenantId), eventB.event.id, { expectedVersion: 1, edict_on: futureDate(15) }),
    err404,
  );
  const afterBranch = await repo.get(tenantId, eventB.event.id);
  assert.equal(afterBranch?.status, "DRAFT");
  assert.equal(afterBranch?.version, 1);
  assert.equal((await repo.changes(tenantId, eventB.event.id)).length, 1);

  // (b) Organização: outra organização na rota publish recebe 404 e nada grava.
  const orgEventId = await seedDraft(tenantId, seedActor, true);
  await withApp(async (base) => {
    const otherOrg = await request(base, "POST", `/${orgEventId}/publish`, randomUUID(), randomUUID(),
      { expectedVersion: 1, edict_on: futureDate(15) });
    assert.equal(otherOrg.status, 404, JSON.stringify(otherOrg));
    const after = await repo.get(tenantId, orgEventId);
    assert.equal(after?.status, "DRAFT");
    assert.equal(after?.version, 1);
  });
});

// ── T-01c-P-01..03 — isolamento em results/result-import/withdraw (CA-06..08): GUARDA ANTES de qualquer escrita.
// Cada teste tem duas subprovas: (a) mesma organização, filial B fora do escopo do ator; (b) organização diferente.
// Os payloads são NOMINAIS (P2-4): SOLD sobre processo LOTTED real (P-01), CSV completo SOLD (P-02) e lote retirável
// com motivo (P-03) — sem a guarda, produziriam a escrita; com a guarda, 404 event_not_found e zero alteração.
async function restrictToBranchA(tenantId: string, actorId: string, branchA: string): Promise<void> {
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "BRANCH", resourceId: branchA }],
  });
}

test("[T-01c-P-01][memory] results fora da filial ou organização devolve 404 e mantém contagens", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();

  // Processo realmente LOTTED: sem a guarda, o SOLD gravaria um attempt (prova nominal, não "outro erro 4xx").
  const ctx = await makeLottedProcess(tenantId);
  // B-SEG-RECORTE-PATIO F04a corte 2: a preparação do lote passa pelas ações de leilão com alcance — concessão
  // ORGANIZATION antes do lotted; o restrictToBranchA abaixo recorta o ator para as asserções de isolamento.
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await lotted(ctx, createMemoryAuctionService(), managerActor(tenantId, actorId));

  const branches = getMemoryBranchRepositoryForTests();
  const branchA = (await branches.create({ tenantId, name: "Filial A", code: `A-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await branches.create({ tenantId, name: "Filial B", code: `B-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const repo = getMemoryAuctionEventRepositoryForTests();
  const { event } = await repo.create(tenantId, actorId, randomUUID(), {
    branchId: branchB,
    name: "Evento restrito à filial B",
    auctionOn: new Date("2027-01-20T03:00:00.000Z"),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  // B-GRV-LEILAO-SEGREGACAO — em lote do evento: sem a guarda de filial, a linha gravaria de verdade.
  await repo.addLot(tenantId, event.id, ctx.processId, actorId, "CONSERVED", null);

  const payload = { results: [{ process_id: ctx.processId, round_number: 1, outcome: "SOLD", sold_amount: "9000.00", winner_ref: "ARREMATANTE-001", sale_note_reference: "NF-2026/001" }] };

  await withApp(async (base) => {
    // (a) mesma organização, evento na filial B com ator restrito à filial A.
    await restrictToBranchA(tenantId, actorId, branchA);
    const branch = await request(base, "POST", `/${event.id}/results`, tenantId, actorId, payload, null, "manager");
    assert.equal(branch.status, 404, JSON.stringify(branch));
    assert.equal(reason(branch), "event_not_found");

    // (b) organização diferente: x-tenant-id estrangeiro contra o mesmo evento.
    const otherOrg = await request(base, "POST", `/${event.id}/results`, randomUUID(), randomUUID(), payload, null, "manager");
    assert.equal(otherOrg.status, 404, JSON.stringify(otherOrg));
    assert.equal(reason(otherOrg), "event_not_found");
  });

  // Contagens mantidas: nenhum SOLD (a guarda bloqueia ANTES de recordSale), evento DRAFT/v1 intacto.
  const state = await getMemoryAuctionRepositoryForTests().getState(tenantId, ctx.processId);
  assert.equal(state?.attempts.filter((a) => a.outcome === "SOLD").length ?? 0, 0, "SOLD fora do escopo não pode gravar attempt");
  const after = await repo.get(tenantId, event.id);
  assert.equal(after?.status, "DRAFT");
  assert.equal(after?.version, 1);
  assert.equal((await repo.changes(tenantId, event.id)).length, 1);
});

test("[T-01c-P-02][memory] result-import fora da filial ou organização devolve 404 sem batch ou recibo", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();

  const ctx = await makeLottedProcess(tenantId);
  // B-SEG-RECORTE-PATIO F04a corte 2: concessão ORGANIZATION antes do preparo loteado (só preparação); o
  // restrictToBranchA abaixo recorta o ator para as asserções de isolamento.
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: actorId, actorUserId: actorId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await lotted(ctx, createMemoryAuctionService(), managerActor(tenantId, actorId));

  const branches = getMemoryBranchRepositoryForTests();
  const branchA = (await branches.create({ tenantId, name: "Filial A", code: `A-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await branches.create({ tenantId, name: "Filial B", code: `B-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const repo = getMemoryAuctionEventRepositoryForTests();
  const { event } = await repo.create(tenantId, actorId, randomUUID(), {
    branchId: branchB,
    name: "Evento restrito à filial B",
    auctionOn: new Date("2027-01-20T03:00:00.000Z"),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  // B-GRV-LEILAO-SEGREGACAO — em lote do evento: sem a guarda de filial, a linha gravaria de verdade.
  await repo.addLot(tenantId, event.id, ctx.processId, actorId, "CONSERVED", null);

  const content = `lot_number,plate,external_ref,renavam,chassis,outcome,round_number,sold_amount,winner_ref,sale_note_reference,process_id\nL001,,,,,SOLD,1,9000.00,ARREMATANTE-001,NF-2026/001,${ctx.processId}\n`;
  const payload = { content, file_name: "scope.csv" };

  await withApp(async (base) => {
    await restrictToBranchA(tenantId, actorId, branchA);
    const branch = await request(base, "POST", `/${event.id}/result-import`, tenantId, actorId, payload, null, "manager");
    assert.equal(branch.status, 404, JSON.stringify(branch));
    assert.equal(reason(branch), "event_not_found");

    const otherOrg = await request(base, "POST", `/${event.id}/result-import`, randomUUID(), randomUUID(), payload, null, "manager");
    assert.equal(otherOrg.status, 404, JSON.stringify(otherOrg));
    assert.equal(reason(otherOrg), "event_not_found");
  });

  // Sem batch e sem recibo: o sha do arquivo nominal não existe como batch, e nenhum attempt SOLD foi gravado.
  const fileSha256 = createHash("sha256").update(content, "utf8").digest("hex");
  const batch = await getMemoryAuctionRepositoryForTests().getResultImportBySha256(tenantId, event.id, fileSha256);
  assert.equal(batch ?? null, null, "import fora do escopo não pode criar batch");
  const state = await getMemoryAuctionRepositoryForTests().getState(tenantId, ctx.processId);
  assert.equal(state?.attempts.filter((a) => a.outcome === "SOLD").length ?? 0, 0, "SOLD fora do escopo não pode gravar attempt");
  const after = await repo.get(tenantId, event.id);
  assert.equal(after?.status, "DRAFT");
  assert.equal(after?.version, 1);
  assert.equal((await repo.changes(tenantId, event.id)).length, 1);
});

test("[T-01c-P-03][memory] withdraw fora da filial ou organização devolve 404 sem alterar lote ou custódia", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const processId = await seedProcess(tenantId);

  const branches = getMemoryBranchRepositoryForTests();
  const branchA = (await branches.create({ tenantId, name: "Filial A", code: `A-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await branches.create({ tenantId, name: "Filial B", code: `B-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const repo = getMemoryAuctionEventRepositoryForTests();
  const { event } = await repo.create(tenantId, actorId, randomUUID(), {
    branchId: branchB,
    name: "Evento restrito à filial B",
    auctionOn: new Date("2027-01-20T03:00:00.000Z"),
    edictOn: null,
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  // Lote retirável (não-LOTTED, sob processo ACTIVE_CUSTODY real): sem a guarda, withdrawLot marcaria withdrawnAt.
  const { lot } = await repo.addLot(tenantId, event.id, processId, actorId, "CONSERVED", null);
  getMemoryAuctionRepositoryForTests().addLotForTests(lot);

  const payload = { expectedVersion: 1, reason: "Retirada fora do escopo" };

  await withApp(async (base) => {
    await restrictToBranchA(tenantId, actorId, branchA);
    const branch = await request(base, "POST", `/${event.id}/lots/${lot.id}/withdraw`, tenantId, actorId, payload, null, "manager");
    assert.equal(branch.status, 404, JSON.stringify(branch));
    assert.equal(reason(branch), "event_not_found");

    const otherOrg = await request(base, "POST", `/${event.id}/lots/${lot.id}/withdraw`, randomUUID(), randomUUID(), payload, null, "manager");
    assert.equal(otherOrg.status, 404, JSON.stringify(otherOrg));
    assert.equal(reason(otherOrg), "event_not_found");
  });

  // Lote intacto e custódia sem nova transição.
  const lotAfter = await getMemoryAuctionRepositoryForTests().getLotById(tenantId, event.id, lot.id);
  assert.equal(lotAfter?.withdrawnAt ?? null, null, "withdraw fora do escopo não pode marcar withdrawn_at");
  const processAfter = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
  assert.equal(processAfter?.status, "ACTIVE_CUSTODY", "custódia não pode ser alterada fora do escopo");
  const after = await repo.get(tenantId, event.id);
  assert.equal(after?.status, "DRAFT");
  assert.equal(after?.version, 1);
  assert.equal((await repo.changes(tenantId, event.id)).length, 1);
});

function actor(tenantId: string): AuctionActorContext {
  return { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] };
}

function branchReader(branchId: string): UserAccessScopeReader {
  return { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchId }] };
}
