import { recipientForStart } from "./helpers/release-recipient-start.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { toImpoundProcessDetailDto, toImpoundProcessListDto } from "../src/modules/impound/impound.dto.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import type { ImpoundService } from "../src/modules/impound/impound.service.js";
import { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import {
  createMemoryReleaseService,
  getMemoryReleaseRepositoryForTests,
  resetReleaseRuntimeForTests,
} from "../src/modules/release/release.service.js";
import { resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { memoryVehicleTypeId, withVehicleType } from "./helpers/tipo-de-veiculo.js";

// -------------------------------------------------------------------------------------------------------------
// B-LEG-M01-04a — restrições legais e perfil operacional: domínio, serviço e DTO em memória. A contraprova de
// banco (CHECK, RLS FORCE, catálogo da migração, atomicidade real) mora em impound-legal-restrictions-db.test.ts
// e no drill. Nada aqui afirma "sem restrição": ausência de registro devolve vetor VAZIO (T-03).
// -------------------------------------------------------------------------------------------------------------

const READ_ONLY: ImpoundActorContext["permissions"] = ["impound:read"];
const MANAGER: ImpoundActorContext["permissions"] = ["impound:read", "impound:create", "impound:update", "impound:transition"];

function actor(tenantId = randomUUID(), permissions = MANAGER): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions };
}

function setup(): ImpoundService {
  resetImpoundRuntimeForTests();
  return createMemoryImpoundService();
}

const ENTRY = {
  vehicle_brand: "Fiat",
  owner_name: "Proprietario de teste",
  vehicle_model: "Uno",
  vehicle_color: "Prata",
  removal_document_number: "REM-2026-0001",
  yard_id: randomUUID(),
  origin_authority: "Autoridade Municipal",
  profile_id: randomUUID(),
};

async function makeProcess(service: ImpoundService, a: ImpoundActorContext, extra: Record<string, unknown> = {}): Promise<ImpoundProcess> {
  return service.create(a, withVehicleType(a, { ...ENTRY, profile_id: randomUUID(), yard_id: randomUUID(), vehicle_plate: "ABC1D23", ...extra }));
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
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function restrictionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "RENAJUD",
    reason: "Restrição registrada pelo órgão de trânsito",
    origin: "MANUAL",
    valid_from: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function isImpoundError(status: number, reason?: string) {
  return (error: unknown): boolean =>
    error instanceof ImpoundError && error.statusCode === status && (reason === undefined || error.reason === reason);
}

// ── T-01 · CRUD real: manager cria e encerra, read-only recebe 403, leitura confirma persistência ────────────
test("T-01: manager cria e encerra restrição; leitura confirma persistência; só-leitura recebe 403", async () => {
  const service = setup();
  const manager = actor();
  const process = await makeProcess(service, manager);

  const created = await service.createLegalRestriction(manager, process.id, restrictionBody({ case_number: "0001111-22.2026.8.26.0100" }));
  assert.equal(created.type, "RENAJUD");
  assert.equal(created.origin, "MANUAL");
  assert.equal(created.validTo, undefined);
  assert.equal(created.caseNumber, "0001111-22.2026.8.26.0100");
  assert.equal(created.tenantId, manager.tenantId);

  const readOnly = actor(manager.tenantId, READ_ONLY);
  await assert.rejects(
    () => service.createLegalRestriction(readOnly, process.id, restrictionBody()),
    isImpoundError(403, "legal_write_forbidden"),
  );
  await assert.rejects(
    () => service.updateLegalRestriction(readOnly, process.id, created.id, { reason: "Motivo trocado por quem só lê" }),
    isImpoundError(403, "legal_write_forbidden"),
  );
  await assert.rejects(
    () => service.updateOperationalProfile(readOnly, process.id, { removal_km: "1.000" }),
    isImpoundError(403, "profile_write_forbidden"),
  );

  // Leitura confirma a persistência (mesmo ator só-leitura).
  const listed = await service.listLegalRestrictions(readOnly, process.id);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.id, created.id);
  assert.equal(listed[0]?.reason, "Restrição registrada pelo órgão de trânsito");

  // Sem impound:read, nem a leitura passa (§1.7: o serviço é autoridade, não só o middleware).
  await assert.rejects(
    () => service.listLegalRestrictions(actor(manager.tenantId, []), process.id),
    isImpoundError(403, "legal_read_forbidden"),
  );

  // Encerramento = atualização com data e motivo (nunca delete físico).
  const closed = await service.updateLegalRestriction(manager, process.id, created.id, {
    valid_to: "2026-12-05T12:00:00.000Z",
    closure_reason: "Baixa comunicada pelo órgão",
  });
  assert.equal(closed.validTo?.toISOString(), "2026-12-05T12:00:00.000Z");
  assert.equal(closed.closureReason, "Baixa comunicada pelo órgão");
  assert.equal((await service.listLegalRestrictions(manager, process.id)).length, 1, "encerrar não apaga a linha");

  // Encerrar duas vezes é conflito (409), não sobrescrita silenciosa.
  await assert.rejects(
    () => service.updateLegalRestriction(manager, process.id, created.id, { valid_to: "2026-12-06T12:00:00.000Z", closure_reason: "Segunda baixa" }),
    isImpoundError(409, "restriction_closed"),
  );
});

// ── T-02 · duas restrições ativas = dois motivos textuais; encerrada some da linha e fica no dossiê ──────────
test("T-02: duas restrições ativas produzem dois motivos em texto; encerrada sai da lista e permanece no dossiê", async () => {
  const service = setup();
  const a = actor();
  const process = await makeProcess(service, a);
  const renajud = await service.createLegalRestriction(a, process.id, restrictionBody());
  await service.createLegalRestriction(a, process.id, restrictionBody({ type: "THEFT", reason: "Registro de furto/roubo no veículo" }));

  const row = async () => toImpoundProcessListDto(await service.list(a, {})).items.find((item) => item.id === process.id);
  const first = await row();
  assert.deepEqual(first?.restrictionAlerts?.map((alert) => alert.type), ["RENAJUD", "THEFT"], "as duas não se fundem");
  assert.ok(first?.restrictionAlerts?.every((alert) => typeof alert.reason === "string" && alert.reason.length > 0));
  assert.equal(first?.restrictionAlerts?.[0]?.typeLabel, "Renajud");
  assert.equal(first?.restrictionAlerts?.[1]?.typeLabel, "Furto/Roubo");

  await service.updateLegalRestriction(a, process.id, renajud.id, { valid_to: "2026-12-04T00:00:00.000Z", closure_reason: "Baixa do Renajud" });
  const after = await row();
  assert.deepEqual(after?.restrictionAlerts?.map((alert) => alert.type), ["THEFT"], "encerrada sai da linha");

  const dossier = toImpoundProcessDetailDto(await service.getDetail(a, process.id));
  assert.equal(dossier.legalRestrictions.length, 2, "encerrada permanece no dossiê");
  assert.ok(dossier.legalRestrictions.some((item) => item.type === "RENAJUD" && item.validTo !== null));
});

// ── T-03 · ausência de restrição não vira "sem restrição" nem falso sinal verde ─────────────────────────────
test("T-03: processo sem restrição devolve vetor vazio e nenhum texto de falso sinal verde", async () => {
  const service = setup();
  const a = actor();
  const process = await makeProcess(service, a);
  const dto = toImpoundProcessListDto(await service.list(a, {}));
  const row = dto.items.find((item) => item.id === process.id);
  assert.deepEqual(row?.restrictionAlerts, [], "ausência é vetor vazio, não rótulo");
  const serialized = JSON.stringify(dto).toLowerCase();
  assert.equal(serialized.includes("sem restri"), false, "a lista nunca afirma ausência de restrição");
  assert.equal(serialized.includes("nao consultad"), false);
  assert.equal(serialized.includes("não consultad"), false);
});

// ── T-04 · perfil operacional: km calculado e plataforma; valor declarado é somente leitura ─────────────────
test("T-04: perfil grava km e plataforma, recusa valor declarado e não substitui odômetro nem distância", async () => {
  const service = setup();
  const a = actor();
  const process = await makeProcess(service, a, { removal_distance_km: "77.000" });

  const profile = await service.updateOperationalProfile(a, process.id, {
    removal_km: "12.500",
    removal_platform_type: "Plataforma inclinada",
  });
  assert.equal(profile.removalKm, "12.500");
  assert.equal(profile.removalPlatformType, "Plataforma inclinada");
  assert.equal(profile.declaredVehicleValue, undefined);

  await assert.rejects(
    () => service.updateOperationalProfile(a, process.id, { declared_vehicle_value: "45000.00" }),
    isImpoundError(400, "declared_value_readonly"),
  );
  await assert.rejects(
    () => service.updateOperationalProfile(a, process.id, { declaredVehicleValue: "45000.00" }),
    isImpoundError(400, "declared_value_readonly"),
  );

  // Odômetro do veículo vive na VISTORIA e não é fonte do km da remoção (M10).
  await service.saveInspection(a, process.id, { odometer_km: "98765.4" });
  const detail = await service.getDetail(a, process.id);
  assert.equal(detail.operationalProfile?.removalKm, "12.500");
  assert.equal(detail.process.removalDistanceKm, "77.000", "a distância declarada na entrada não foi sobrescrita");
  const dto = toImpoundProcessDetailDto(detail);
  assert.equal(dto.operationalProfile?.removalKm, "12.500");
  // Sem a permissão, a chave nem existe na resposta: "não disponível" é diferente de "sem valor". Com ela, vem nula quando não há valor.
  assert.equal("declaredVehicleValue" in (dto.operationalProfile ?? {}), false);
  const withValue = toImpoundProcessDetailDto(detail, { canReadDeclaredVehicleValue: true });
  assert.equal(withValue.operationalProfile?.declaredVehicleValue, null);
});

// ── T-05 (camada app) · validação 400 antes do banco ───────────────────────────────────────────────────────
test("T-05: validação recusa intervalo invertido, km negativo, valor negativo e enum inválido", async () => {
  const service = setup();
  const a = actor();
  const process = await makeProcess(service, a);
  const created = await service.createLegalRestriction(a, process.id, restrictionBody({ valid_from: "2026-12-01T00:00:00.000Z" }));

  await assert.rejects(
    () => service.updateLegalRestriction(a, process.id, created.id, { valid_to: "2026-11-30T00:00:00.000Z", closure_reason: "Baixa retroativa" }),
    isImpoundError(400, "invalid_validity"),
  );
  await assert.rejects(() => service.createLegalRestriction(a, process.id, restrictionBody({ type: "BLOQUEIO" })), isImpoundError(400, "invalid_restriction_type"));
  await assert.rejects(() => service.createLegalRestriction(a, process.id, restrictionBody({ origin: "ORAL" })), isImpoundError(400, "invalid_restriction_origin"));
  await assert.rejects(() => service.createLegalRestriction(a, process.id, restrictionBody({ reason: "" })), isImpoundError(400, "invalid_reason"));
  await assert.rejects(() => service.createLegalRestriction(a, process.id, restrictionBody({ valid_from: "01/12/2026" })), isImpoundError(400, "invalid_valid_from"));
  await assert.rejects(() => service.updateOperationalProfile(a, process.id, { removal_km: "-1" }), isImpoundError(400, "invalid_removal_km"));
  await assert.rejects(() => service.updateOperationalProfile(a, process.id, { declared_vehicle_value: "-1" }), isImpoundError(400, "declared_value_readonly"));
  await assert.rejects(() => service.updateOperationalProfile(a, process.id, {}), isImpoundError(400, "invalid_body"));
  await assert.rejects(() => service.createLegalRestriction(a, process.id, restrictionBody({ valid_to: "2026-12-10T00:00:00.000Z" })), isImpoundError(400, "invalid_valid_to"));
  await assert.rejects(() => service.createLegalRestriction(a, process.id, restrictionBody({ legacy_block_code: "VB-9" })), isImpoundError(400, "invalid_legacy_block_code"));
  assert.equal((await service.listLegalRestrictions(a, process.id)).length, 1, "nenhuma tentativa inválida gravou");
});

// ── T-06 (memória) · três organizações isoladas em lista, ficha, GET/PATCH/POST e body forjado ──────────────
test("T-06: três tenants isolados; referência alheia é 404 e body forjado não muda o tenant", async () => {
  const service = setup();
  const [a, b, c] = [actor(), actor(), actor()];
  const pa = await makeProcess(service, a, { vehicle_plate: "AAA0001" });
  const pb = await makeProcess(service, b, { vehicle_plate: "BBB0002" });
  const pc = await makeProcess(service, c, { vehicle_plate: "CCC0003" });
  const ra = await service.createLegalRestriction(a, pa.id, restrictionBody({ reason: "Motivo da organização A" }));
  await service.createLegalRestriction(b, pb.id, restrictionBody({ type: "THEFT", reason: "Motivo da organização B" }));
  await service.createLegalRestriction(c, pc.id, restrictionBody({ type: "BLOCK", reason: "Motivo da organização C" }));

  for (const [own, ownProcess, other, otherProcess] of [
    [a, pa, b, pb],
    [b, pb, c, pc],
    [c, pc, a, pa],
  ] as const) {
    const list = toImpoundProcessListDto(await service.list(own, {}));
    assert.equal(list.items.length, 1, "a lista só enxerga a própria organização");
    assert.equal(list.items[0]?.id, ownProcess.id);
    assert.equal(list.items[0]?.restrictionAlerts?.length, 1);

    await assert.rejects(() => service.getDetail(own, otherProcess.id), isImpoundError(404, "not_found"));
    await assert.rejects(() => service.listLegalRestrictions(own, otherProcess.id), isImpoundError(404, "not_found"));
    await assert.rejects(() => service.createLegalRestriction(own, otherProcess.id, restrictionBody()), isImpoundError(404, "not_found"));
    await assert.rejects(() => service.updateOperationalProfile(own, otherProcess.id, { removal_km: "1.000" }), isImpoundError(404, "not_found"));
    void other;
  }

  // Restrição de outra organização não é alcançável nem pelo PATCH direto (404, nunca 403: não vaza existência).
  const rb = await service.listLegalRestrictions(b, pb.id);
  await assert.rejects(
    () => service.updateLegalRestriction(a, pa.id, rb[0]!.id, { reason: "Escrita cruzada" }),
    isImpoundError(404, "restriction_not_found"),
  );

  // Body forjado: tenant_id no payload é ignorado em favor da claim.
  const forged = await service.createLegalRestriction(a, pa.id, restrictionBody({ tenant_id: b.tenantId, tenantId: c.tenantId }));
  assert.equal(forged.tenantId, a.tenantId);
  assert.equal((await service.listLegalRestrictions(b, pb.id)).every((item) => item.id !== forged.id), true);
  assert.equal((await service.listLegalRestrictions(a, pa.id)).length, 2);
  void ra;
});

// ── T-21 · origem externa não é fabricável pelo cliente (rota, serviço e alias) ────────────────────────────
test("T-21: origin=EXTERNAL_LOOKUP é recusada no POST e no PATCH, com e sem HTTP", async () => {
  const service = setup();
  const a = actor();
  const process = await makeProcess(service, a);

  await assert.rejects(
    () => service.createLegalRestriction(a, process.id, restrictionBody({ origin: "EXTERNAL_LOOKUP" })),
    isImpoundError(400, "invalid_restriction_origin"),
  );
  const created = await service.createLegalRestriction(a, process.id, restrictionBody());
  await assert.rejects(
    () => service.updateLegalRestriction(a, process.id, created.id, { origin: "EXTERNAL_LOOKUP" }),
    isImpoundError(400, "invalid_origin"),
  );
  await assert.rejects(
    () => service.updateLegalRestriction(a, process.id, created.id, { reason: "Motivo válido", origin: "EXTERNAL_LOOKUP" }),
    isImpoundError(400, "invalid_origin"),
  );
  const after = await service.listLegalRestrictions(a, process.id);
  assert.equal(after.length, 1);
  assert.equal(after[0]?.origin, "MANUAL", "o estado não mudou");
});

// ── T-23 · restrição é ALERTA: nada de status, FSM ou liberação (P-D6 = A) ─────────────────────────────────
test("T-23: criar e encerrar restrição não muda status, eventos nem a trava existente do JUDICIAL_HOLD", async () => {
  const service = setup();
  const a = actor();
  const process = await makeProcess(service, a);
  await service.transition(a, process.id, { to: "RECEPTION" });
  const before = await service.get(a, process.id);
  const eventsBefore = (await service.listEvents(a, process.id)).map((event) => [event.type, event.hash]);

  const created = await service.createLegalRestriction(a, process.id, restrictionBody({ type: "BLOCK" }));
  await service.updateOperationalProfile(a, process.id, { removal_km: "3.000" });
  await service.updateLegalRestriction(a, process.id, created.id, { valid_to: "2026-12-09T00:00:00.000Z", closure_reason: "Baixa" });

  const after = await service.get(a, process.id);
  assert.equal(after.status, before.status, "status intacto");
  assert.equal(after.enteredAt?.toISOString(), before.enteredAt?.toISOString());
  assert.equal(after.frozenAt, before.frozenAt);
  assert.deepEqual(
    (await service.listEvents(a, process.id)).map((event) => [event.type, event.hash]),
    eventsBefore,
    "nenhum evento novo na cadeia de custódia",
  );

  // JUDICIAL_HOLD continua sendo a única trava: entra e não tem aresta direta de liberação. O processo é
  // semeado já em ACTIVE_CUSTODY (a aresta RECEPTION→ACTIVE_CUSTODY exige vistoria completa, fora deste aceite).
  const held = seededProcess(a.tenantId, { status: "ACTIVE_CUSTODY", vehiclePlate: "JJJ0009" });
  getMemoryImpoundRepositoryForTests().seedProcessForTests(held);
  await service.transition(a, held.id, { to: "JUDICIAL_HOLD", reason: "Ordem judicial" });
  await service.createLegalRestriction(a, held.id, restrictionBody({ type: "JUDICIAL_CASE" }));
  await assert.rejects(() => service.transition(a, held.id, { to: "RELEASED" }), (error: unknown) => error instanceof ImpoundError && error.statusCode === 409);
  assert.equal((await service.get(a, held.id)).status, "JUDICIAL_HOLD");
});

// ── T-12 · documento de remoção do M01-03 sem duplicação no dossiê ─────────────────────────────────────────
test("T-12: dossiê mostra o documento de remoção uma única vez e restrição não o altera", async () => {
  const service = setup();
  const a = actor();
  const process = await makeProcess(service, a, { removal_document_number: "REM-2026-7777" });
  const read = async () => toImpoundProcessDetailDto(await service.getDetail(a, process.id));

  const before = await read();
  assert.equal(before.removalDocumentNumber, "REM-2026-7777");
  const keys = Object.keys(before).filter((key) => key.toLowerCase().includes("removaldocument"));
  assert.deepEqual(keys, ["removalDocumentNumber"], "nenhum campo duplicado de documento de remoção");

  const created = await service.createLegalRestriction(a, process.id, restrictionBody());
  await service.updateLegalRestriction(a, process.id, created.id, { reason: "Motivo corrigido" });
  const after = await read();
  assert.equal(after.removalDocumentNumber, "REM-2026-7777");
  assert.deepEqual(Object.keys(after), Object.keys(before), "o dossiê só ganhou o que o bloco acrescenta");
  assert.equal(after.legalRestrictions[0]?.reason, "Motivo corrigido");
});

// ── T-25 (memória) · filtro por restrição ativa: elegíveis, total e linha única ────────────────────────────
test("T-25: filtro por tipo ativo devolve só os elegíveis, sem duplicar linha e com total correto", async () => {
  const service = setup();
  const a = actor();
  const b = actor();
  const withTwo = await makeProcess(service, a, { vehicle_plate: "AAA0001" });
  const withTheft = await makeProcess(service, a, { vehicle_plate: "AAA0002" });
  const clean = await makeProcess(service, a, { vehicle_plate: "AAA0003" });
  const otherTenant = await makeProcess(service, b, { vehicle_plate: "BBB0001" });

  await service.createLegalRestriction(a, withTwo.id, restrictionBody({ type: "RENAJUD" }));
  await service.createLegalRestriction(a, withTwo.id, restrictionBody({ type: "THEFT" }));
  const theft = await service.createLegalRestriction(a, withTheft.id, restrictionBody({ type: "THEFT" }));
  await service.createLegalRestriction(b, otherTenant.id, restrictionBody({ type: "THEFT" }));

  const renajud = toImpoundProcessListDto(await service.list(a, { restriction_type: "RENAJUD" }));
  assert.equal(renajud.pagination.total, 1);
  assert.deepEqual(renajud.items.map((item) => item.id), [withTwo.id], "duas restrições ativas não duplicam a linha");

  const thefts = toImpoundProcessListDto(await service.list(a, { restriction_type: "THEFT" }));
  assert.equal(thefts.pagination.total, 2, "só os processos da organização A");
  assert.deepEqual(thefts.items.map((item) => item.id).sort(), [withTwo.id, withTheft.id].sort());

  // Encerrada não qualifica.
  await service.updateLegalRestriction(a, withTheft.id, theft.id, { valid_to: "2026-12-05T00:00:00.000Z", closure_reason: "Baixa" });
  const afterClosure = toImpoundProcessListDto(await service.list(a, { restriction_type: "THEFT" }));
  assert.equal(afterClosure.pagination.total, 1);
  assert.deepEqual(afterClosure.items.map((item) => item.id), [withTwo.id]);

  // Sem filtro, tudo volta; processo limpo tem vetor vazio (nunca "sem restrição").
  const all = toImpoundProcessListDto(await service.list(a, {}));
  assert.equal(all.pagination.total, 3);
  assert.deepEqual(all.items.find((item) => item.id === clean.id)?.restrictionAlerts, []);
  await assert.rejects(() => service.list(a, { restriction_type: "INEXISTENTE" }), isImpoundError(400, "invalid_restriction_type"));
});

// ── T-24 (memória) · caseNumber só na ficha autorizada ─────────────────────────────────────────────────────
test("T-24: caseNumber aparece na ficha para quem lê e nunca na lista", async () => {
  const service = setup();
  const manager = actor();
  const process = await makeProcess(service, manager);
  const caseNumber = "0001111-22.2026.8.26.0100";
  await service.createLegalRestriction(manager, process.id, restrictionBody({ type: "JUDICIAL_CASE", case_number: caseNumber }));

  const readOnly = actor(manager.tenantId, READ_ONLY);
  const dossier = toImpoundProcessDetailDto(await service.getDetail(readOnly, process.id));
  assert.equal(dossier.legalRestrictions[0]?.caseNumber, caseNumber, "ator só-leitura autorizado lê o número na ficha");

  const list = JSON.stringify(toImpoundProcessListDto(await service.list(readOnly, {})));
  assert.equal(list.includes(caseNumber), false, "a lista nunca carrega o número do processo");
  assert.equal(list.includes("0001111"), false);

  await assert.rejects(() => service.getDetail(actor(manager.tenantId, []), process.id), isImpoundError(403, "legal_read_forbidden"));
});
// ── Rotas reais (app em memória): portão de permissão, isolamento e superfície de dado ──────────────────────
type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly adminA: User;
  readonly readOnlyA: User;
  readonly adminB: User;
};

async function withApi(run: (context: { baseUrl: string; seed: SeedData }) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetImpoundRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização A" });
  const tenantB = core.createTenant({ name: "Organização B" });
  const seed: SeedData = {
    tenantA,
    tenantB,
    adminA: core.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.com", roles: ["manager"] }),
    readOnlyA: core.createUser({ tenantId: tenantA.id, name: "Auditor A", email: "auditor-a@example.com", roles: ["auditor"] }),
    adminB: core.createUser({ tenantId: tenantB.id, name: "Gestor B", email: "gestor-b@example.com", roles: ["manager"] }),
  };
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await baseUrlOf(server);
  try {
    await run({ baseUrl, seed });
  } finally {
    await closeServer(server);
    resetImpoundRuntimeForTests();
  }
}

function authHeaders(tenant: Tenant, user: User, role: string, permissions: readonly string[]): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role, "x-permissions": permissions.join(",") };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : null, text };
}

function baseUrlOf(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.once("listening", () => {
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

const WRITE = ["impound:read", "impound:create", "impound:update", "impound:transition"];

async function createProcess(baseUrl: string, headers: Record<string, string>, plate = "ABC1D23"): Promise<string> {
  const response = await requestJson(baseUrl, "/api/v1/impound-processes", {
    method: "POST",
    headers,
    body: {
      vehicle_type_id: memoryVehicleTypeId(headers["x-tenant-id"]!),
      profile_id: randomUUID(),
      origin_authority: "Autoridade Municipal",
      vehicle_plate: plate,
      vehicle_brand: "Fiat",
      owner_name: "Proprietario de teste",
      vehicle_model: "Uno",
      vehicle_color: "Prata",
      removal_document_number: "REM-2026-0001",
      yard_id: randomUUID(),
    },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data.id as string;
}

test("T-01 (rota): as quatro rotas novas têm o portão certo e o fluxo feliz responde no envelope existente", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const write = authHeaders(seed.tenantA, seed.adminA, "manager", WRITE);
    const processId = await createProcess(baseUrl, write);

    // Sem impound:read, nem a leitura passa; sem impound:update, nenhuma escrita passa (403 permission_required).
    const noRead = authHeaders(seed.tenantA, seed.adminA, "manager", ["release:process"]);
    const readOnly = authHeaders(seed.tenantA, seed.readOnlyA, "auditor", ["impound:read"]);
    assert.equal((await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, { headers: noRead })).status, 403);
    assert.equal((await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/operational-profile`, { method: "PATCH", headers: noRead, body: { removal_km: "1.000" } })).status, 403);
    const postSemUpdate = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, {
      method: "POST", headers: readOnly, body: restrictionBody(),
    });
    assert.equal(postSemUpdate.status, 403);
    assert.equal(postSemUpdate.body.error.reason, "permission_required");
    assert.equal((await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions/${randomUUID()}`, { method: "PATCH", headers: readOnly, body: { reason: "Novo motivo" } })).status, 403);

    // Fluxo feliz.
    const created = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, {
      method: "POST", headers: write, body: restrictionBody({ case_number: "0001111-22.2026.8.26.0100" }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.type, "RENAJUD");
    assert.equal(created.body.data.caseNumber, "0001111-22.2026.8.26.0100");
    assert.equal(created.body.data.tenantId, undefined, "tenant nunca é exposto (§2.8)");

    const listed = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, { headers: readOnly });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.items.length, 1);

    const closed = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions/${created.body.data.id}`, {
      method: "PATCH", headers: write, body: { valid_to: "2026-12-20T00:00:00.000Z", closure_reason: "Baixa do órgão" },
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.data.validTo, "2026-12-20T00:00:00.000Z");

    const again = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions/${created.body.data.id}`, {
      method: "PATCH", headers: write, body: { valid_to: "2026-12-21T00:00:00.000Z", closure_reason: "Segunda baixa" },
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.reason, "restriction_closed");

    const profile = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/operational-profile`, {
      method: "PATCH", headers: write, body: { removal_km: "18.400", removal_platform_type: "Plataforma" },
    });
    assert.equal(profile.status, 200);
    assert.equal(profile.body.data.removalKm, "18.400");

    const dossier = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}`, { headers: readOnly });
    assert.equal(dossier.status, 200);
    assert.equal(dossier.body.data.legalRestrictions.length, 1);
    assert.equal(dossier.body.data.operationalProfile.removalPlatformType, "Plataforma");
    assert.equal(dossier.body.data.removalDocumentNumber, "REM-2026-0001", "documento de remoção do M01-03 preservado");
  });
});

test("T-06 (rota): organização B não lê nem escreve o processo da A e o tenant do body é ignorado", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const headersA = authHeaders(seed.tenantA, seed.adminA, "manager", WRITE);
    const headersB = authHeaders(seed.tenantB, seed.adminB, "manager", WRITE);
    const processId = await createProcess(baseUrl, headersA);

    const restriction = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, {
      method: "POST", headers: headersA, body: restrictionBody(),
    });
    assert.equal(restriction.status, 201);

    const getB = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, { headers: headersB });
    assert.equal(getB.status, 404, "leitura cross-tenant não vaza existência");
    assert.equal((await requestJson(baseUrl, `/api/v1/impound-processes/${processId}`, { headers: headersB })).status, 404);
    const postB = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, {
      method: "POST", headers: headersB, body: restrictionBody({ type: "THEFT" }),
    });
    assert.equal(postB.status, 404);
    assert.equal((await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/operational-profile`, { method: "PATCH", headers: headersB, body: { removal_km: "9.000" } })).status, 404);
    assert.equal((await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions/${restriction.body.data.id}`, { method: "PATCH", headers: headersB, body: { reason: "Escrita cruzada" } })).status, 404);

    // tenant forjado no body: vale a claim do ator autenticado.
    const forged = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, {
      method: "POST", headers: headersA, body: restrictionBody({ type: "BLOCK", tenant_id: seed.tenantB.id }),
    });
    assert.equal(forged.status, 201);
    assert.equal(forged.body.data.tenantId, undefined);
    const listB = await requestJson(baseUrl, "/api/v1/impound-processes", { headers: headersB });
    assert.equal(listB.status, 200);
    assert.equal(listB.body.pagination.total, 0, "nada foi gravado na organização B");
    const listA = await requestJson(baseUrl, "/api/v1/impound-processes", { headers: headersA });
    assert.equal(listA.body.pagination.total, 1);
    assert.equal(listA.body.items[0].restrictionAlerts.length, 2);
  });
});

test("T-11/T-24 (rota): caseNumber só no dossiê; lista, log e erro não ecoam número nem motivo livre", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const write = authHeaders(seed.tenantA, seed.adminA, "manager", WRITE);
    const readOnly = authHeaders(seed.tenantA, seed.readOnlyA, "auditor", ["impound:read"]);
    const processId = await createProcess(baseUrl, write);
    const caseNumber = "9999999-88.2026.9.99.9999";
    const reason = "Motivo livre e sensível da restrição judicial";
    await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, {
      method: "POST", headers: write, body: restrictionBody({ type: "JUDICIAL_CASE", case_number: caseNumber, reason }),
    });

    const dossier = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}`, { headers: readOnly });
    assert.equal(dossier.body.data.legalRestrictions[0].caseNumber, caseNumber, "ficha autorizada lê o número");

    const list = await requestJson(baseUrl, "/api/v1/impound-processes", { headers: readOnly });
    assert.equal(list.text.includes(caseNumber), false, "a lista nunca carrega o número do processo");
    assert.equal(list.text.includes("9999999"), false);
    assert.deepEqual(list.body.items[0].restrictionAlerts.map((alert: any) => alert.type), ["JUDICIAL_CASE"]);
    assert.equal(list.body.items[0].restrictionAlerts[0].reason, reason, "o motivo em texto é o dado público da lista");
    assert.equal("caseNumber" in list.body.items[0], false);

    // Erro de validação não ecoa o número nem o motivo enviados.
    const invalid = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}/legal-restrictions`, {
      method: "POST", headers: write, body: restrictionBody({ type: "INEXISTENTE", case_number: caseNumber, reason }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.text.includes(caseNumber), false);
    assert.equal(invalid.text.includes(reason), false);

    // Erro cross-tenant também não ecoa nada do processo.
    const headersB = authHeaders(seed.tenantB, seed.adminB, "manager", WRITE);
    const cross = await requestJson(baseUrl, `/api/v1/impound-processes/${processId}`, { headers: headersB });
    assert.equal(cross.status, 404);
    assert.equal(cross.text.includes(caseNumber), false);
    assert.equal(cross.text.includes(reason), false);
    assert.equal(cross.text.includes(seed.tenantA.id), false, "tenant externo nunca aparece em resposta");
  });
});

test("T-25 (rota): filtro por restrição ativa pela rota real, com total coerente", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const write = authHeaders(seed.tenantA, seed.adminA, "manager", WRITE);
    const first = await createProcess(baseUrl, write, "AAA0001");
    const second = await createProcess(baseUrl, write, "AAA0002");
    await requestJson(baseUrl, `/api/v1/impound-processes/${first}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "RENAJUD" }) });
    const theft = await requestJson(baseUrl, `/api/v1/impound-processes/${second}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "THEFT" }) });

    const renajud = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=RENAJUD", { headers: write });
    assert.equal(renajud.status, 200);
    assert.equal(renajud.body.pagination.total, 1);
    assert.deepEqual(renajud.body.items.map((item: any) => item.id), [first]);

    const invalid = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=FORA", { headers: write });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.reason, "invalid_restriction_type");

    await requestJson(baseUrl, `/api/v1/impound-processes/${second}/legal-restrictions/${theft.body.data.id}`, {
      method: "PATCH", headers: write, body: { valid_to: "2026-12-10T00:00:00.000Z", closure_reason: "Baixa" },
    });
    const afterClosure = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=THEFT", { headers: write });
    assert.equal(afterClosure.body.pagination.total, 0, "restrição encerrada não qualifica");
  });
});
// ── T-26-A · P-D6 = A (D-DONO-0512-P-D6-RESTRICAO-SO-ALERTA): restrição é ALERTA, não trava — salvo o RENAJUD ──
async function makeReleasable(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const now = new Date();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: now,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: now, actorId: undefined },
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
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    dailyServiceCatalogId: randomUUID(),
  });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(tenantId, profileId, []);
  return process.id;
}

// Só o RENAJUD saiu da regra "restrição é alerta" (decisoes-dono.md:2411, "Bloquear, exceto leiloado").
test("T-26-A: só o Renajud trava a liberação; as outras restrições seguem alerta e JUDICIAL_HOLD continua bloqueado", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetReleaseRuntimeForTests();
  resetTariffRuntimeForTests();
  resetPriceTableRuntimeForTests();
  const service = createMemoryImpoundService();
  const release = createMemoryReleaseService();
  const tenantId = randomUUID();
  const releaseActor = { tenantId, userId: randomUUID() };
  const a = actor(tenantId, [...MANAGER, "release:process", "release:approve"]);

  const restricted = await makeReleasable(tenantId);
  const control = await makeReleasable(tenantId);
  for (const type of ["THEFT", "BLOCK", "FINANCING", "JUDICIAL_CASE"] as const) {
    await service.createLegalRestriction(a, restricted, restrictionBody({ type }));
  }
  const row = toImpoundProcessListDto(await service.list(a, {})).items.find((item) => item.id === restricted);
  assert.equal(row?.restrictionAlerts?.length, 4, "as quatro restrições ativas aparecem como alerta em texto");

  // Mesma aresta autorizada de antes: start funciona com restrição ativa (M22-A mata este teste).
  const started = await release.start(releaseActor, restricted, recipientForStart);
  assert.equal(started.release.processId, restricted);
  assert.equal((await service.get(a, restricted)).status, "RELEASE_IN_PROGRESS");

  const controlStarted = await release.start(releaseActor, control, recipientForStart);
  assert.equal(controlStarted.release.status, started.release.status, "comportamento idêntico ao processo sem restrição");
  assert.equal((await service.get(a, control)).status, "RELEASE_IN_PROGRESS");

  // Renajud ativo trava, inclusive com fim marcado para o futuro; encerrado ou ainda não iniciado, não.
  const day = 24 * 3_600_000;
  const at = (days: number) => new Date(Date.now() + days * day);
  const renajudCases = [
    { label: "ativo", from: at(-1), to: undefined, blocks: true },
    { label: "ativo com fim futuro", from: at(-1), to: at(1), blocks: true },
    { label: "encerrado", from: at(-3), to: at(-1), blocks: false },
    { label: "ainda não iniciado", from: at(1), to: undefined, blocks: false },
  ];
  for (const { label, from, to, blocks } of renajudCases) {
    const processId = await makeReleasable(tenantId);
    await getMemoryImpoundRepositoryForTests().createLegalRestriction({
      tenantId, processId, type: "RENAJUD", reason: "Restrição de trânsito", origin: "MANUAL", validFrom: from,
      ...(to ? { validTo: to, closureReason: "Baixa" } : {}), createdBy: releaseActor.userId,
    } as Parameters<ReturnType<typeof getMemoryImpoundRepositoryForTests>["createLegalRestriction"]>[0]);
    const outcome = await release.start(releaseActor, processId, recipientForStart).then(() => "abriu", (error: { reason?: string }) => error.reason);
    assert.equal(outcome, blocks ? "release_renajud_active" : "abriu", `Renajud ${label}`);
    assert.equal((await service.get(a, processId)).status, blocks ? "ACTIVE_CUSTODY" : "RELEASE_IN_PROGRESS", `Renajud ${label}`);
  }

  // JUDICIAL_HOLD permanece sem aresta de liberação — a restrição não cria nem remove trava.
  const held = seededProcess(tenantId, { status: "JUDICIAL_HOLD" });
  getMemoryImpoundRepositoryForTests().seedProcessForTests(held);
  await service.createLegalRestriction(a, held.id, restrictionBody({ type: "JUDICIAL_CASE" }));
  await assert.rejects(
    () => release.start(releaseActor, held.id, recipientForStart),
    (error: unknown) => error instanceof Error && /transition|guard/i.test(error.message + JSON.stringify(error)),
  );
  assert.equal((await service.get(a, held.id)).status, "JUDICIAL_HOLD");
});
test("T-AC-771 · as quatro operações do processo pertencem à tela do dossiê", async () => {
  const { screensForOperation } = await import("../src/modules/navigation/screen-access.registry.js");
  const process = "/api/v1/impound-processes/:processId";
  for (const [method, suffix] of [
    ["GET", "/legal-restrictions"],
    ["POST", "/legal-restrictions"],
    ["PATCH", "/legal-restrictions/:restrictionId"],
    ["PATCH", "/operational-profile"],
  ] as const) {
    assert.deepEqual(
      screensForOperation(method, process + suffix, { routeTemplate: true }).map(({ id }) => id),
      ["patios.processDetail"],
    );
  }
});
