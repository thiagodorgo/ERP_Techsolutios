// B-FECHA-PATIO-RENAJUD (F1) — com Renajud ativo o veículo não sai do pátio: recusam a liberação comum, a saída para
// reparo, a saída para outro destino, a reciclagem, a anulação do cadastro e a troca de pátio pela vaga. Passam a saída
// por ordem judicial e a do veículo leiloado. Suíte em MEMÓRIA (lógica, HTTP e ordem das recusas); a prova da regra no
// banco (SQL cru, papel sem bypass, corrida) mora em b-fecha-patio-renajud-db.test.ts.
import { LEITOR_DA_EMPRESA_INTEIRA } from "./helpers/whole-company-access.js";
import assert from "node:assert/strict";
import { releaseRecipientStart } from "./helpers/f22-start-fixture.js";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { env } from "../src/config/env.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import {
  AuctionEventService,
  createMemoryAuctionService,
  resetAuctionRuntimeForTests,
  type AuctionEligibilityCandidateData,
} from "../src/modules/auction/auction.service.js";
import type { AuctionActorContext } from "../src/modules/auction/auction.types.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { SAIDA_POR_STATUS } from "../src/modules/impound/impound-renajud.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { getMemoryImpoundRepositoryForTests, ImpoundService, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  ReleaseService,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

// B-RECICLAGEM-DIRETA-DESLIGA: a reciclagem direta nasce desligada; aqui ela é ligada para provar o código guardado.
env.AUCTION_INTERNAL_CONDUCT_ENABLED = true;
env.AUCTION_DIRECT_RECYCLING_ENABLED = true;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetNotificationRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetAuctionRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
}

function seededProcess(tenantId: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal",
    enteredAt: new Date(now.getTime() - HOUR),
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** Processo em custódia com débito apurado (encargo manual exigível, sem diária em aberto). */
async function seedReady(tenantId: string, overrides: Partial<ImpoundProcess> = {}): Promise<string> {
  const process = seededProcess(tenantId, overrides);
  getMemoryImpoundRepositoryForTests().seedProcessForTests(process);
  await getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00",
    currency: "BRL", occurredAt: new Date(),
  });
  return process.id;
}

/** Processo com perfil de cobrança e tarifa vigentes: abrir a liberação LANÇA diária (é o efeito que não pode ocorrer). */
async function seedReleasable(tenantId: string, overrides: Partial<ImpoundProcess> = {}): Promise<string> {
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const processId = await seedReady(tenantId, { profileId, enteredAt: new Date(Date.now() - 3 * DAY - HOUR), ...overrides });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId,
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  const table = await getMemoryPriceTableRepositoryForTests().create({
    tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", version: 1, status: "published",
  });
  await getMemoryTariffRepositoryForTests().create({
    tenantId, priceTableId: table.id, serviceCatalogId: dailyServiceCatalogId, name: "Diária", billingMode: "DAILY", unitPrice: 40,
    currency: "BRL", origin: "test", status: "active",
  });
  return processId;
}

type RestrictionInput = Parameters<InMemoryImpoundRepository["createLegalRestriction"]>[0];
const restriction = (tenantId: string, processId: string, validity: { from?: Date; to?: Date } = {}): RestrictionInput => ({
  tenantId, processId, type: "RENAJUD", reason: "Restrição registrada pelo órgão de trânsito", origin: "MANUAL",
  validFrom: validity.from ?? new Date(Date.now() - DAY),
  ...(validity.to ? { validTo: validity.to, closureReason: "Baixa" } : {}),
  createdBy: randomUUID(),
} as RestrictionInput);
const ENDED = () => ({ from: new Date(Date.now() - 3 * DAY), to: new Date(Date.now() - DAY) });

async function restrict(tenantId: string, processId: string, validity: { from?: Date; to?: Date } = {}): Promise<void> {
  await getMemoryImpoundRepositoryForTests().createLegalRestriction(restriction(tenantId, processId, validity));
}

async function rejection(work: Promise<unknown>): Promise<{ status?: number; reason?: string }> {
  try {
    await work;
  } catch (error) {
    const e = error as { statusCode?: number; reason?: string; message?: string };
    return { status: e.statusCode, reason: e.reason ?? e.message };
  }
  return { reason: "não recusou" };
}

/** O que não pode mudar quando a saída é recusada: situação, pátio, congelamento, cadeia, diárias e liberação. */
async function fingerprint(tenantId: string, processId: string) {
  const repo = getMemoryImpoundRepositoryForTests();
  const process = await repo.findProcessById(tenantId, processId);
  return {
    status: process?.status,
    yardId: process?.yardId,
    frozenAt: process?.frozenAt?.toISOString(),
    events: (await repo.listEvents(tenantId, processId)).map((event) => event.type),
    charges: (await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId })).map((charge) => charge.kind),
    release: (await getMemoryReleaseRepositoryForTests().getActiveReleaseView(tenantId, processId))?.release.status,
  };
}

const releaseActor = (tenantId: string) => ({ tenantId, userId: randomUUID() });
const RELEASE_BLOCKED = { status: 409, reason: "release_renajud_active" };
const EXIT_BLOCKED = { status: 409, reason: "exit_blocked_by_renajud" };

// ── Liberação comum ─────────────────────────────────────────────────────────────────────────────────────────────
test("RENAJUD-01: abrir liberação com Renajud ativo dá 409 release_renajud_active sem diária, liberação nem evento", async () => {
  resetAll();
  const tenantId = randomUUID();
  const release = createMemoryReleaseService();
  const blocked = await seedReleasable(tenantId);
  await restrict(tenantId, blocked);
  const before = await fingerprint(tenantId, blocked);

  assert.deepEqual(await rejection(release.start(releaseActor(tenantId), blocked, {})), RELEASE_BLOCKED);
  assert.deepEqual(await fingerprint(tenantId, blocked), before, "a recusa não deixa diária, liberação nem evento");

  // Controle: o MESMO arranjo, sem Renajud, abre e lança as diárias vencidas (senão a igualdade acima não provaria nada).
  const control = await seedReleasable(tenantId);
  assert.equal((await release.start(releaseActor(tenantId), control, releaseRecipientStart)).release.status, "IN_PROGRESS");
  assert.ok((await fingerprint(tenantId, control)).charges.includes("DAILY"), "o controle lança diária na abertura");
});

test("RENAJUD-03: consumar com Renajud registrado depois da abertura é recusado antes de conciliar a remoção", async () => {
  resetAll();
  const tenantId = randomUUID();
  const who = releaseActor(tenantId);
  const processId = await seedReleasable(tenantId);
  await createMemoryReleaseService().start(who, processId, releaseRecipientStart);
  await restrict(tenantId, processId);
  const before = await fingerprint(tenantId, processId);
  assert.equal(before.status, "RELEASE_IN_PROGRESS");

  let consumed = 0;
  const repository = getMemoryReleaseRepositoryForTests();
  const originalConsume = repository.consumeReleaseAtomic;
  repository.consumeReleaseAtomic = async (...args) => {
    consumed += 1;
    return originalConsume.apply(repository, args);
  };
  try {
    const spied = new ReleaseService(
      repository,
      getMemoryImpoundRepositoryForTests(),
      async () => undefined,
      async () => { throw new Error("o fechamento de diárias não pode rodar antes da trava"); },
      undefined,
      { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never,
    );
    assert.deepEqual(await rejection(spied.consume(who, processId)), RELEASE_BLOCKED);
    assert.equal(consumed, 0, "a remoção não é conciliada antes da recusa");
    assert.deepEqual(await fingerprint(tenantId, processId), before);
  } finally {
    repository.consumeReleaseAtomic = originalConsume;
  }
});

test("RENAJUD-04: saída para reparo trava ao montar o dossiê e ao efetuar a saída, inclusive para tenant_admin", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const tenantId = seed.tenantA.id;
    const headers = authHeaders(seed, ["impound:read", "impound:transition", "release:process", "release:approve"]);
    const post = (id: string, route: string, body: unknown) => requestJson(baseUrl, `/api/v1/impound-processes/${id}/release/${route}`, { method: "POST", headers, body });
    const versions = new Map<string, string>();
    const start = async (id: string, body: unknown = {}) => {
      const version = versions.get(id);
      const response = await post(id, "for-repair/start", { ...(body as Record<string, unknown>), ...(version ? { expected_version: version } : {}) });
      if (typeof response.body?.data?.version === "string") versions.set(id, response.body.data.version);
      return response;
    };
    const approve = async (id: string) => post(id, "approve", { authority_reference: "OFICIO-REP-2026-01", ...(await attachReleaseDocument({ tenantId }, id)) });
    const dossier = { repair_deadline: new Date(Date.now() + 20 * DAY).toISOString(), recipient_name: "Transportadora Silva" };

    // 1ª chamada: não nasce dossiê.
    const first = await seedReleasable(tenantId);
    await restrict(tenantId, first);
    assert.deepEqual(outcome(await start(first, dossier)), RELEASE_BLOCKED);
    assert.equal(await getMemoryReleaseRepositoryForTests().hasActiveRelease(tenantId, first), false, "nenhum dossiê nasce");

    // 2ª chamada, com o dossiê pronto e aprovado: o veículo não sai.
    const second = await seedReleasable(tenantId);
    assert.equal((await start(second, dossier)).status, 201);
    assert.ok((await approve(second)).status < 300);
    await restrict(tenantId, second);
    const before = await fingerprint(tenantId, second);
    assert.deepEqual(outcome(await start(second)), RELEASE_BLOCKED);
    assert.deepEqual(await fingerprint(tenantId, second), before);

    // A trava do serviço vem ANTES dos portões do reparo: sem aprovação, a recusa ainda é a do Renajud.
    const third = await seedReleasable(tenantId);
    assert.equal((await start(third, dossier)).status, 201);
    await restrict(tenantId, third);
    assert.deepEqual(outcome(await start(third)), RELEASE_BLOCKED);

    // Controle: sem Renajud, o mesmo caminho sai.
    const free = await seedReleasable(tenantId);
    await start(free, dossier);
    await approve(free);
    assert.ok((await start(free)).status < 300);
    assert.equal((await fingerprint(tenantId, free)).status, "RELEASED_FOR_REPAIR");
  });
});

test("RENAJUD-07: a trava é do módulo de liberação; o leilão não a importa e AUCTION_CLOSED segue com a recusa de FSM", async () => {
  const sources = (dir: string) => readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts")).map((name) => ({ name, text: readFileSync(path.join(ROOT, dir, name), "utf8") }));
  for (const dir of ["src/modules/auction", "src/modules/impound"]) {
    assert.deepEqual(sources(dir).filter(({ text }) => text.includes("release-renajud-guard")).map(({ name }) => name), [], `${dir} não herda a trava da liberação`);
  }
  // No leilão a guarda única aparece na reciclagem e na retirada do arrematante (B-LEG-M06-05a): encerrar o leilão não a chama.
  // A correção de resultado grava a situação por SQL cru, e o censo (RENAJUD-15) exige a guarda antes de todo SQL cru. Ali
  // ela não recusa nada: em lote e arrematado são "livre", porque veículo com Renajud ativo pode ir a leilão, com aviso.
  const calls = sources("src/modules/auction").flatMap(({ text }) => text.split("\n").filter((line) => line.includes("await assertPhysicalExitAllowedTx(")));
  assert.deepEqual(calls.map((line) => line.split("//").at(-1)?.trim()).sort(), ["renajud auction pickup prisma", "renajud recycling prisma", "renajud result correction auctioned prisma", "renajud result correction lotted prisma", "renajud scrap prisma", "renajud unrecoverable prisma"]);
  assert.deepEqual([SAIDA_POR_STATUS.LOTTED, SAIDA_POR_STATUS.AUCTIONED], ["livre", "livre"], "a trava não impede vender com Renajud");

  resetAll();
  const tenantId = randomUUID();
  const closed = await seedReleasable(tenantId, { status: "AUCTION_CLOSED" });
  await restrict(tenantId, closed);
  assert.deepEqual(await rejection(createMemoryReleaseService().start(releaseActor(tenantId), closed, {})), { status: 409, reason: "invalid_transition" });
});

// ── Judicial e outro destino ────────────────────────────────────────────────────────────────────────────────────
test("RENAJUD-09: com Renajud ativo a saída judicial passa (201) e a liberação comum é recusada (409)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const tenantId = seed.tenantA.id;
    const headers = authHeaders(seed, ["impound:read", "impound:transition", "impound:update", "release:process"]);
    const post = (id: string, route: string, body: unknown) => requestJson(baseUrl, `/api/v1/impound-processes/${id}/${route}`, { method: "POST", headers, body });
    const judicial = await seedReady(tenantId);
    const common = await seedReady(tenantId);
    for (const id of [judicial, common]) {
      const created = await post(id, "legal-restrictions", {
        type: "RENAJUD", reason: "Restrição registrada pelo órgão de trânsito", origin: "MANUAL", valid_from: new Date(Date.now() - DAY).toISOString(),
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
    }

    assert.deepEqual(outcome(await post(common, "release/start", {})), RELEASE_BLOCKED);
    assert.equal((await fingerprint(tenantId, common)).status, "ACTIVE_CUSTODY");

    const exit = await post(judicial, "judicial-exit", {
      court_case_number: "0001234-56.2026.8.26.0100", court_name: "1a Vara Civel", officer_name: "Oficial de Justica",
      officer_functional_id: "FUNC-123", order_reference: "Oficio 123/2026", ...(await attachReleaseDocument({ tenantId }, judicial, undefined, "mandado")), exit_at: new Date().toISOString(),
    });
    assert.equal(exit.status, 201, JSON.stringify(exit.body));
    assert.equal(exit.body.data.kind, "JUDICIAL");
    assert.equal((await fingerprint(tenantId, judicial)).status, "RELEASED_BY_COURT");
  });
});

test("RENAJUD-10: saída para outro destino com Renajud ativo dá 409 exit_blocked_by_renajud em Órgão público, Outro e na troca de pátio; Reparo está fechado; tudo sem efeito", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const tenantId = seed.tenantA.id;
    const origin = await yardWithSpots(tenantId, "Pátio de origem");
    const destination = await yardWithSpots(tenantId, "Pátio de destino");
    const exit = exitApi(baseUrl, seed);
    const sameTenant = { destination_type: "SAME_TENANT_YARD", destination_yard_id: destination.yardId, destination_spot_id: destination.s1 };
    const cases: Array<[ImpoundStatus, Record<string, unknown>]> = [
      ["ACTIVE_CUSTODY", { destination_type: "REPAIR" }],
      ["ACTIVE_CUSTODY", sameTenant],
      ["ACTIVE_CUSTODY", { destination_type: "AUTHORITY" }],
      ["JUDICIAL_HOLD", { destination_type: "AUTHORITY" }],
      ["RELEASED_FOR_REPAIR", { destination_type: "REPAIR" }],
      ["DIRECT_RECYCLING", { destination_type: "OTHER" }],
    ];
    for (const [status, body] of cases) {
      const label = `${status} → ${String(body.destination_type)}`;
      const id = await seedReady(tenantId, { status, yardId: origin.yardId });
      await restrict(tenantId, id);
      const before = await fingerprint(tenantId, id);
      // B-SAIDA-SEM-AUTORIZACAO: reparo tem caminho próprio, com ou sem Renajud. A troca de pátio obedece ao Renajud.
      const closed = body.destination_type === "REPAIR" ? "repair_uses_release_flow" : undefined;
      assert.deepEqual(outcome(await exit(id, body)), closed ? { status: 409, reason: closed } : EXIT_BLOCKED, label);
      assert.deepEqual(await fingerprint(tenantId, id), before, label);
    }
    assert.deepEqual(await spotOf(tenantId, destination.s1), { status: "FREE", processId: undefined }, "a vaga de destino segue livre");

    const ended = await seedReady(tenantId, { yardId: origin.yardId });
    await restrict(tenantId, ended, ENDED());
    assert.equal((await exit(ended, { destination_type: "AUTHORITY" })).status, 201, "Renajud encerrado não trava");
  });
});

test("RENAJUD-11: processo arrematado (AUCTION_CLOSED) com Renajud ativo não sai por outro destino, só pela retirada do arrematante", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const tenantId = seed.tenantA.id;
    const id = await seedReady(tenantId, { status: "AUCTION_CLOSED", yardId: randomUUID() });
    await restrict(tenantId, id);
    const response = await exitApi(baseUrl, seed)(id, { destination_type: "OTHER" });
    // B-LEG-M06-05a — o arrematado só sai pela retirada do arrematante: a recusa é essa, não a do Renajud.
    assert.deepEqual(outcome(response), { status: 409, reason: "exit_requires_auction_pickup" });
    // A mudança que a retirada grava passa com o Renajud ativo (a retirada inteira, no banco: T-A36 do B-LEG-M06-05a).
    await getMemoryImpoundRepositoryForTests().applyTransition({
      tenantId, processId: id, expectedFrom: "AUCTION_CLOSED", to: "TRANSFERRED_OUT", setEnteredAt: false, setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: "AUCTION_CLOSED", to: "TRANSFERRED_OUT" }, occurredAt: new Date(), actorId: undefined },
    });
    assert.equal((await fingerprint(tenantId, id)).status, "TRANSFERRED_OUT");
  });
});

// ── Reciclagem ──────────────────────────────────────────────────────────────────────────────────────────────────
test("RENAJUD-12: reciclagem por sucata e por inservibilidade com Renajud ativo dá 409 recycling_blocked_by_renajud sem efeito", async () => {
  resetAll();
  const tenantId = randomUUID();
  const who: AuctionActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition"] };
  // B-SEG-RECORTE-PATIO F04a corte 2: as ações de leilão aplicam o alcance do ator — concessão ORGANIZATION (só preparação).
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId: who.userId, actorUserId: who.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const auction = createMemoryAuctionService();
  // Congelado de verdade e com diária vencida: reciclar descongela e lança diária. É o efeito que a recusa não pode deixar.
  const frozenAt = new Date(Date.now() - 2 * DAY);
  const eligible = async (): Promise<string> => {
    const id = await seedReleasable(tenantId, { status: "AUCTION_ELIGIBLE", frozenAt });
    for (const round of [1, 2]) {
      await auction.registerEdict(who, id, { classification: "CONSERVED", round_number: round, edict_reference: `EDITAL-2026/00${round}`, published_at: new Date().toISOString(), business_days: 15 });
      await auction.recordAttempt(who, id, { round_number: round });
    }
    return id;
  };
  const scrap = (id: string) => auction.reclassifyScrap(who, id);
  const unrecoverable = (id: string) => auction.reclassifyUnrecoverable(who, id, { legal_basis: "OVER_ONE_YEAR", classification: "UNRECOVERABLE", reason: "Laudo de inservibilidade" });

  for (const [id, run] of [[await eligible(), scrap], [await seedReleasable(tenantId, { frozenAt }), unrecoverable]] as const) {
    await restrict(tenantId, id);
    const before = await fingerprint(tenantId, id);
    assert.equal(before.frozenAt, frozenAt.toISOString());
    assert.deepEqual(await rejection(run(id)), { status: 409, reason: "recycling_blocked_by_renajud" });
    // A reverificação do repositório recusa sozinha, para o Renajud que chegar depois da conferência do serviço.
    const direct = getMemoryImpoundRepositoryForTests().applyTransition({
      tenantId, processId: id, expectedFrom: before.status!, to: "DIRECT_RECYCLING", setEnteredAt: false, setFrozenAt: true,
      event: { type: "STATUS_CHANGE", payload: { from: before.status!, to: "DIRECT_RECYCLING" }, occurredAt: new Date(), actorId: undefined },
    });
    assert.deepEqual(await rejection(direct), { status: 409, reason: "recycling_blocked_by_renajud" });
    assert.deepEqual(await fingerprint(tenantId, id), before, "nada muda: situação, congelamento, cadeia, cobranças e liberação");
  }

  // Controle: o mesmo arranjo, sem Renajud, recicla nas duas rotas, lança diária e troca o congelamento.
  for (const [id, run] of [[await eligible(), scrap], [await seedReleasable(tenantId, { frozenAt }), unrecoverable]] as const) {
    if (run === unrecoverable) {
      const impound = getMemoryImpoundRepositoryForTests();
      impound.seedProcessForTests({ ...(await impound.findProcessById(tenantId, id))!, enteredAt: new Date(Date.now() - 370 * DAY) });
      const { getMemoryNotificationRepositoryForTests } = await import("../src/modules/impound/impound.notifications.service.js");
      const notices = getMemoryNotificationRepositoryForTests();
      const marked = await notices.markDue({ tenantId, processId: id, kind: "OWNER_INITIAL", dueAt: new Date(), occurredAt: new Date() });
      if (marked.notification) await notices.waive({ tenantId, processId: id, notificationId: marked.notification.id, reason: "Dispensa documentada para o cenário", occurredAt: new Date() });
    }
    assert.equal((await run(id)).status, "DIRECT_RECYCLING");
    const after = await fingerprint(tenantId, id);
    assert.ok(after.charges.includes("DAILY"));
    assert.notEqual(after.frozenAt, frozenAt.toISOString());
  }
});

// ── Vaga ────────────────────────────────────────────────────────────────────────────────────────────────────────
type Yard = { readonly yardId: string; readonly s1: string; readonly s2: string; readonly s3: string };
async function yardWithSpots(tenantId: string, name: string): Promise<Yard> {
  const repo = getMemoryYardRepositoryForTests();
  const yard = await repo.createYard({ tenantId, name, address: "Rua X, 1", timezone: "America/Sao_Paulo" });
  const area = await repo.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Q1" });
  const [s1, s2, s3] = await Promise.all(["S1", "S2", "S3"].map((code) => repo.createSpot({ tenantId, areaId: area.id, code })));
  return { yardId: yard.id, s1: s1!.id, s2: s2!.id, s3: s3!.id };
}

function spotApi(baseUrl: string, seed: SeedData) {
  const headers = authHeaders(seed, ["impound:read", "impound:allocate"]);
  const call = (id: string, route: string, body: unknown, method = "POST") => requestJson(baseUrl, `/api/v1/impound-processes/${id}/${route}`, { method, headers, body });
  return {
    park: (id: string, spot: string) => call(id, "spot", { spot_id: spot }),
    move: (id: string, from: string, to: string) => call(id, "spot/move", { from_spot_id: from, to_spot_id: to }),
    leave: (id: string, spot: string) => call(id, "spot", { spot_id: spot }, "DELETE"),
  };
}

const spotOf = async (tenantId: string, id: string) => {
  const spot = await getMemoryYardRepositoryForTests().findSpotById(tenantId, id);
  return { status: spot?.status, processId: spot?.currentProcessId };
};

test("RENAJUD-14: com Renajud ativo o veículo não troca de pátio pela vaga, em um passo nem em dois", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const tenantId = seed.tenantA.id;
    const A = await yardWithSpots(tenantId, "Pátio A");
    const B = await yardWithSpots(tenantId, "Pátio B");
    const { park, move, leave } = spotApi(baseUrl, seed);
    const ok = (response: JsonResponse, label: string) => assert.ok(response.status < 300, `${label}: ${JSON.stringify(response.body)}`);

    // Primeira vaga com Renajud: livre. Um passo para o outro pátio: recusado, sem mexer em vaga nenhuma.
    const id = await seedReady(tenantId);
    await restrict(tenantId, id);
    ok(await park(id, A.s1), "primeira vaga");
    assert.deepEqual(outcome(await move(id, A.s1, B.s1)), EXIT_BLOCKED);
    assert.deepEqual(await spotOf(tenantId, A.s1), { status: "OCCUPIED", processId: id });
    assert.deepEqual(await spotOf(tenantId, B.s1), { status: "FREE", processId: undefined });
    assert.equal((await fingerprint(tenantId, id)).yardId, A.yardId);
    assert.equal((await fingerprint(tenantId, id)).events.includes("YARD_TRANSFER"), false);

    // Vaga do mesmo pátio: livre. Dois passos (sai da vaga e pede vaga no outro pátio): recusado; no mesmo pátio, volta.
    ok(await move(id, A.s1, A.s2), "trocar de vaga no mesmo pátio");
    ok(await leave(id, A.s2), "esvaziar a vaga não tira o veículo do pátio");
    assert.deepEqual(outcome(await park(id, B.s1)), EXIT_BLOCKED);
    assert.deepEqual(await spotOf(tenantId, B.s1), { status: "FREE", processId: undefined });
    assert.equal((await fingerprint(tenantId, id)).yardId, A.yardId);
    ok(await park(id, A.s1), "volta para vaga do mesmo pátio");

    // Em remoção segue livre. O leiloado e o de Renajud encerrado já chegaram: a troca de pátio está fechada para todos.
    const onTheWay = await seedReady(tenantId, { status: "IN_REMOVAL", yardId: A.yardId });
    const sold = await seedReady(tenantId, { status: "AUCTION_CLOSED", yardId: A.yardId });
    const ended = await seedReady(tenantId, { yardId: A.yardId });
    await restrict(tenantId, onTheWay);
    await restrict(tenantId, sold);
    await restrict(tenantId, ended, ENDED());
    ok(await park(onTheWay, B.s1), "em remoção");
    assert.equal((await fingerprint(tenantId, onTheWay)).yardId, B.yardId, "em remoção");
    for (const [other, spot, label] of [[sold, B.s2, "leiloado"], [ended, B.s3, "Renajud encerrado"]] as const) {
      assert.deepEqual(outcome(await park(other, spot)), { status: 409, reason: "yard_transfer_unavailable" }, label);
      assert.equal((await fingerprint(tenantId, other)).yardId, A.yardId, label);
    }
  });
});

test("RENAJUD-18: vaga de outro veículo não se move nem se esvazia pelo processo da URL", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const tenantId = seed.tenantA.id;
    const { park, move, leave } = spotApi(baseUrl, seed);
    const mismatch = { status: 409, reason: "spot_process_mismatch" };
    for (const withRenajud of [true, false]) {
      const label = withRenajud ? "ocupante com Renajud" : "ocupante sem Renajud";
      const A = await yardWithSpots(tenantId, `Pátio A, ${label}`);
      const B = await yardWithSpots(tenantId, `Pátio B, ${label}`);
      const occupant = await seedReady(tenantId);
      const other = await seedReady(tenantId);
      await park(occupant, A.s1);
      await park(other, A.s2);
      if (withRenajud) await restrict(tenantId, occupant);
      const before = [await fingerprint(tenantId, occupant), await fingerprint(tenantId, other)];

      assert.deepEqual(outcome(await move(other, A.s1, B.s1)), mismatch, `mover para outro pátio, ${label}`);
      assert.deepEqual(outcome(await move(other, A.s1, A.s3)), mismatch, `mover no mesmo pátio, ${label}`);
      assert.deepEqual(outcome(await leave(other, A.s1)), mismatch, `esvaziar, ${label}`);
      assert.deepEqual(await spotOf(tenantId, A.s1), { status: "OCCUPIED", processId: occupant });
      assert.deepEqual(await spotOf(tenantId, A.s2), { status: "OCCUPIED", processId: other });
      assert.deepEqual(await spotOf(tenantId, B.s1), { status: "FREE", processId: undefined });
      assert.deepEqual([await fingerprint(tenantId, occupant), await fingerprint(tenantId, other)], before);
    }
  });
});

// ── Leilão: apto com aviso ──────────────────────────────────────────────────────────────────────────────────────
test("RENAJUD-21: Renajud ativo é apto e entra em lote com o alerta", async () => {
  resetAll();
  const tenantId = randomUUID();
  const actor: AuctionActorContext = { tenantId, userId: randomUUID(), roles: [], permissions: ["auction:manage", "impound:read", "charging:project"] };
  const enteredAt = new Date(Date.now() - 61 * DAY);
  const candidate = (...alerts: string[]): AuctionEligibilityCandidateData => ({
    processId: randomUUID(), yardId: null, authorityId: randomUUID(), enteredAt, ownerArAt: enteredAt, branchId: null, auctionEligibleDay: 60,
    plate: "ABC-1234", vehicleLabel: "Fiat Uno", timezone: "America/Sao_Paulo",
    restrictionAlerts: alerts.map((type) => ({ type, label: type })), notificationTrailComplete: true, chainOk: true, hasActiveRelease: false,
  });
  const renajud = candidate("RENAJUD");
  const refused: Array<[AuctionEligibilityCandidateData, string]> = [
    [candidate("THEFT"), "theft_restriction"],
    [candidate("BLOCK"), "block_restriction"],
    [candidate("JUDICIAL_CASE"), "judicial_case_restriction"],
    [candidate("RENAJUD", "THEFT"), "theft_restriction"],
  ];
  const repo = new InMemoryAuctionEventRepository(async () => true, async () => false, async () => true);
  const { event } = await repo.create(tenantId, actor.userId, randomUUID(), {
    branchId: null, name: "Leilão de teste", auctionOn: new Date(`${new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10)}T00:00:00.000Z`),
    edictOn: null, classification: "SCRAP", legacyClassificationLabel: null,
  });
  const service = new AuctionEventService(repo, LEITOR_DA_EMPRESA_INTEIRA, async () => [renajud, ...refused.map(([item]) => item)],
    async () => ({ projectionBalance: "180.00", asOf: "2026-12-20T12:00:00.000Z", asOfSource: "requested" }));

  const { items } = await service.listEligible(actor, event.id, { offset: 0, limit: 50 });
  assert.deepEqual(items.map((item) => item.process_id), [renajud.processId], "só o Renajud é apto");
  assert.equal(items[0]?.eligible, true);
  assert.deepEqual(items[0]?.restriction_alerts, [{ type: "RENAJUD", label: "RENAJUD" }], "apto COM o aviso");

  for (const [item, reason] of refused) {
    const single = await service.listEligible(actor, event.id, { process_id: item.processId, offset: 0, limit: 50 });
    assert.equal(single.items[0]?.eligible, false, reason);
    assert.deepEqual(single.items[0]?.reasons, [reason]);
    assert.deepEqual(await rejection(service.addLots(actor, event.id, { process_ids: [item.processId] })), { status: 422, reason: "process_not_eligible" });
  }
  await service.addLots(actor, event.id, { classification: "CONSERVED", process_ids: [renajud.processId] });
});

// ── Anulação do cadastro ────────────────────────────────────────────────────────────────────────────────────────
test("RENAJUD-22: anular cadastro com Renajud ativo é recusado", async () => {
  const repo = new InMemoryImpoundRepository();
  const service = new ImpoundService(repo);
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["legacy_unit_manager"] as const, permissions: ROLE_PERMISSIONS.legacy_unit_manager };
  const seed = () => {
    const process = seededProcess(tenantId, { yardId: randomUUID() });
    repo.seedProcessForTests(process);
    return process.id;
  };
  const request = () => ({ reason: "Cadastro duplicado documentado", client_action_id: randomUUID() });

  const blocked = seed();
  await repo.createLegalRestriction(restriction(tenantId, blocked));
  const events = (await repo.listEvents(tenantId, blocked)).length;
  assert.deepEqual(await rejection(service.voidProcess(actor, blocked, request())), { status: 409, reason: "void_blocked_by_renajud" });
  assert.equal((await repo.findProcessById(tenantId, blocked))?.status, "ACTIVE_CUSTODY");
  assert.equal((await repo.listEvents(tenantId, blocked)).length, events);

  const ended = seed();
  await repo.createLegalRestriction(restriction(tenantId, ended, ENDED()));
  assert.equal((await service.voidProcess(actor, ended, request())).process.status, "CANCELLED");

  // Repetir o pedido de uma anulação já feita devolve a mesma resposta, mesmo com Renajud registrado depois.
  const done = seed();
  const repeated = request();
  const first = await service.voidProcess(actor, done, repeated);
  await repo.createLegalRestriction(restriction(tenantId, done));
  assert.equal((await service.voidProcess(actor, done, repeated)).voidAction.id, first.voidAction.id);
});

// ── Arnês HTTP em memória (copiado de tests/impound-exit-routes.test.ts) ────────────────────────────────────────
type SeedData = { readonly tenantA: Tenant; readonly adminA: User };
type ApiContext = { readonly baseUrl: string; readonly seed: SeedData };
type JsonResponse = { readonly status: number; readonly body: any };

const outcome = (response: JsonResponse) => ({ status: response.status, reason: response.body?.error?.reason });

async function withApi(callback: (context: ApiContext) => Promise<void>): Promise<void> {
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização Renajud A" });
  const adminA = core.createUser({ tenantId: tenantA.id, name: "Admin A", email: "renajud-admin-a@example.com", roles: ["tenant_admin"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  try {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    await callback({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seed: { tenantA, adminA } });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetAll();
  }
}

function authHeaders(seed: SeedData, permissions: readonly string[]): Record<string, string> {
  return { "x-tenant-id": seed.tenantA.id, "x-user-id": seed.adminA.id, "x-role": "tenant_admin", "x-permissions": permissions.join(",") };
}

function exitApi(baseUrl: string, seed: SeedData) {
  const headers = authHeaders(seed, ["impound:read", "impound:transition", "release:approve"]);
  return async (id: string, body: Record<string, unknown>) => requestJson(baseUrl, `/api/v1/impound-processes/${id}/exits`, {
    method: "POST", headers, body: {
      exit_at: new Date().toISOString(), reason: "Motivo de teste da rota",
      ...(await authorizedExit({ tenantId: seed.tenantA.id }, id, undefined, body.destination_type === "THEFT_REPORT" ? "POLICE_REPORT" : "WRITTEN_ORDER")),
      ...body,
    },
  });
}

async function requestJson(
  baseUrl: string,
  route: string,
  options: { readonly method: string; readonly headers: Record<string, string>; readonly body?: unknown },
): Promise<JsonResponse> {
  const response = await fetch(`${baseUrl}${route}`, {
    method: options.method,
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
