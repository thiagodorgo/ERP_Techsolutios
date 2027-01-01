import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { getMemoryAttachmentRepositoryForTests, resetAttachmentRuntimeForTests } from "../src/modules/attachments/attachment.service.js";
import { configureAttachmentScannerForTests, resetAttachmentScannerForTests } from "../src/modules/attachments/attachment.storage.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { FakeEvidenceScanner } from "../src/modules/evidence/evidence-storage.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import {
  buildInspectionReview,
  buildInspectionReviewRow,
  parseInspectionReviewQuery,
  type InspectionReviewFacts,
} from "../src/modules/impound/impound.inspection-review.js";
import { PHOTO_SET_CODES, type PhotoPosition } from "../src/modules/impound/impound.intake.types.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";

// B-LEG-M02-09 — fila de conferência de vistorias e fotos (Análise de Veículos em Pátio, modo F do velho).
// Prova: contagem pelo metadado armazenado (só `stored`), vistoria completa pelo predicado I3, documento de remoção
// pelo anexo T.R.V., filtros dos indicadores, ordenação "pendentes primeiro", isolamento por organização, 403 sem
// impound:read, permissão de TELA para os perfis do legado, e nenhum dado interno no corpo (§2.8).

const REQUIRED = [...PHOTO_SET_CODES];

function inYard(tenantId: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date("2026-12-01T12:00:00.000Z");
  return {
    id: randomUUID(),
    tenantId,
    vehiclePlate: "TST0A00",
    vehicleBrand: "Marca",
    vehicleModel: "Modelo",
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    enteredAt: now,
    originAuthority: "Autoridade de teste",
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function completeInspection(tenantId: string, processId: string) {
  const at = new Date("2026-12-01T12:30:00.000Z");
  return {
    id: randomUUID(),
    tenantId,
    processId,
    inspectedAt: at,
    bodyworkState: "Sem avarias",
    paintState: "Original",
    tiresState: "Bom",
    internalObjects: "nenhum",
    missingEquipment: "nenhum",
    signatureStatus: "ABSENT" as const,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
  };
}

function facts(p: ImpoundProcess, sets: readonly string[], options: { complete?: boolean; trv?: boolean; exit?: number } = {}): InspectionReviewFacts {
  return {
    processId: p.id,
    ...(options.complete === false ? {} : { inspection: completeInspection(p.tenantId, p.id) }),
    photos: [
      ...sets.map((position) => ({ stage: "ENTRY", position })),
      ...Array.from({ length: options.exit ?? 0 }, (_, index) => ({ stage: "EXIT", position: `PHOTO_0${index + 1}` })),
    ],
    profileRequiredSets: null,
    hasRemovalDocument: options.trv ?? true,
  };
}

test("linha: conta só os conjuntos obrigatórios presentes, aponta o que falta e usa o predicado I3", () => {
  const p = inYard("t1");
  const missingRear = REQUIRED.filter((code) => code !== "REAR");
  const row = buildInspectionReviewRow(p, facts(p, [...missingRear, "ADDITIONAL_01"], { exit: 2 }));
  assert.equal(row.entryPhotos.stored, 11, "10 obrigatórias + 1 adicional enviadas");
  assert.equal(row.entryPhotos.presentSets.length, 10);
  assert.deepEqual(row.entryPhotos.missingSets, ["REAR"]);
  assert.equal(row.exitPhotos.stored, 2);
  assert.equal(row.intakeComplete, false, "falta a traseira: vistoria incompleta mesmo com conclusão marcada");
  assert.equal(row.inspectionState, "pending");
  assert.equal(row.complete, false);

  const full = buildInspectionReviewRow(p, facts(p, REQUIRED));
  assert.equal(full.intakeComplete, true);
  assert.equal(full.complete, true);

  const withoutTrv = buildInspectionReviewRow(p, facts(p, REQUIRED, { trv: false }));
  assert.equal(withoutTrv.intakeComplete, true);
  assert.equal(withoutTrv.complete, false, "completo exige o documento de remoção anexado");

  const noInspection = buildInspectionReviewRow(p, facts(p, [], { complete: false }));
  assert.equal(noInspection.inspectionState, "missing");
  assert.equal(noInspection.entryPhotos.stored, 0);
});

test("linha: o perfil com conjuntos próprios manda nos obrigatórios", () => {
  const p = inYard("t1");
  const row = buildInspectionReviewRow(p, { ...facts(p, ["FRONT", "REAR"]), profileRequiredSets: ["FRONT", "REAR"] });
  assert.equal(row.entryPhotos.requiredSets.length, 2);
  assert.deepEqual(row.entryPhotos.missingSets, []);
  assert.equal(row.complete, true);
});

test("resposta: resumo antes do filtro do indicador, recorte por pátio e pendentes primeiro", () => {
  const yardA = randomUUID();
  const yardB = randomUUID();
  const older = inYard("t1", { yardId: yardA, enteredAt: new Date("2026-11-01T00:00:00.000Z") });
  const newer = inYard("t1", { yardId: yardA, enteredAt: new Date("2026-11-20T00:00:00.000Z") });
  const done = inYard("t1", { yardId: yardB });
  const bare = inYard("t1", { yardId: yardB });
  const universe = [done, newer, older, bare];
  const allFacts = [
    { ...facts(done, REQUIRED), yardName: "Pátio B" },
    { ...facts(newer, REQUIRED.filter((code) => code !== "REAR")), yardName: "Pátio A" },
    { ...facts(older, REQUIRED.filter((code) => code !== "REAR")), yardName: "Pátio A" },
    { ...facts(bare, [], { complete: false, trv: false }), yardName: "Pátio B" },
  ];
  const all = buildInspectionReview(universe, allFacts, parseInspectionReviewQuery({}), false, new Date());
  assert.deepEqual(all.summary, { total: 4, withoutEntryPhotos: 1, inspectionIncomplete: 3, withoutRemovalDocument: 1, complete: 1 });
  assert.deepEqual(all.items.map((row) => row.process.id), [bare.id, older.id, newer.id, done.id], "mais pendência primeiro; empate pela entrada mais antiga; completos no fim");
  assert.deepEqual(all.byYard.map((slice) => [slice.yardName, slice.total, slice.complete]), [["Pátio A", 2, 0], ["Pátio B", 2, 1]]);

  const incomplete = buildInspectionReview(universe, allFacts, parseInspectionReviewQuery({ filter: "inspection_incomplete" }), false, new Date());
  assert.equal(incomplete.total, 3);
  assert.deepEqual(incomplete.summary, all.summary, "clicar no indicador não muda os números dos indicadores");

  const onlyB = buildInspectionReview(universe, allFacts, parseInspectionReviewQuery({ yard_id: yardB }), false, new Date());
  assert.equal(onlyB.summary.total, 2);
  assert.equal(onlyB.byYard.length, 2, "a proporção por pátio continua mostrando todos os pátios");

  const byPlate = buildInspectionReview(universe, allFacts, parseInspectionReviewQuery({ sort_by: "entry_photos", sort_dir: "desc", limit: "2" }), false, new Date());
  assert.equal(byPlate.items.length, 2);
  assert.equal(byPlate.items[0]!.entryPhotos.stored, 11);
  assert.equal(byPlate.total, 4);
});

test("consulta: filtro, ordenação e limite fora da lista são 400", () => {
  for (const raw of [{ filter: "qualquer" }, { sort_by: "tenant_id" }, { limit: "0" }, { limit: "1001" }, { yard_id: "nao-e-uuid" }]) {
    assert.throws(() => parseInspectionReviewQuery(raw), (error: unknown) => error instanceof ImpoundError && error.statusCode === 400, JSON.stringify(raw));
  }
});

// ── HTTP: a API real em memória ──────────────────────────────────────────────────────────────────────────────

type Seed = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly managerA: User;
  readonly managerB: User;
  readonly financeA: User;
  readonly yardA: { id: string; name: string };
  readonly missingRear: readonly string[];
};

function headers(tenant: Tenant, user: User, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role };
}

async function seedVehicle(
  tenantId: string,
  yardId: string,
  plate: string,
  sets: readonly PhotoPosition[],
  options: { readonly status?: ImpoundStatus; readonly complete?: boolean; readonly trv?: boolean; readonly exit?: number; readonly invalidated?: PhotoPosition } = {},
): Promise<ImpoundProcess> {
  const repository = getMemoryImpoundRepositoryForTests();
  const vehicle = inYard(tenantId, { yardId, vehiclePlate: plate, status: options.status ?? "ACTIVE_CUSTODY" });
  repository.seedProcessForTests(vehicle);
  await repository.upsertInspection({
    tenantId,
    processId: vehicle.id,
    inspectedAt: new Date("2026-12-01T12:30:00.000Z"),
    bodyworkState: "Sem avarias",
    paintState: "Original",
    tiresState: "Bom",
    internalObjects: "nenhum",
    missingEquipment: "nenhum",
    signatureStatus: "ABSENT",
  });
  const inspection = await repository.findInspectionByProcess(tenantId, vehicle.id);
  assert.ok(inspection);
  const add = (stage: "ENTRY" | "EXIT", position: PhotoPosition) =>
    repository.addInspectionPhoto({
      tenantId,
      processId: vehicle.id,
      inspectionId: inspection.id,
      stage,
      position,
      fileUrl: "local://fixture",
      actorId: randomUUID(),
      occurredAt: new Date(),
    });
  for (const position of sets) await add("ENTRY", position);
  for (let index = 0; index < (options.exit ?? 0); index += 1) await add("EXIT", `PHOTO_0${index + 1}` as PhotoPosition);
  if (options.invalidated) {
    const { photo } = await add("ENTRY", options.invalidated);
    await repository.invalidateInspectionPhoto({
      tenantId,
      processId: vehicle.id,
      inspectionId: inspection.id,
      attachmentId: photo.id,
      reason: "Foto trocada",
      actorId: randomUUID(),
      occurredAt: new Date(),
    });
  }
  if (options.complete !== false) {
    await repository.completeInspection({ tenantId, processId: vehicle.id, occurredAt: new Date("2026-12-01T13:00:00.000Z") });
  }
  if (options.trv !== false) {
    await getMemoryAttachmentRepositoryForTests().createAttachment({
      tenantId,
      entityType: "custody_document",
      entityId: vehicle.id,
      fileUrl: "local://fixture-trv",
      fileName: "trv.pdf",
      contentType: "application/pdf",
      storageKey: "segredo/chave-interna-trv",
      status: "stored",
      metadata: { documentType: "trv" },
    });
  }
  return vehicle;
}

async function withApi(callback: (context: { baseUrl: string; seed: Seed }) => Promise<void>): Promise<void> {
  resetImpoundRuntimeForTests();
  resetAttachmentRuntimeForTests();
  resetAttachmentScannerForTests();
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = registry.createTenant({ name: "Organização A", modules: [] });
  const tenantB = registry.createTenant({ name: "Organização B", modules: [] });
  const managerA = registry.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.invalid", roles: ["manager"] });
  const managerB = registry.createUser({ tenantId: tenantB.id, name: "Gestor B", email: "gestor-b@example.invalid", roles: ["manager"] });
  const financeA = registry.createUser({ tenantId: tenantA.id, name: "Financeiro A", email: "fin-a@example.invalid", roles: ["finance"] });
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId: tenantA.id, name: "Pátio Norte", address: "Endereço de teste", timezone: "America/Sao_Paulo" });
  const missingRear = REQUIRED.filter((code) => code !== "REAR");

  const server: Server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0);
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await callback({ baseUrl, seed: { tenantA, tenantB, managerA, managerB, financeA, yardA: { id: yard.id, name: yard.name }, missingRear } });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetAttachmentScannerForTests();
    resetAttachmentRuntimeForTests();
    resetImpoundRuntimeForTests();
  }
}

test("aceite: 30 veículos em pátio, 4 sem a foto traseira obrigatória → lista 30 e marca os 4 incompletos", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const incomplete = new Set<string>();
    for (let index = 0; index < 30; index += 1) {
      const plate = `TST${String(index).padStart(4, "0")}`;
      const lacksRear = index % 7 === 0 && incomplete.size < 4;
      const vehicle = await seedVehicle(seed.tenantA.id, seed.yardA.id, plate, (lacksRear ? seed.missingRear : REQUIRED) as PhotoPosition[], { exit: index % 3 });
      if (lacksRear) incomplete.add(vehicle.id);
    }
    assert.equal(incomplete.size, 4);
    // Fora da fila: veículo liberado (não está em pátio) e veículo de outra organização.
    await seedVehicle(seed.tenantA.id, seed.yardA.id, "LIB0001", REQUIRED as PhotoPosition[], { status: "RELEASED" });
    await seedVehicle(seed.tenantB.id, randomUUID(), "OUT0001", [], { complete: false, trv: false });

    const response = await fetch(`${baseUrl}/api/v1/impound-inspection-review?limit=100`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.pagination.total, 30);
    assert.equal(body.items.length, 30);
    assert.deepEqual(body.summary, { total: 30, withoutEntryPhotos: 0, inspectionIncomplete: 4, withoutRemovalDocument: 0, complete: 26 });
    const flagged = body.items.filter((row: { complete: boolean }) => !row.complete);
    assert.deepEqual(new Set(flagged.map((row: { id: string }) => row.id)), incomplete);
    for (const row of flagged) {
      assert.equal(row.entryPhotos.present, 10);
      assert.equal(row.entryPhotos.required, 11);
      assert.deepEqual(row.entryPhotos.missingSets, [{ code: "REAR", label: "Traseira" }]);
      assert.equal(row.inspectionStateLabel, "Vistoria incompleta");
    }
    assert.deepEqual(body.items.slice(0, 4).map((row: { id: string }) => row.id).sort(), [...incomplete].sort(), "incompletos primeiro");
    assert.equal(body.items[0].yardName, "Pátio Norte");
    assert.deepEqual(body.byYard, [{ yardId: seed.yardA.id, yardName: "Pátio Norte", total: 30, complete: 26 }]);

    // -014: filtra os incompletos e a foto que falta é enviada direto da fila (rota do dossiê, exige impound:inspect).
    const filtered = await fetch(`${baseUrl}/api/v1/impound-inspection-review?filter=inspection_incomplete`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    const filteredBody = await filtered.json();
    assert.equal(filteredBody.pagination.total, 4);
    assert.equal(filteredBody.summary.total, 30, "os indicadores continuam sobre o pátio inteiro");

    const target = filteredBody.items[0] as { id: string };
    const form = new FormData();
    form.set("stage", "ENTRY");
    form.set("position", "REAR");
    form.set("file", new Blob([JPEG_BYTES], { type: "image/jpeg" }), "traseira.jpg");
    const sent = await fetch(`${baseUrl}/api/v1/impound-processes/${target.id}/inspection/photos`, {
      method: "POST",
      headers: headers(seed.tenantA, seed.managerA, "manager"),
      body: form,
    });
    assert.equal(sent.status, 201, await sent.text());
    const after = await (await fetch(`${baseUrl}/api/v1/impound-inspection-review?filter=inspection_incomplete`, { headers: headers(seed.tenantA, seed.managerA, "manager") })).json();
    assert.equal(after.pagination.total, 3, "a foto enviada da fila fecha a pendência daquele veículo");
    assert.equal(after.items.some((row: { id: string }) => row.id === target.id), false);
    assert.equal(after.summary.complete, 27);
  });
});

test("contagem pelo metadado armazenado: foto invalidada não conta; documento de remoção só com T.R.V. anexado", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const withInvalidated = await seedVehicle(seed.tenantA.id, seed.yardA.id, "INV0001", seed.missingRear as PhotoPosition[], { invalidated: "REAR" });
    const withoutTrv = await seedVehicle(seed.tenantA.id, seed.yardA.id, "DOC0001", REQUIRED as PhotoPosition[], { trv: false });
    const bare = await seedVehicle(seed.tenantA.id, seed.yardA.id, "NUA0001", [], { complete: false, trv: false });
    await getMemoryAttachmentRepositoryForTests().createAttachment({
      tenantId: seed.tenantA.id,
      entityType: "custody_document",
      entityId: withoutTrv.id,
      fileUrl: "local://crlv",
      status: "stored",
      metadata: { documentType: "crlv" },
    });

    const response = await fetch(`${baseUrl}/api/v1/impound-inspection-review`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    const body = await response.json();
    const byId = new Map(body.items.map((row: { id: string }) => [row.id, row]));
    const invalidated = byId.get(withInvalidated.id) as { entryPhotos: { stored: number; missingSets: unknown[] }; complete: boolean };
    assert.equal(invalidated.entryPhotos.stored, 10, "a foto invalidada não entra na contagem");
    assert.deepEqual(invalidated.entryPhotos.missingSets, [{ code: "REAR", label: "Traseira" }]);
    const doc = byId.get(withoutTrv.id) as { hasRemovalDocument: boolean; intakeComplete: boolean; complete: boolean };
    assert.equal(doc.hasRemovalDocument, false, "CRLV não é documento de remoção");
    assert.equal(doc.intakeComplete, true);
    assert.equal(doc.complete, false);
    const nua = byId.get(bare.id) as { inspectionState: string; entryPhotos: { stored: number } };
    assert.equal(nua.entryPhotos.stored, 0);
    assert.deepEqual(body.summary, { total: 3, withoutEntryPhotos: 1, inspectionIncomplete: 2, withoutRemovalDocument: 2, complete: 0 });

    const noDoc = await fetch(`${baseUrl}/api/v1/impound-inspection-review?filter=without_removal_document`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    assert.deepEqual((await noDoc.json()).items.map((row: { id: string }) => row.id).sort(), [withoutTrv.id, bare.id].sort());
    const noPhoto = await fetch(`${baseUrl}/api/v1/impound-inspection-review?filter=without_entry_photos`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    assert.deepEqual((await noPhoto.json()).items.map((row: { id: string }) => row.id), [bare.id]);

    // §2.8: nada de organização, chave de armazenamento, caminho ou URL de arquivo no corpo.
    const raw = JSON.stringify(body);
    for (const forbidden of [seed.tenantA.id, "tenantId", "tenant_id", "storageKey", "storage_key", "fileUrl", "local://", "chave-interna"]) {
      assert.equal(raw.includes(forbidden), false, `o corpo não pode carregar ${forbidden}`);
    }
  });
});

test("isolamento: cada organização vê só os próprios veículos; sem impound:read é 403; consulta inválida é 400", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const own = await seedVehicle(seed.tenantA.id, seed.yardA.id, "AAA0001", REQUIRED as PhotoPosition[]);
    const foreign = await seedVehicle(seed.tenantB.id, randomUUID(), "BBB0001", REQUIRED as PhotoPosition[]);

    const a = await (await fetch(`${baseUrl}/api/v1/impound-inspection-review`, { headers: headers(seed.tenantA, seed.managerA, "manager") })).json();
    assert.deepEqual(a.items.map((row: { id: string }) => row.id), [own.id]);
    const b = await (await fetch(`${baseUrl}/api/v1/impound-inspection-review`, { headers: headers(seed.tenantB, seed.managerB, "manager") })).json();
    assert.deepEqual(b.items.map((row: { id: string }) => row.id), [foreign.id]);
    assert.equal(JSON.stringify(b).includes(own.id), false);
    // O repositório também filtra pela organização do ator, mesmo se um processo alheio chegar na lista.
    const facts = await getMemoryImpoundRepositoryForTests().listInspectionReviewFacts(seed.tenantA.id, [own, foreign]);
    assert.deepEqual(facts.map((fact) => fact.processId), [own.id]);

    // D-DONO-0101: o perfil agora lê; a fixture retira explicitamente impound:read para manter a negativa.
    const denied = await fetch(`${baseUrl}/api/v1/impound-inspection-review`, { headers: { ...headers(seed.tenantA, seed.financeA, "finance"), "x-permissions": "financial_titles:read" } });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error.reason, "permission_required");

    const invalid = await fetch(`${baseUrl}/api/v1/impound-inspection-review?filter=tudo`, { headers: headers(seed.tenantA, seed.managerA, "manager") });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.reason, "invalid_filter");
  });
});

test("perfil do legado: a leitura exige a permissão da tela de conferência", async () => {
  const { app } = await import("../src/app.js");
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Sem x-permissions, valem as permissões do perfil no catálogo (inclui a tela). Com x-permissions, o cabeçalho de
  // desenvolvimento RESTRINGE às listadas (e as normaliza em minúsculas), o que serve para tirar a permissão da tela.
  const call = (screenPath?: string, permissions?: readonly string[]) =>
    fetch(`${baseUrl}/api/v1/impound-inspection-review`, {
      headers: {
        "x-tenant-id": randomUUID(),
        "x-user-id": randomUUID(),
        "x-role": "legacy_yard_operator",
        ...(permissions ? { "x-permissions": permissions.join(",") } : {}),
        ...(screenPath ? { "x-screen-path": screenPath } : {}),
      },
    });
  try {
    const withoutScreen = await call("/patios/conferencia-vistorias", ["impound:read"]);
    assert.equal(withoutScreen.status, 403);
    assert.equal((await withoutScreen.json()).error.reason, "screen_permission_required");

    // B-GRV-TELA-OPERACAO-PATIO: a página informada pelo navegador não decide; quem decide é a chave da tela.
    for (const path of [undefined, "/patios/processos"]) {
      const withKey = await call(path);
      assert.equal(withKey.status, 200, `com a chave da tela, a partir de ${path ?? "nenhuma página"}`);
      const withoutKey = await call(path, ["impound:read"]);
      assert.equal(withoutKey.status, 403, `sem a chave da tela, a partir de ${path ?? "nenhuma página"}`);
      assert.equal((await withoutKey.json()).error.reason, "screen_permission_required");
    }

    const allowed = await call("/patios/conferencia-vistorias");
    assert.equal(allowed.status, 200, await allowed.text());
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
