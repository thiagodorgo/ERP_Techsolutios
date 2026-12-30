import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ChecklistRun } from "../src/modules/checklists/checklist.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const [{ createMemoryImpoundDocumentService, getMemoryImpoundDocumentRepositoryForTests, resetImpoundDocumentRuntimeForTests },
  { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests },
  { getMemoryUserAccessScopeStoreForTests }, { getMemoryYardRepositoryForTests, resetYardRuntimeForTests },
  { createMemoryProcessDocumentService }, { isImpoundDocumentType }, { getMemoryBranchRepositoryForTests }] = await Promise.all([
  import("../src/modules/impound/impound.document.service.js"),
  import("../src/modules/impound/impound.service.js"),
  import("../src/modules/core-saas/services/user-access-scope.service.js"),
  import("../src/modules/yard/yard.service.js"),
  import("../src/modules/parties/process-document.service.js"),
  import("../src/modules/impound/impound.document.types.js"),
  import("../src/modules/branches/branch.service.js"),
]);

async function fixture(status = "ACTIVE_CUSTODY") {
  resetImpoundDocumentRuntimeForTests();
  resetImpoundRuntimeForTests();
  resetYardRuntimeForTests();
  getMemoryUserAccessScopeStoreForTests().reset();
  const { coreSaasService } = await import("../src/modules/core-saas/core-saas-singleton.js");
  const tenant = coreSaasService.createTenant({ name: "Organização de teste", modules: [] });
  const user = coreSaasService.createUser({ tenantId: tenant.id, name: "Operador sintético", email: `${randomUUID()}@example.invalid`, roles: ["tenant_admin"] });
  const tenantId = tenant.id, userId = user.id, id = randomUUID();
  const actor = { tenantId, userId, roles: ["tenant_admin"], permissions: ["release:process", "screen:patios:termos:imprimir"] } as any;
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  const branch = await getMemoryBranchRepositoryForTests().create({ tenantId, name: "Filial de teste", code: "TESTE", kind: "FILIAL", status: "active",
    cnpj: null, tradeName: null, stateRegistration: null, phone: null, companyEmail: null, postalCode: null,
    street: null, number: null, complement: null, district: null, city: null, cityIbge: null, state: null,
    contactName: null, contactEmail: null, contactPhone: null, accountantName: null, accountantEmail: null, accountantPhone: null });
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId, branchId: branch.id, name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo" });
  const now = new Date("2026-12-05T12:00:00.000Z");
  const source = { id, tenantId, vehicleUnidentified: false, vehiclePlate: "SYN0A01", profileId: randomUUID(), status,
    originAuthority: "Autoridade de teste", yardId: yard.id, custodySeqHead: 7, enteredAt: now, createdAt: now, updatedAt: now } as any;
  getMemoryImpoundRepositoryForTests().seedProcessForTests(source);
  getMemoryImpoundDocumentRepositoryForTests().registerProcessForTests(tenantId, id, { yardId: yard.id, authorityId: source.profileId });
  return { tenantId, actor, id, source, repo: getMemoryImpoundDocumentRepositoryForTests(), service: createMemoryImpoundDocumentService() };
}

for (const type of ["DRIVER_TERM", "REPAIR_SHOP_TERM"] as const) {
  test(`T-12B-03/04 ${type}: deriva de M08-06 e reimprime snapshot`, async () => {
    const f = await fixture();
    assert.equal(isImpoundDocumentType(type), true);
    const m08 = await createMemoryProcessDocumentService().issue(f.actor, f.id, type, {});
    const issued = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, type as any, {});
    const payload = issued.document.payload as any;
    assert.equal(payload.schemaVersion, 1);
    assert.deepEqual(payload.sourceAct, { kind: "CUSTODY_PROCESS", id: f.id, version: 7 });
    assert.equal(payload.documentFields.process.vehiclePlate, m08.process.vehiclePlate);
    const { issuedAt: _snapshotTime, ...snapshotFields } = payload.documentFields;
    const { issuedAt: _sourceTime, ...sourceFields } = m08;
    assert.deepEqual(snapshotFields, {
      ...sourceFields,
      print: { ...sourceFields.print, letterhead: { ...sourceFields.print.letterhead, logoAttachmentId: null } },
    });
    assert.deepEqual(payload.documentFields.process, m08.process);
    assert.deepEqual(payload.documentFields.release, m08.release);
    assert.equal(payload.documentFields.party, null);
    assert.equal(issued.print.withPersonalData, false);
    assert.equal(issued.print.versionedDocumentId, issued.document.id);
    assert.equal(f.repo.countDocumentVersionsForTests(), 1);
    assert.equal(f.repo.countPrintsForTests(), 1);
    getMemoryImpoundRepositoryForTests().seedProcessForTests({ ...f.source, vehiclePlate: "SYN1B02", status: "CLOSED" });
    const reprint = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, type as any, { documentId: issued.document.documentId });
    assert.deepEqual(reprint.document.payload, issued.document.payload);
    assert.equal(f.repo.countDocumentVersionsForTests(), 1);
    assert.equal(f.repo.countPrintsForTests(), 2);
  });
  test(`T-12B ${type}: estado recusado por M08 não grava impressão nem snapshot`, async () => {
    const f = await fixture("CLOSED");
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(f.actor, f.id, type as any, {}), (e: any) => e.statusCode === 409);
    assert.equal(f.repo.countDocumentVersionsForTests(), 0);
    assert.equal(f.repo.countPrintsForTests(), 0);
  });
}

// O serviço real tem de validar a estrutura de saída da fonte ANTES de qualquer escrita.
test("T-12B-06: segredo aninhado na fonte é recusado sem gravar snapshot ou impressão", async () => {
  const f = await fixture();
  const original = f.repo.runInTransaction.bind(f.repo);
  (f.repo as any).runInTransaction = (tenantId: string, work: any) => original(tenantId, (tx) => work({
    ...tx,
    resolveExitDocument: async (...args: any[]) => {
      const result = await (tx.resolveExitDocument as any)(...args);
      return { ...result, fields: { ...result.fields, nested: [{ token: "segredo-de-teste" }] } };
    },
  }));
  try {
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM" as any, {}),
      (error: any) => error.statusCode === 400 && error.reason === "forbidden_payload_key");
    assert.equal(f.repo.countDocumentVersionsForTests(), 0);
    assert.equal(f.repo.countPrintsForTests(), 0);
  } finally {
    (f.repo as any).runInTransaction = original;
  }
});

test("T-12B atomicidade: falha de impressão reverte snapshot em memória", async () => {
  const f = await fixture();
  const original = f.repo.runInTransaction.bind(f.repo);
  (f.repo as any).runInTransaction = (tenantId: string, work: any) => original(tenantId, (tx) => work({
    ...tx,
    createPrint: async () => { throw new Error("falha sintética ao imprimir"); },
  }));
  try {
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM", {}), /falha sintética/);
    assert.equal(f.repo.countDocumentVersionsForTests(), 0);
    assert.equal(f.repo.countPrintsForTests(), 0);
  } finally { (f.repo as any).runInTransaction = original; }
});

test("T-12B atomicidade: erro concorrente não desfaz emissão bem-sucedida", async () => {
  const f = await fixture();
  const original = f.repo.runInTransaction.bind(f.repo);
  let started!: () => void;
  let release!: () => void;
  const begun = new Promise<void>((resolve) => { started = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  (f.repo as any).runInTransaction = (tenantId: string, work: any) => {
    if (!first) return original(tenantId, work);
    first = false;
    return original(tenantId, (tx) => work({
      ...tx,
      createPrint: async () => { started(); await gate; throw new Error("impressão recusada"); },
    }));
  };
  try {
    const failed = f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM", {});
    // Evita rejeição não observada; asserção é aguardada abaixo após liberar a barreira.
    const failure = assert.rejects(failed, /impressão recusada/);
    await begun;
    const succeeded = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM", {});
    release();
    await failure;
    assert.equal(f.repo.countDocumentVersionsForTests(), 1);
    assert.equal(f.repo.countPrintsForTests(), 1);
    assert.equal(succeeded.print.versionedDocumentId, succeeded.document.id);
  } finally { release(); (f.repo as any).runInTransaction = original; }
});

test("termos M08 não podem ser emitidos pelo POST genérico sem impressão", async () => {
  const f = await fixture();
  for (const documentType of ["DRIVER_TERM", "REPAIR_SHOP_TERM"]) {
    await assert.rejects(f.service.createDocument(f.actor, f.id, { documentType, title: "Injetado", payload: { value: "cliente" } }),
      (error: any) => error.statusCode === 400 && error.reason === "issue_and_print_required");
  }
  assert.equal(f.repo.countDocumentVersionsForTests(), 0);
  assert.equal(f.repo.countPrintsForTests(), 0);
});

// A fatia 12c só nasce com o ato formal da B-LEG-M02-11. Até lá nenhum destes termos sai, nem com o texto vindo de quem pede.
test("T-12C: regularização, reparo e liberação condicionada recusam a emissão enquanto não há ato formal", async () => {
  const f = await fixture();
  for (const documentType of ["REGULARIZATION_TERM", "REPAIR_AUTHORIZATION", "CONDITIONAL_RELEASE_TERM"]) {
    assert.equal(isImpoundDocumentType(documentType), false, "a rota de emitir e imprimir recusa por esta lista");
    await assert.rejects(f.service.createDocument(f.actor, f.id, { documentType, title: "Injetado", payload: { value: "cliente" } }), (error: any) => error.statusCode === 400);
  }
  assert.equal(f.repo.countDocumentVersionsForTests(), 0);
  assert.equal(f.repo.countPrintsForTests(), 0);
});

test("outro tenant não emite nem reimprime os termos do processo", async () => {
  const f = await fixture();
  const emitted = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM", {});
  const other = { ...f.actor, tenantId: randomUUID(), userId: randomUUID() };
  await assert.rejects(f.service.issueAndRegisterDocumentPrint(other, f.id, "DRIVER_TERM", {}), (e: any) => e.statusCode === 404);
  await assert.rejects(f.service.issueAndRegisterDocumentPrint(other, f.id, "DRIVER_TERM", { documentId: emitted.document.documentId }), (e: any) => e.statusCode === 404);
  assert.equal(f.repo.countPrintsForTests(), 1);
  assert.equal(f.repo.countDocumentVersionsForTests(), 1);
});

test("T-12B-08: leitura de filial do processo usa o executor transacional", async () => {
  const f = await fixture();
  const { buildTransactionalProcessDocumentService } = await import("../src/modules/parties/process-document.service.js");
  const branchId = randomUUID();
  const branchRow = { id: branchId, tenant_id: f.tenantId, name: "Filial na transação", code: "F1", kind: "FILIAL", status: "active", letterhead_geometry: "letterhead_70x70_120x70", created_at: new Date(), updated_at: new Date() };
  let branchReads = 0;
  const tx = {
    impoundProcess: { findFirst: async () => ({ id: f.id, tenant_id: f.tenantId, branch_id: branchId, yard_id: f.source.yardId,
      profile_id: f.source.profileId, vehicle_unidentified: false, vehicle_plate: "SYN0A01", status: "ACTIVE_CUSTODY",
      entered_at: f.source.enteredAt, origin_authority: "Autoridade de teste", regime_release_requirements: [],
      custody_seq_head: 7, created_at: f.source.createdAt, updated_at: f.source.updatedAt }) },
    userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION", branch_id: null }] },
    yard: { findFirst: async () => ({ id: f.source.yardId, tenant_id: f.tenantId, branch_id: branchId,
      name: "Pátio de teste", address: "Rua de teste", timezone: "America/Sao_Paulo", active: true, created_at: new Date(), updated_at: new Date() }) },
    branch: { findFirst: async () => { branchReads++; return branchRow; } },
    tenant: { findFirst: async () => ({ legal_party_id: null }) },
  };
  const service = await buildTransactionalProcessDocumentService(tx as any);
  const result = await service.issue(f.actor, f.id, "DRIVER_TERM", {});
  assert.equal(result.process.vehiclePlate, "SYN0A01");
  // Uma leitura enriquece o processo, a outra monta o timbre: ambas devem usar `tx`.
  assert.equal(branchReads, 2);
});

test("T-12B-03: termo da oficina congela dados do reparo ativo do M08-06", async () => {
  const f = await fixture();
  const { getMemoryReleaseRepositoryForTests } = await import("../src/modules/release/release.service.js");
  const deadline = new Date("2027-01-20T12:00:00.000Z");
  await getMemoryReleaseRepositoryForTests().startForRepairDossier({ tenantId: f.tenantId, processId: f.id,
    expectedStatus: "ACTIVE_CUSTODY", repairDeadline: deadline, recipientName: "Responsável de teste" });
  const fromM08 = await createMemoryProcessDocumentService().issue(f.actor, f.id, "REPAIR_SHOP_TERM", {});
  assert.equal(fromM08.release?.kind, "FOR_REPAIR");
  assert.equal(fromM08.release?.repairDeadline, deadline.toISOString());
  const printed = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "REPAIR_SHOP_TERM", {});
  const documentFields = printed.document.payload.documentFields as typeof fromM08;
  assert.deepEqual(documentFields.release, fromM08.release);
  assert.equal(documentFields.party, null);
});

test("reimpressão e leitura negam usuário de outro pátio na mesma organização", async () => {
  const f = await fixture();
  const emitted = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM", {});
  const outside = { ...f.actor, userId: randomUUID() };
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId: f.tenantId, userId: outside.userId,
    actorUserId: outside.userId, scopes: [{ scopeType: "YARD", resourceId: randomUUID() }] });
  await assert.rejects(f.service.issueAndRegisterDocumentPrint(outside, f.id, "DRIVER_TERM", { documentId: emitted.document.documentId }),
    (error: any) => error.statusCode === 404);
  await assert.rejects(f.service.listDocuments(outside, f.id), (error: any) => error.statusCode === 404);
  await assert.rejects(f.service.getDocument(outside, f.id, emitted.document.documentId), (error: any) => error.statusCode === 404);
  assert.equal(f.repo.countPrintsForTests(), 1);
});

test("T-12B-01: vistoria de entrada concluída gera retrato exato e reimpressão congelada", async () => {
  const f = await fixture();
  f.actor.permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
  const impound = await completeEntry(f);
  const issued = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM" as any, {});
  const payload = issued.document.payload as any;
  assert.equal(payload.sourceAct.version, 1);
  assert.equal(payload.issuerDisplayLabel, "Operador sintético");
  assert.equal(payload.documentFields.observations, "Registro original");
  assert.equal(payload.documentFields.photos[0].position, "FRONT");
  const print = payload.documentFields.print;
  assert.equal(print.title, "CHECKLIST DE ENTRADA DO VEÍCULO");
  assert.equal(print.paper, "A4");
  assert.equal(print.pages, 2);
  assert.deepEqual(print.header.logoPosition, { x: 20, y: 15, width: 70, height: 70 });
  assert.deepEqual(print.photos.map(({ position, page }: { position: string; page: number }) => [position, page]), [
    ["FRONT", 1], ["REAR", 1], ["RIGHT", 2], ["LEFT", 2], ["CHASSIS_ID", 2], ["ENGINE", 2],
    ["ADDITIONAL_01", 2], ["ADDITIONAL_02", 2], ["ADDITIONAL_03", 2], ["ADDITIONAL_04", 2], ["ADDITIONAL_05", 2],
  ]);
  assert.equal(print.photos[0].attachmentId, payload.documentFields.photos[0].attachmentId);
  assert.equal(print.vehicle.title, "Dados do Veículo");
  assert.deepEqual(print.vehicle.fields.map(({ label }: { label: string }) => label), [
    "Origem", "Motorista", "Data", "Hora", "Plataforma", "Condutor", "Tipo", "Contato", "Ano", "Cor",
    "Marca", "Modelo", "Chassi", "Km", "DRV", "Placa", "Renavam", "Destino", "Motivo",
  ]);
  assert.equal(print.vehicle.fields[15].value, "SYN0A01");
  assert.equal(print.vehicle.fields[2].value, "05/12/2026");
  assert.equal(print.vehicle.fields[3].value, "09:00");
  assert.equal(print.inspection.title, "Dados da Vistoria");
  assert.deepEqual(print.signatures.map(({ label }: { label: string }) => label), [
    "Assinatura do Vistoriador", "Assinatura do Condutor",
  ]);
  await impound.correctInspection(f.actor, f.id, { reason: "Correção de conferência", expected_version: 1, observations: "Registro corrigido" });
  const reprint = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM" as any, { documentId: issued.document.documentId });
  assert.deepEqual(reprint.document.payload, payload);
  const newer = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM" as any, {});
  assert.equal((newer.document.payload as any).sourceAct.version, 2);
  assert.equal((newer.document.payload as any).documentFields.observations, "Registro corrigido");
});

test("T-12B-01: vistoria de entrada não concluída não grava termo nem impressão", async () => {
  const f = await fixture();
  f.actor.permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
  const { createMemoryImpoundService } = await import("../src/modules/impound/impound.service.js");
  await createMemoryImpoundService().saveInspection(f.actor, f.id, { observations: "Rascunho sem conclusão" });
  await assert.rejects(f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM" as any, {}), (e: any) => e.statusCode === 409);
  assert.equal(f.repo.countDocumentVersionsForTests(), 0);
  assert.equal(f.repo.countPrintsForTests(), 0);
});


async function completeEntry(f: Awaited<ReturnType<typeof fixture>>) {
  const { createMemoryImpoundService } = await import("../src/modules/impound/impound.service.js");
  const { seedInspectionPhoto } = await import("./helpers/impound-photo-seed.js");
  const impound = createMemoryImpoundService();
  getMemoryImpoundRepositoryForTests().setProfileRequiredSetsForTests(f.tenantId, f.source.profileId, ["FRONT"]);
  await impound.saveInspection(f.actor, f.id, { inspected_at: "2026-12-10T12:00:00Z", agent_name: "Agente teste", bodywork_state: "Regular", paint_state: "Boa", tires_state: "Bons", internal_objects: "Macaco", missing_equipment: "Nenhum", observations: "Registro original", signer_name: "Pessoa sintética", signature_status: "ABSENT" });
  await seedInspectionPhoto(f.actor, f.id, "FRONT");
  await impound.completeInspection(f.actor, f.id);
  return impound;
}

test("T-12B-07: detalhe e reimpressão exigem tela e vistoria; listagem não expõe conteúdo", async () => {
  const f = await fixture();
  f.actor.permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
  await completeEntry(f);
  const issued = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM", {});
  const { toImpoundDocumentListDto, toImpoundDocumentVersionsDto } = await import("../src/modules/impound/impound.document.dto.js");
  const documents = await f.service.listDocuments(f.actor, f.id);
  const versions = await f.service.listDocumentVersions(f.actor, f.id, issued.document.documentId);
  assert.equal(toImpoundDocumentListDto(documents).items[0]?.payload, null);
  assert.equal(toImpoundDocumentVersionsDto(versions[0] ?? null, versions).versions[0]?.payload, null);
  for (const permissions of [["impound:read", "impound:inspect"], ["impound:read", "screen:patios:termos:imprimir"], ["impound:read", "release:process"]]) {
    const denied = { ...f.actor, permissions } as any;
    await assert.rejects(f.service.getDocument(denied, f.id, issued.document.documentId), (e: any) => e.statusCode === 403);
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(denied, f.id, "ENTRY_INSPECTION_TERM", { documentId: issued.document.documentId }), (e: any) => e.statusCode === 403);
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(denied, f.id, "ENTRY_INSPECTION_TERM", {}), (e: any) => e.statusCode === 403);
  }
  assert.equal(f.repo.countDocumentVersionsForTests(), 1);
  assert.equal(f.repo.countPrintsForTests(), 1);
});

test("T-12B-08: falha na impressão também desfaz a materialização da versão de vistoria", async () => {
  const f = await fixture();
  f.actor.permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
  await completeEntry(f);
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const original = f.repo.runInTransaction.bind(f.repo);
  (f.repo as any).runInTransaction = (tenantId: string, work: any) => original(tenantId, (tx) => work({
    ...tx, createPrint: async () => { throw new Error("impressão recusada"); },
  }));
  try {
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM", {}), /impressão recusada/);
    assert.equal((await impoundRepo.listInspectionVersions(f.tenantId, f.id)).length, 0);
    assert.equal(f.repo.countDocumentVersionsForTests(), 0);
    assert.equal(f.repo.countPrintsForTests(), 0);
  } finally { (f.repo as any).runInTransaction = original; }
});

async function seedExitInspection(f: Awaited<ReturnType<typeof fixture>>) {
  const [{ getMemoryChecklistRepositoryForTests }, { getMemoryImpoundChecklistLinkRepositoryForTests }] = await Promise.all([
    import("../src/modules/checklists/checklist.service.js"),
    import("../src/modules/impound/impound.checklist-link.service.js"),
  ]);
  const checklists = getMemoryChecklistRepositoryForTests();
  const links = getMemoryImpoundChecklistLinkRepositoryForTests();
  const actorUserId = f.actor.userId;
  const { tenantId } = f;
  const recipientPartyId = randomUUID();
  links.registerYardExitRecipientForTests(tenantId, f.id, recipientPartyId, {
    releaseId: randomUUID(), releaseCreatedAt: f.source.createdAt,
  });
  const template = await checklists.createTemplate({
    tenantId, actorUserId, name: "Vistoria de saída de teste", type: "custom", schema: {},
    components: [
      { componentKey: "signature", type: "signature", label: "Assinatura",
        required: false, config: { signatureRole: "responsible" }, validationRules: {}, visibilityRules: {} },
      { componentKey: "car.vi_pneus_dianteiros", type: "single_choice", label: "Pneus dianteiros",
        required: false, config: { sourceColumn: "vi_pneus_dianteiros", options: ["S", "N", "A"] }, validationRules: {}, visibilityRules: {} },
      { componentKey: "car.vi_km", type: "number", label: "Km",
        required: false, config: { sourceColumn: "vi_km" }, validationRules: {}, visibilityRules: {} },
      { componentKey: "car.vi_obs", type: "text", label: "Observação",
        required: false, config: { sourceColumn: "vi_obs" }, validationRules: {}, visibilityRules: {} },
    ],
  });
  const published = await checklists.publishTemplate(tenantId, template.id, actorUserId, undefined, [{ role: "custody_exit", vehicleInspectionType: "CAR" }]);
  assert.ok(published);
  const componentId = published.components[0]!.id;
  const itemId = published.components[1]!.id;
  const [kmId, noteId] = [published.components[2]!.id, published.components[3]!.id];
  const { run } = await checklists.createRun({
    tenantId, actorUserId, checklistId: template.id, relatedEntityType: "impound_process",
    relatedEntityId: f.id, role: "custody_exit", answers: [],
  }, published);
  links.rememberChecklistRun(run);
  await links.createLink({ tenantId, processId: f.id, checklistRunId: run.id, linkSource: "AUTO", createdBy: actorUserId });
  const stamp = { recipientPartyId, recipientVersion: 0 };
  async function recordEvidence(runId: string, observation: string) {
    await checklists.updateRun({ tenantId, runId, answers: [
      { componentId, value: { status: "refused", role: "responsible", name: "Retirante sintético" }, metadata: stamp },
      { componentId: itemId, value: "A", metadata: {} },
      { componentId: kmId, value: 42000, metadata: {} },
      { componentId: noteId, value: "Risco na porta", metadata: {} },
    ] });
    await checklists.createAcknowledgement(tenantId, runId, actorUserId, {
      message: "Ciência registrada", observation,
      metadata: { ...stamp, refused: true, refusalReason: "Recusa registrada", witnesses: ["Pessoa Um", "Pessoa Dois"] },
    });
  }
  return {
    run, recordEvidence,
    recordPhoto: (runId: string) => checklists.createAttachment(tenantId, runId, actorUserId, {
      componentId: itemId, fileUrl: "https://example.invalid/saida-exemplo.jpg",
      mimeType: "image/jpeg", metadata: { position: "PHOTO_06" },
    }),
    // Troca todos os campos do modelo: sem o retrato da vistoria, nenhuma resposta acha o seu lugar na folha.
    replaceTemplate: async () => {
      const current = await checklists.getTemplate(tenantId, template.id);
      assert.ok(current);
      return checklists.updateTemplate({
        tenantId, actorUserId, checklistId: template.id, expectedUpdatedAt: current.updatedAt,
        components: [{ componentKey: "car.outro", type: "text", label: "Outro campo", required: false, config: {}, validationRules: {}, visibilityRules: {} }],
      });
    },
    complete: (runId: string) => checklists.completeRun(tenantId, runId, actorUserId, "completed", { meterCompletion: false }),
    reopen: (runId: string) => checklists.reopenRun({ tenantId, actorUserId, runId, reason: "Nova conferência de saída" }),
  };
}

const exitInspectionType = "EXIT_INSPECTION_TERM" as const;

test("T-12B-02: vistoria de saída em andamento recusa o termo e preserva o histórico", async () => {
  const f = await fixture();
  const source = await seedExitInspection(f);
  await source.recordEvidence(source.run.id, "Conferência pendente");
  const previous = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM", {});
  await assert.rejects(
    f.service.issueAndRegisterDocumentPrint(f.actor, f.id, exitInspectionType, {}),
    { statusCode: 409, reason: "exit_inspection_not_completed" },
  );
  assert.deepEqual(await f.service.listDocuments(f.actor, f.id), [previous.document]);
  assert.equal(f.repo.countPrintsForTests(), 1);
});

test("T-12B-09: nova vistoria de saída não muda o retrato da primeira emissão", async () => {
  const f = await fixture();
  assert.equal(isImpoundDocumentType(exitInspectionType), true);
  const source = await seedExitInspection(f);
  await source.recordEvidence(source.run.id, "Primeira conferência");
  const photo = await source.recordPhoto(source.run.id);
  assert.ok(photo);
  await source.complete(source.run.id);
  const issued = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, exitInspectionType, {});
  assert.deepEqual(issued.document.payload.sourceAct, { kind: "EXIT_CHECKLIST_RUN", id: source.run.id, version: 1 });
  assert.equal(issued.document.payload.issuerDisplayLabel, "Operador sintético");
  assert.equal(issued.document.payload.schemaVersion, 1);
  assert.equal(issued.document.payload.legacyTemplateId, exitInspectionType);
  const fields = issued.document.payload.documentFields as {
    status: string; acknowledgement: { observation: string };
    signatures: readonly { role: string; status: string; name: string }[];
  };
  assert.equal(fields.status, "completed");
  assert.equal(fields.acknowledgement.observation, "Primeira conferência");
  const { print } = issued.document.payload.documentFields as { print: {
    title: string; paper: string; pages: number; header: { fields: { label: string }[] }; vehicle: { fields: { label: string }[] };
    inspection: { title: string; fields: { label: string; value: string | null; x: number; y: number; valueX: number }[] }; signatures: { label: string; name: string | null }[];
    photos: { position: number; page: number; x: number; y: number; width: number; height: number; attachmentId: string | null }[];
  } };
  assert.equal(print.title, "CHECKLIST DE SAÍDA DO VEÍCULO");
  assert.equal(print.paper, "A4");
  assert.equal(print.pages, 2);
  assert.deepEqual(print.header.fields.map(({ label }) => label), ["Empresa", "CNPJ", "Endereço", "Telefone", "E-mail"]);
  assert.deepEqual(print.vehicle.fields.map(({ label }) => label), [
    "Origem", "Motorista", "Data", "Hora", "Plataforma", "Condutor", "Tipo", "Contato", "Ano",
    "Cor", "Marca", "Modelo", "Chassi", "Km", "DRV", "Placa", "Renavam", "Destino", "Motivo",
  ]);
  assert.equal(print.inspection.title, "Dados da Vistoria"); // norma culta: o molde velho trazia "Dados do Vistoria"
  assert.equal(print.inspection.fields[0]?.value, "A");
  // Dossiê legado, gerarpdfVistSaida, sequência e coordenadas de rótulo e valor.
  assert.deepEqual(print.inspection.fields.map(({ label, x, y, valueX }) => [label, x, y, valueX]), [
    ["Pneus Dianteiros", 30, 260, 110],
    ["Pneus Traseiros", 130, 260, 220],
    ["Retrovisor Elétrico", 250, 260, 350],
    ["Retrovisor Comum", 370, 260, 455],
    ["Frisos Laterais", 475, 260, 555],
    ["Farol de Milha", 30, 270, 110],
    ["Farol de Neblina", 130, 270, 220],
    ["Rodas de Liga", 250, 270, 350],
    ["Rodas de Aço", 370, 270, 455],
    ["Calotas", 475, 270, 555],
    ["Chaves de Ignição", 30, 280, 110],
    ["Chave Codificada", 130, 280, 220],
    ["Bateria", 250, 280, 350],
    ["Rádio", 370, 280, 455],
    ["Rádio CD Player", 475, 280, 555],
    ["Rádio Transmissor", 30, 290, 110],
    ["Caixa Selada", 130, 290, 220],
    ["Painel Digital", 250, 290, 350],
    ["Painel Analógico", 370, 290, 455],
    ["Geladeira", 475, 290, 555],
    ["Cozinha", 30, 300, 110],
    ["Acendedor de Cigarro", 130, 300, 220],
    ["Alto-Falantes", 250, 300, 350],
    ["Amplificador", 370, 300, 455],
    ["Antena Elétrica", 475, 300, 555],
    ["Antena Comum", 30, 310, 110],
    ["Antena Interna", 130, 310, 220],
    ["Console", 250, 310, 350],
    ["Tapetes", 370, 310, 455],
    ["Tampão Traseiro", 475, 310, 555],
    ["Buzina Ar/Elétrica", 30, 320, 110],
    ["Banco Dianteiro Direito", 130, 320, 220],
    ["Banco Dianteiro Esquerdo", 250, 320, 350],
    ["Banco Traseiro", 370, 320, 455],
    ["Alarme", 475, 320, 555],
    ["Extintor", 30, 330, 110],
    ["Estepe", 130, 330, 220],
    ["Triângulo", 250, 330, 350],
    ["Macaco", 370, 330, 455],
    ["Protetor de Cárter", 475, 330, 555],
    ["Suspensão", 30, 340, 110],
    ["Interclima", 130, 340, 220],
    ["Ar Condicionado", 250, 340, 350],
    ["Tacógrafo", 370, 340, 455],
    ["Rodoar", 475, 340, 555],
    ["Localizador/GPS", 30, 350, 110],
    ["Documentos", 130, 350, 220],
    ["Compartimento do Motor", 250, 350, 350],
    ["Etiqueta Batente Porta", 370, 350, 455],
    ["Etiqueta Assoalho", 475, 350, 555],
    ["Gravação Vidro D.", 30, 360, 110],
    ["Gravação Vidro T.", 130, 360, 220],
    ["Gravação Vidro D. D.", 250, 360, 350],
    ["Gravação Vidro D. E.", 370, 360, 455],
    ["Gravação Vidro T. D.", 475, 360, 555],
    ["Gravação Vidro T. E.", 30, 370, 110],
    ["Lacre Placa", 130, 370, 220],
    ["Motor", 250, 370, 350],
    ["Câmbio", 370, 370, 455],
    ["Chave de Roda", 475, 370, 555],
    ["Quant. Combustível", 30, 380, 110],
    ["Número do Motor", 250, 380, 350],
  ]);
  assert.deepEqual(print.photos.map(({ position, page, x, y, width, height, attachmentId }) =>
    [position, page, x, y, width, height, attachmentId]), [
    [1, 1, 30, 430, 230, 150, null], [2, 1, 330, 430, 230, 150, null],
    [3, 2, 40, 240, 135, 80, null], [4, 2, 225, 240, 135, 80, null], [5, 2, 420, 240, 135, 80, null],
    [6, 2, 40, 370, 135, 80, photo.id], [7, 2, 225, 370, 135, 80, null], [8, 2, 420, 370, 135, 80, null],
    [9, 2, 40, 500, 135, 80, null], [10, 2, 225, 500, 135, 80, null], [11, 2, 420, 500, 135, 80, null],
  ]);
  assert.deepEqual(print.signatures.map(({ label, name }) => [label, name]), [
    ["Assinatura do Vistoriador", null], ["Assinatura do Condutor", "Retirante sintético"],
  ]);

  assert.deepEqual(fields.signatures.map(({ role, status, name }) => ({ role, status, name })),
    [{ role: "responsible", status: "refused", name: "Retirante sintético" }]);
  assert.equal(JSON.stringify(issued.document.payload).includes("recipientPartyId"), false);
  const successor = await source.reopen(source.run.id);
  assert.ok(successor);
  await source.recordEvidence(successor.run.id, "Segunda conferência");
  await source.complete(successor.run.id);
  const second = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, exitInspectionType, {});
  assert.deepEqual(second.document.payload.sourceAct, { kind: "EXIT_CHECKLIST_RUN", id: successor.run.id, version: 2 });
  const reprint = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, exitInspectionType, { documentId: issued.document.documentId });
  assert.deepEqual(reprint.document, issued.document);
  assert.equal(reprint.print.versionedDocumentId, issued.document.id);
  const { toImpoundDocumentListDto, toImpoundDocumentVersionsDto } = await import("../src/modules/impound/impound.document.dto.js");
  const versions = await f.service.listDocumentVersions(f.actor, f.id, issued.document.documentId);
  assert.equal(toImpoundDocumentVersionsDto(versions[0] ?? null, versions).versions[0]?.payload, null);
  assert.ok(toImpoundDocumentListDto(await f.service.listDocuments(f.actor, f.id)).items.every(({ payload }) => payload === null));
  for (const permissions of [["release:process"], ["screen:patios:termos:imprimir"]]) {
    const denied = { ...f.actor, permissions };
    await assert.rejects(f.service.getDocument(denied, f.id, issued.document.documentId), { statusCode: 403 });
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(denied, f.id, exitInspectionType, {}), { statusCode: 403 });
    await assert.rejects(f.service.issueAndRegisterDocumentPrint(denied, f.id, exitInspectionType, {
      documentId: issued.document.documentId,
    }), { statusCode: 403 });
  }
  assert.equal(f.repo.countDocumentVersionsForTests(), 2);
  assert.equal(f.repo.countPrintsForTests(), 3);
});

test("J2-2: o termo de saída emitido depois de editar o modelo conserva as respostas da vistoria concluída", async () => {
  const f = await fixture();
  const source = await seedExitInspection(f);
  await source.recordEvidence(source.run.id, "Conferência");
  await source.complete(source.run.id);
  const issue = async () => {
    const { document } = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, exitInspectionType, {});
    return (document.payload.documentFields as { print: {
      vehicle: { fields: { label: string; value: unknown }[] };
      inspection: { fields: { label: string; value: unknown }[]; observation: unknown };
    } }).print;
  };
  const before = await issue();
  assert.equal(before.vehicle.fields.find(({ label }) => label === "Km")?.value, 42000);
  assert.equal(before.inspection.fields[0]?.value, "A");
  assert.equal(before.inspection.observation, "Risco na porta");

  const edited = await source.replaceTemplate();
  assert.equal(edited?.template.version, source.run.templateVersion + 1);
  assert.deepEqual(await issue(), before);
});

async function seedCurrentTransportAuthorization(f: Awaited<ReturnType<typeof fixture>>, partyId: string, plate: string) {
  const { getMemoryProviderVehicleRepositoryForTests } = await import("../src/modules/provider-vehicles/provider-vehicle.service.js");
  const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/supplier.service.js");
  getMemorySupplierRepositoryForTests().accessDirectory.grant(f.tenantId, f.actor.userId, { type: "ORGANIZATION", resourceId: null });
  const vehicles = getMemoryProviderVehicleRepositoryForTests();
  vehicles.seedLegacyForTests({
    tenantId: f.tenantId, yardId: f.source.yardId, plate, kind: "RAMPA",
    transporterPartyId: partyId, authorizedUntil: new Date(Date.now() + 7 * 86_400_000),
  });
  return vehicles;
}

test("T-12B-05: transporte exige transportador autorizado antes de gravar", async () => {
  const f = await fixture();
  const { getMemoryPartyRepositoryForTests } = await import("../src/modules/parties/party.service.js");
  const parties = getMemoryPartyRepositoryForTests();
  const party = await parties.create({
    tenantId: f.tenantId, kind: "PERSON", displayName: "Cadastro sintético",
    documentType: "CPF", documentKey: "12345678909", identityConfidence: "CONFIRMED",
    isActive: true, documents: [], contacts: [], kinds: ["DRIVER"],
  });

  for (const selectors of [{}, { partyId: randomUUID() }, { partyId: party.id }]) {
    await assert.rejects(
      f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "TRANSPORT_AUTHORIZATION", selectors),
      { statusCode: 422, reason: "transporter_not_authorized" },
    );
    assert.equal(f.repo.countDocumentVersionsForTests(), 0);
    assert.equal(f.repo.countPrintsForTests(), 0);
    assert.equal(f.repo.countDataAccessLogsForTests(), 0);
  }

  await parties.update({
    tenantId: f.tenantId, partyId: party.id, updatedBy: f.actor.userId,
    kinds: ["AUTHORIZED_TRANSPORTER"], isActive: false,
  });
  await assert.rejects(
    f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "TRANSPORT_AUTHORIZATION", { partyId: party.id }),
    { statusCode: 422, reason: "transporter_not_authorized" },
  );
  assert.equal(f.repo.countDocumentVersionsForTests(), 0);
  assert.equal(f.repo.countPrintsForTests(), 0);
});

test("T-12B-05: escolha explícita exige papel de transportador ativo no processo antes de gravar", async () => {
  const f = await fixture();
  const { getMemoryPartyRepositoryForTests } = await import("../src/modules/parties/party.service.js");
  const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../src/modules/parties/process-party.service.js");
  const party = await getMemoryPartyRepositoryForTests().create({
    tenantId: f.tenantId, kind: "PERSON", displayName: "Transportador sintético", documentType: "NONE",
    identityConfidence: "CONFIRMED", isActive: true, documents: [], contacts: [], kinds: ["AUTHORIZED_TRANSPORTER"],
  });
  await seedCurrentTransportAuthorization(f, party.id, "SYN3A12");
  const roles = getMemoryProcessPartyRoleRepositoryForTests();
  const link = (processId: string) => roles.create({
    tenantId: f.tenantId, processId, partyId: party.id, role: "TRANSPORTER", source: "MANUAL",
    snapshot: { displayName: party.displayName, documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
  });
  const ended = await link(f.id);
  await roles.end(f.tenantId, ended.id);
  await link(randomUUID());

  const actor = { ...f.actor, permissions: [...f.actor.permissions, "parties:read_personal"] };
  const issue = () => f.service.issueAndRegisterDocumentPrint(actor, f.id, "TRANSPORT_AUTHORIZATION", { partyId: party.id });
  await assert.rejects(issue, { statusCode: 422, reason: "transporter_not_authorized" });
  assert.equal(f.repo.countDocumentVersionsForTests(), 0);
  assert.equal(f.repo.countPrintsForTests(), 0);
  assert.equal(f.repo.countDataAccessLogsForTests(), 0);

  await link(f.id);
  const { document, print } = await issue();
  assert.equal(print.partyId, party.id);
  assert.equal(print.versionedDocumentId, document.id);
  assert.equal(f.repo.countDocumentVersionsForTests(), 1);
  assert.equal(f.repo.countPrintsForTests(), 1);
  assert.equal(f.repo.countDataAccessLogsForTests(), 1);
});

for (const [scenario, count, endSecond, reason] of [
  ["zero ativos", 0, false, "transporter_not_authorized"],
  ["um ativo", 1, false, null],
  ["dois ativos", 2, false, "transporter_choice_required"],
  ["um ativo e um encerrado", 2, true, null],
] as const) {
  test(`T-12D-01 serviço: ${scenario}`, async () => {
    const f = await fixture();
    const { getMemoryPartyRepositoryForTests } = await import("../src/modules/parties/party.service.js");
    const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../src/modules/parties/process-party.service.js");
    const parties = getMemoryPartyRepositoryForTests();
    const roles = getMemoryProcessPartyRoleRepositoryForTests();
    const actor = { ...f.actor, permissions: ["impound:read", "release:process", "screen:patios:termos:imprimir"] };

    let authorizationCount = 0;

    async function registerTransporter(processId: string, displayName: string, isActive = true) {
      const party = await parties.create({
        tenantId: f.tenantId, kind: "PERSON", displayName, documentType: "NONE",
        identityConfidence: "CONFIRMED", isActive, documents: [], contacts: [],
        kinds: ["AUTHORIZED_TRANSPORTER"],
      });
      const role = await roles.create({
        tenantId: f.tenantId, processId, partyId: party.id, role: "TRANSPORTER", source: "MANUAL",
        snapshot: { displayName, documentType: "NONE", documents: [], contacts: [], recordedAt: new Date().toISOString() },
      });
      await seedCurrentTransportAuthorization(f, party.id, `SYN3A0${++authorizationCount}`);
      return { party, role };
    }

    await registerTransporter(randomUUID(), "Transportador fora do processo");
    await registerTransporter(f.id, "Transportador inativo", false);
    const first = count >= 1 ? await registerTransporter(f.id, "Transportador Um") : undefined;
    const second = count === 2 ? await registerTransporter(f.id, "Transportador Dois") : undefined;
    if (endSecond && second) await roles.end(f.tenantId, second.role.id);

    const issue = () => f.service.issueAndRegisterDocumentPrint(actor, f.id, "TRANSPORT_AUTHORIZATION", {});
    if (reason) {
      await assert.rejects(issue, (error: { statusCode?: number; reason?: string; message?: string }) => {
        assert.equal(error.statusCode, 422);
        assert.equal(error.reason, reason);
        assert.doesNotMatch(error.message ?? "", /Transportador (Um|Dois)/);
        return true;
      });
      assert.equal(f.repo.countDocumentVersionsForTests(), 0);
      assert.equal(f.repo.countPrintsForTests(), 0);
      if (second) {
        const explicit = await f.service.issueAndRegisterDocumentPrint(actor, f.id, "TRANSPORT_AUTHORIZATION", {
          partyId: second.party.id,
        });
        assert.equal(explicit.print.partyId, second.party.id);
      }
      return;
    }

    assert.ok(first);
    const { document, print } = await issue();
    assert.equal(print.partyId, first.party.id);
    assert.equal(print.versionedDocumentId, document.id);
    assert.equal(f.repo.countDocumentVersionsForTests(), 1);
    assert.equal(f.repo.countPrintsForTests(), 1);
    assert.equal(f.repo.countDataAccessLogsForTests(), 0);

    const { toImpoundDocumentDto, toImpoundDocumentListDto, toIssuedDocumentPrintDto } = await import("../src/modules/impound/impound.document.dto.js");
    const { items } = toImpoundDocumentListDto(await f.service.listDocuments(actor, f.id));
    assert.deepEqual(items, [{
      documentId: document.documentId, processId: f.id, documentType: "TRANSPORT_AUTHORIZATION",
      documentTypeLabel: "Autorização de Transporte", title: document.title, version: 1,
      issuedAt: document.issuedAt.toISOString(), withPersonalData: false, payload: null,
    }]);

    getMemoryImpoundRepositoryForTests().seedProcessForTests({ ...f.source, vehiclePlate: "SYN1B02" });
    await roles.end(f.tenantId, first.role.id);
    const [listed] = items;
    assert.ok(listed);
    const reprint = await f.service.issueAndRegisterDocumentPrint(actor, f.id, "TRANSPORT_AUTHORIZATION", {
      documentId: listed.documentId,
    });
    assert.deepEqual(reprint.document.payload, document.payload);
    assert.deepEqual(toIssuedDocumentPrintDto(reprint).document, toImpoundDocumentDto(document));
    assert.equal(reprint.print.partyId, first.party.id);
    assert.equal(f.repo.countDocumentVersionsForTests(), 1);
    assert.equal(f.repo.countPrintsForTests(), 2);
  });
}

test("T-12B-10: transporte reimprime retrato original e audita cada leitura pessoal", async () => {
  const f = await fixture();
  const { getMemoryPartyRepositoryForTests } = await import("../src/modules/parties/party.service.js");
  const parties = getMemoryPartyRepositoryForTests();
  const party = await parties.create({
    tenantId: f.tenantId, kind: "PERSON", displayName: "Transportador sintético",
    documentType: "CPF", documentKey: "12345678909", identityConfidence: "CONFIRMED",
    isActive: true, notes: "Nota fora da allowlist", documents: [], kinds: ["AUTHORIZED_TRANSPORTER"],
    contacts: [{ kind: "PHONE", phone: "11912345678", source: "MANUAL" }],
  });
  const { getMemoryProcessPartyRoleRepositoryForTests } = await import("../src/modules/parties/process-party.service.js");
  const roles = getMemoryProcessPartyRoleRepositoryForTests();
  const role = await roles.create({
    tenantId: f.tenantId, processId: f.id, partyId: party.id, role: "TRANSPORTER", source: "MANUAL",
    snapshot: { displayName: party.displayName, documentType: "CPF", documents: [], contacts: [], recordedAt: new Date().toISOString() },
  });
  const vehicles = await seedCurrentTransportAuthorization(f, party.id, "SYN2A12");
  const type = "TRANSPORT_AUTHORIZATION";
  const actor = { ...f.actor, permissions: [...f.actor.permissions, "parties:read_personal"] };
  const { document, print } = await f.service.issueAndRegisterDocumentPrint(actor, f.id, type, { partyId: party.id });
  assert.equal(print.partyId, party.id);
  assert.equal(print.withPersonalData, true);
  assert.equal(print.versionedDocumentId, document.id);
  assert.deepEqual(document.payload.sourceAct, { kind: "CUSTODY_PROCESS", id: f.id, version: 7 });
  const { party: portrait } = document.payload.documentFields as { party: { displayName: string; document: string; contacts: { phone: string }[] } };
  assert.equal(portrait.displayName, party.displayName);
  assert.equal(portrait.document, party.documentKey);
  assert.equal(portrait.contacts[0]?.phone, "11912345678");
  assert.equal(JSON.stringify(document.payload).includes("Nota fora da allowlist"), false);

  const { toImpoundDocumentListDto } = await import("../src/modules/impound/impound.document.dto.js");
  assert.deepEqual(toImpoundDocumentListDto(await f.service.listDocuments(f.actor, f.id)).items, [{
    documentId: document.documentId, processId: f.id, documentType: type,
    documentTypeLabel: "Autorização de Transporte", title: document.title, version: document.version,
    issuedAt: document.issuedAt.toISOString(), withPersonalData: true, payload: null,
  }]);

  const selectors = { documentId: document.documentId };
  await assert.rejects(f.service.issueAndRegisterDocumentPrint(f.actor, f.id, type, selectors), { statusCode: 403 });
  await assert.rejects(f.service.getDocument(f.actor, f.id, document.documentId), { statusCode: 403 });
  await parties.update({
    tenantId: f.tenantId, partyId: party.id, updatedBy: actor.userId,
    displayName: "Cadastro alterado", isActive: false, kinds: [],
  });
  await roles.end(f.tenantId, role.id);
  vehicles.reset();
  const reprint = await f.service.issueAndRegisterDocumentPrint(actor, f.id, type, selectors);
  assert.deepEqual(reprint.document, document);
  assert.equal(reprint.print.partyId, party.id);
  assert.equal(reprint.print.versionedDocumentId, document.id);
  assert.deepEqual(await f.service.getDocument(actor, f.id, document.documentId), document);
  assert.equal(f.repo.countDocumentVersionsForTests(), 1);
  assert.equal(f.repo.countPrintsForTests(), 2);
  assert.deepEqual(f.repo.dataAccessLogEntriesForTests().map((entry) => entry.partyId), [party.id, party.id, party.id]);
});

test("T-04W-4b congela e imprime 1, 2 e 6 fotos da mesma posição em ordem", async () => {
  const { buildExitInspectionPrint } = await import("../src/modules/impound/impound.document-exit-inspection-print.js");
  type Process = Parameters<typeof buildExitInspectionPrint>[0];
  type RunDetails = Parameters<typeof buildExitInspectionPrint>[1];
  const readers = {
    yards: { findYardById: async () => undefined },
    branches: { findById: async () => undefined },
    checklists: { getTemplateForRun: async () => null },
    readPlatform: async () => undefined,
    retainLogo: async () => false,
  };
  for (const count of [1, 2, 6]) {
    const attachments = Array.from({ length: count }, (_, index) => ({
      id: `foto-${index + 1}`, componentId: "prova", mimeType: "image/jpeg",
      createdAt: new Date(Date.UTC(2026, 11, 29, 12, 0, index)), metadata: { position: "PHOTO_01" },
    }));
    const snapshot = await buildExitInspectionPrint({ tenantId: "org-1", id: "processo-1" } as Process, {
      run: { templateId: "template-1", templateVersion: 1 },
      answers: [], attachments: attachments.slice().reverse(),
    } as RunDetails, readers);
    assert.deepEqual(snapshot.photos.filter(({ attachmentId }) => attachmentId).map(({ attachmentId }) => attachmentId),
      attachments.map(({ id }) => id), `${count} fotos da posição frontal`);
    assert.deepEqual(snapshot.photos.find(({ attachmentId }) => attachmentId), {
      position: 1, page: 1, x: 30, y: 430, width: 230, height: 150, label: "Frente", attachmentId: "foto-1",
    });
    assert.equal(snapshot.photos.filter(({ attachmentId, page }) => attachmentId && page === undefined).length, count - 1);
  }
});

test("T-12D-HIST-03: histórico em memória reúne via versionada e registro sem vínculo", async () => {
  const f = await fixture();
  const { InMemoryProcessDocumentPrintRepository } = await import("../src/modules/parties/process-document.repository.js");
  const history = new InMemoryProcessDocumentPrintRepository(undefined, async (tenantId, processId) =>
    f.repo.listExitTermPrints(tenantId, processId),
  );
  const term = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "DRIVER_TERM", {});
  const legacy = await history.create({
    tenantId: f.tenantId, processId: f.id, documentType: "TRANSPORT_AUTHORIZATION", partyId: null,
    partyRole: null, partyRoleId: null, withPersonalData: false, printedBy: f.actor.userId,
  });
  const { rows } = await history.listByProcess({ tenantId: f.tenantId, processId: f.id, limit: 10 });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find((row) => row.id === term.print.id)?.term, { documentId: term.document.documentId, version: term.document.version });
  assert.equal(rows.find((row) => row.id === legacy.id)?.term, undefined);
});

test("T-12D-ENTRADA: retrato projeta os 62 campos fixos pela chave histórica, sem confundir rótulos", async () => {
  const { buildEntryInspectionPrint } = await import("../src/modules/impound/impound.document-entry-print.js");
  const f = await fixture();
  f.actor.permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
  const { buildInspectionVersionSnapshot } = await import("../src/modules/impound/impound.repository.js");
  const impound = await completeEntry(f);
  const intake = await impound.getInspection(f.actor, f.id);
  assert.ok(intake);
  const snapshot = buildInspectionVersionSnapshot(intake.inspection, []);
  const configured = [
    { id: "left", componentKey: "vistoria1.vi_pneus_dianteiros", label: "Pneus da frente", type: "single_choice", orderIndex: 2 },
    { id: "custom", componentKey: "custom.pneus", label: "Pneus Dianteiros", type: "single_choice", orderIndex: 1 },
    { id: "fuel", componentKey: "vistoria1.vi_quantcombustivel", label: "Nível de combustível", type: "observation", orderIndex: 3 },
  ];
  const readers = {
    yards: { findYardById: async () => undefined },
    branches: { findById: async () => undefined },
    checklistLinks: { listChecklistRunsForProcess: async () => [{ id: "run-1", role: "custody_yard" }] },
    checklists: {
      getRun: async () => ({
        run: { completedAt: new Date("2026-12-20T12:00:00Z"), templateId: "modelo", templateVersion: 1 },
        answers: [{ componentId: "left", value: "A" }, { componentId: "custom", value: "S" }, { componentId: "fuel", value: "12,5" }],
      }),
      getTemplateForRun: async () => ({ version: 1, components: configured }),
    },
    attachments: { listAttachments: async () => [], findById: async () => undefined },
    retainImages: async () => true,
  } as unknown as Parameters<typeof buildEntryInspectionPrint>[2];
  const print = await buildEntryInspectionPrint(f.source, snapshot, readers);
  const projected = print.inspection.legacyItems;
  assert.equal(projected?.length, 62);
  assert.deepEqual(print.vehicle.fields.map(({ label, x, valueX, y }) => [label + ":", x, valueX, y]), [
    ["Origem:", 30, 75, 150],
    ["Motorista:", 160, 200, 150],
    ["Data:", 310, 350, 150],
    ["Hora:", 440, 470, 150],
    ["Plataforma:", 30, 75, 160],
    ["Condutor:", 160, 200, 160],
    ["Tipo:", 310, 350, 160],
    ["Contato:", 30, 75, 170],
    ["Ano:", 160, 200, 170],
    ["Cor:", 310, 350, 170],
    ["Marca:", 440, 470, 170],
    ["Modelo:", 30, 75, 180],
    ["Chassi:", 310, 350, 180],
    ["Km:", 440, 470, 180],
    ["DRV:", 30, 75, 190],
    ["Placa:", 160, 200, 190],
    ["Renavam:", 310, 350, 190],
    ["Destino:", 440, 470, 190],
    ["Motivo:", 30, 75, 200],
  ]);
  assert.deepEqual(projected.map(({ label, x, valueX, y }) => [label, x, valueX, y]), [
    ["Pneus Dianteiros:", 30, 110, 260],
    ["Pneus Traseiros:", 130, 220, 260],
    ["Retrovisor Elétrico:", 250, 350, 260],
    ["Retrovisor Comum:", 370, 455, 260],
    ["Frisos Laterais:", 475, 555, 260],
    ["Farol de Milha:", 30, 110, 270],
    ["Farol de Neblina:", 130, 220, 270],
    ["Rodas de Liga:", 250, 350, 270],
    ["Rodas de Aço:", 370, 455, 270],
    ["Calotas:", 475, 555, 270],
    ["Chaves de Ignição:", 30, 110, 280],
    ["Chave Codificada:", 130, 220, 280],
    ["Bateria:", 250, 350, 280],
    ["Rádio:", 370, 455, 280],
    ["Rádio CD Player:", 475, 555, 280],
    ["Rádio Transmissor:", 30, 110, 290],
    ["Caixa Selada:", 130, 220, 290],
    ["Painel Digital:", 250, 350, 290],
    ["Painel Analógico:", 370, 455, 290],
    ["Geladeira:", 475, 555, 290],
    ["Cozinha:", 30, 110, 300],
    ["Acendedor de Cigarro:", 130, 220, 300],
    ["Alto-Falantes:", 250, 350, 300],
    ["Amplificador:", 370, 455, 300],
    ["Antena Elétrica:", 475, 555, 300],
    ["Antena Comum:", 30, 110, 310],
    ["Antena Interna:", 130, 220, 310],
    ["Console:", 250, 350, 310],
    ["Tapetes:", 370, 455, 310],
    ["Tampão Traseiro:", 475, 555, 310],
    ["Buzina Ar/Elétrica:", 30, 110, 320],
    ["Banco Dianteiro Direito:", 130, 220, 320],
    ["Banco Dianteiro Esquerdo:", 250, 350, 320],
    ["Banco Traseiro:", 370, 455, 320],
    ["Alarme:", 475, 555, 320],
    ["Extintor:", 30, 110, 330],
    ["Estepe:", 130, 220, 330],
    ["Triângulo:", 250, 350, 330],
    ["Macaco:", 370, 455, 330],
    ["Protetor de Cárter:", 475, 555, 330],
    ["Suspensão:", 30, 110, 340],
    ["Interclima:", 130, 220, 340],
    ["Ar Condicionado:", 250, 350, 340],
    ["Tacógrafo:", 370, 455, 340],
    ["Rodoar:", 475, 555, 340],
    ["Localizador/GPS:", 30, 110, 350],
    ["Documentos:", 130, 220, 350],
    ["Compartimento do Motor:", 250, 350, 350],
    ["Etiqueta Batente Porta:", 370, 455, 350],
    ["Etiqueta Assoalho:", 475, 555, 350],
    ["Gravação Vidro D.:", 30, 110, 360],
    ["Gravação Vidro T.:", 130, 220, 360],
    ["Gravação Vidro D. D.:", 250, 350, 360],
    ["Gravação Vidro D. E.:", 370, 455, 360],
    ["Gravação Vidro T. D.:", 475, 555, 360],
    ["Gravação Vidro T. E.:", 30, 110, 370],
    ["Lacre Placa:", 130, 220, 370],
    ["Motor:", 250, 350, 370],
    ["Câmbio:", 370, 455, 370],
    ["Chave de Roda:", 475, 555, 370],
    ["Quant. Combustível:", 30, 110, 380],
    ["Número do Motor:", 250, 350, 380],
  ]);
  assert.deepEqual(projected.slice(0, 2), [
    { label: "Pneus Dianteiros:", value: "A", x: 30, valueX: 110, y: 260 },
    { label: "Pneus Traseiros:", value: null, x: 130, valueX: 220, y: 260 },
  ]);
  assert.deepEqual(projected.slice(-2), [
    { label: "Quant. Combustível:", value: "12,5", x: 30, valueX: 110, y: 380 },
    { label: "Número do Motor:", value: null, x: 250, valueX: 350, y: 380 },
  ]);
  assert.equal(print.inspection.items.length, 3);
});

test("T-12D-MIDIA: consulta a imagem no retrato de entrada da versão exata", async (t) => {
  const f = await fixture();
  const { ImpoundDocumentController } = await import("../src/modules/impound/impound.document.controller.js");
  f.actor.permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
  await completeEntry(f);
  const issued = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM", {});
  const controller = new ImpoundDocumentController(async () => f.service);
  const original = f.repo.runInTransaction.bind(f.repo);
  const reads: { id: string; version: number; slot: unknown }[] = [];
  t.mock.method(f.repo, "runInTransaction", (tenantId: string, work: Parameters<typeof original>[1]) => original(tenantId, (tx) => work({
    ...tx,
    async readEntryDocumentImage(document: typeof issued.document, slot: unknown) {
      reads.push({ id: document.documentId, version: document.version, slot });
      return { body: Buffer.from("foto da emissão"), mimeType: "image/jpeg", fileName: "frente.jpg" };
    },
  })));
  const params = { processId: f.id, documentId: issued.document.documentId, version: "1" };
  const request = { tenantContext: f.actor, params, query: { imagem_entrada: "foto-0" } } as unknown as import("express").Request;
  const result: { file?: { mimeType: string }; headers?: Record<string, string> } = await controller.getDocumentVersion(request);
  assert.equal(result.file?.mimeType, "image/jpeg");
  assert.equal(result.headers?.["Cache-Control"], "no-store");
  assert.deepEqual(reads, [{ id: issued.document.documentId, version: 1, slot: "foto-0" }]);
  await assert.rejects(controller.getDocumentVersion({ ...request, params: { ...params, version: "2" } } as typeof request),
    { statusCode: 404, reason: "document_image_not_found" });
  await assert.rejects(controller.getDocumentVersion({
    ...request, tenantContext: { ...f.actor, permissions: ["impound:read", "impound:inspect"] },
  } as typeof request), { statusCode: 403, reason: "permission_required" });
  assert.equal(reads.length, 1);
  assert.equal(f.repo.countPrintsForTests(), 1);
});

test("T-12D-ENTRADA-MIDIA-ANTIGA: reimpressão busca a assinatura congelada da vistoria intermediária", async (t) => {
  const { readEntryDocumentImage } = await import("../src/modules/impound/impound.document-entry-image.js");
  const { LocalChecklistStorageProvider } = await import("../src/modules/checklists/storage/local-checklist-storage.provider.js");
  const tenantId = randomUUID();
  const processId = randomUUID();
  const date = new Date("2026-12-20T14:00:00Z");
  const signature = Buffer.from("assinatura da emissão intermediária");
  const storageKey = `${tenantId}/custody_yard/assinatura-v2.png`;
  t.mock.method(LocalChecklistStorageProvider.prototype, "getObject", async ({ storageKey: key }) => {
    assert.equal(key, storageKey);
    return { body: signature };
  });

  const baseRun = { tenantId, templateId: "modelo", templateVersion: 1,
    role: "custody_yard", status: "completed", startedAt: date, completedAt: date, createdAt: date, updatedAt: date } as const;
  const findRun = new Map<string, ChecklistRun>([
    ["v1", { ...baseRun, id: "v1" }],
    ["v2", { ...baseRun, id: "v2", reopenedFromRunId: "v1" }],
    ["v3", { ...baseRun, id: "v3", reopenedFromRunId: "v2" }],
  ]);
  const attachment = { id: "assinatura-v2", tenantId, runId: "v2", componentId: "assinatura",
    fileName: "assinatura-v2.png", mimeType: "image/png", fileUrl: "local://fixture",
    metadata: { storageDriver: "local", storageKey }, createdAt: date };
  const file = await readEntryDocumentImage({
    id: "linha", documentId: "termo-antigo", documentType: "ENTRY_INSPECTION_TERM", version: 1,
    title: "Termo de vistoria de entrada", tenantId, processId, issuedAt: date,
    payload: { documentFields: { print: { inspection: { items: [] },
      signatures: [{}, { attachmentId: attachment.id }] } } },
  }, "assinatura-1", {
    attachments: { findById: async () => undefined },
    inspectionPhotos: { getInspectionPhotoAttachment: async () => undefined },
    links: { listChecklistRunsForProcess: async () => [{ ...baseRun, id: "v1", currentRunId: "v3" }] },
    checklists: { getRun: async (tenant, id) => {
      assert.equal(tenant, tenantId);
      const run = findRun.get(id);
      return run ? { run, answers: [], attachments: id === "v2" ? [attachment] : [], markers: [], acknowledgements: [] } : null;
    } },
  });
  assert.deepEqual(file?.body, signature);
  assert.equal(file?.mimeType, "image/png");
});

test("T-12D-RETEM: assinatura e carteira no retrato sobrevivem à tentativa de excluir os anexos", async () => {
  const f = await fixture();
  const { getMemoryAttachmentRepositoryForTests } = await import("../src/modules/attachments/attachment.service.js");
  const { USER_TERM_IDENTITY_ENTITY_TYPE } = await import("../src/modules/attachments/attachment.types.js");
  f.actor.permissions = ["impound:read", "impound:inspect", "screen:patios:termos:imprimir"];
  await completeEntry(f);
  const attached = getMemoryAttachmentRepositoryForTests();
  const images = await Promise.all(["signature", "functional_card"].map((documentType) => attached.createAttachment({
    tenantId: f.tenantId, entityType: USER_TERM_IDENTITY_ENTITY_TYPE, entityId: f.actor.userId,
    fileUrl: "local://fixture", status: "stored", metadata: { documentType },
  })));
  const [signature, card] = images;
  assert.ok(signature && card);
  const printed = await f.service.issueAndRegisterDocumentPrint(f.actor, f.id, "ENTRY_INSPECTION_TERM", {});
  const payload = printed.document.payload as { documentFields: { print: { signatures: {
    attachmentId: string | null; functionalCardAttachmentId?: string | null;
  }[] } } };
  assert.equal(payload.documentFields.print.signatures[0]?.attachmentId, signature.id);
  assert.equal(payload.documentFields.print.signatures[0]?.functionalCardAttachmentId, card.id);
  for (const image of [signature, card]) {
    await assert.rejects(attached.requestPurge(f.tenantId, image.id),
      { statusCode: 409, reason: "attachment_retained_by_entry_inspection" });
    assert.ok(await attached.findById(f.tenantId, image.id));
  }
});
