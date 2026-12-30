import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryChecklistOverviewRepository, type MemoryOverviewSources } from "../src/modules/checklists/checklist-overview.repository.js";
import { ChecklistOverviewService, readRunLetterhead } from "../src/modules/checklists/checklist-overview.service.js";
import type { RepositoryRunDetails } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistError, type ChecklistTemplateComponent } from "../src/modules/checklists/checklist.types.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import type { WorkOrder, WorkOrderActorContext } from "../src/modules/work-orders/work-order.types.js";

// Folha impressa da vistoria de OS (P-VISTORIA-IMPRIMIR): o que o servidor entrega para imprimir, com o mesmo alcance do painel.

const AT = new Date("2026-12-30T12:00:00.000Z");
const [ORG, OTHER_ORG, YARD, OTHER_YARD, BRANCH, TECH, MANAGER] = Array.from({ length: 7 }, () => randomUUID()) as [string, string, string, string, string, string, string];

function world() {
  const templateId = randomUUID();
  const component = (type: ChecklistTemplateComponent["type"], label: string, config: Record<string, unknown> = {}, componentKey = label): ChecklistTemplateComponent => ({
    id: randomUUID(), tenantId: ORG, templateId, componentKey, type, label, required: false, orderIndex: 0, config,
    validationRules: {}, visibilityRules: {}, createdAt: AT, updatedAt: AT,
  });
  const c = {
    vehicle: component("vehicle_selector", "Tipo do veículo", { vehicleTypes: ["car", "van"] }),
    tires: component("single_choice", "Pneus", { options: ["S", "A"], labels: { S: "Sim", A: "Avariado" } }),
    extras: component("multi_choice", "Acessórios", { options: [{ value: "jack", label: "Macaco" }, "Estepe"] }),
    empty: component("single_choice", "Chave", { options: ["S"] }),
    km: component("observation", "Hodômetro", {}, "odometer"),
    note: component("observation", "Condições gerais"),
    map: component("damage_map", "Mapa de avarias"),
    front: component("photo_upload", "Frente"),
    rear: component("photo_upload", "Traseira"),
    comparison: component("comparison", "Comparar com a coleta"),
    ack: component("acknowledgement", "Ciência"),
    driver: component("signature", "Assinatura do condutor", { signatureRole: "responsible" }),
    operator: component("signature", "Assinatura do guincheiro", { signatureRole: "tow_operator" }),
  };
  const template = { id: templateId, tenantId: ORG, name: "Coleta padrão", type: "towing_collection", status: "published", version: 1, schema: {}, createdAt: AT, updatedAt: AT, components: Object.values(c) };
  const workOrder = { id: randomUUID(), tenantId: ORG, code: "OS-0007", yardId: YARD, yardName: "Pátio Norte", assignedOperatorId: TECH, serviceDetails: { plate: "ABC1D23", vehicle: "Fiat Uno", color: "Branco" } } as unknown as WorkOrder;
  const process = { id: randomUUID(), yardId: YARD, vehiclePlate: "XYZ9K88" } as unknown as ImpoundProcess;
  const image = (componentId: string, metadata = {}, mimeType = "image/jpeg") => ({
    id: randomUUID(), tenantId: ORG, runId: "", componentId, fileUrl: "segredo://bucket/chave", fileName: "nome-interno.jpg", mimeType, sizeBytes: 10,
    metadata: { storageProvider: "local", storageKey: "segredo/chave", ...metadata }, createdAt: AT,
  });
  const photo = image(c.front.id, { stage: "before" });
  const signature = image(c.driver.id);
  const ackDrawing = image(c.ack.id);
  const answer = (componentId: string, value: unknown) => ({ id: randomUUID(), tenantId: ORG, runId: "", componentId, value, metadata: {}, createdAt: AT, updatedAt: AT });
  const details = {
    run: {
      id: randomUUID(), tenantId: ORG, templateId, templateVersion: 1, status: "completed_with_divergence", role: "collection", relatedEntityType: "work_order",
      relatedEntityId: workOrder.id, startedAt: AT, completedAt: new Date(AT.getTime() + 600_000), startedBy: TECH,
    },
    answers: [
      answer(c.vehicle.id, "van"), answer(c.tires.id, "A"), answer(c.extras.id, ["jack", "Estepe"]), answer(c.km.id, "45210"), answer(c.note.id, "Veículo sujo."),
      answer(c.driver.id, { status: "signed", role: "responsible", name: "Condutor Exemplo", attachmentId: signature.id }),
      answer(c.operator.id, { status: "refused", role: "tow_operator", name: "Guincheiro Exemplo" }),
    ],
    attachments: [photo, signature, ackDrawing],
    markers: [
      { id: randomUUID(), tenantId: ORG, runId: "", componentId: c.map.id, x: 0.25, y: 0.5, markerType: "dent", description: "Porta esquerda", metadata: {}, createdAt: AT },
      { id: randomUUID(), tenantId: ORG, runId: "", componentId: c.map.id, x: 0.5, y: 0.5, markerType: "zz_interno", metadata: {}, createdAt: AT },
    ],
    acknowledgements: [{ id: randomUUID(), tenantId: ORG, runId: "", acknowledgedBy: MANAGER, message: "Ciente da divergência.", observation: "Avisei o cliente.", acknowledgedAt: AT, metadata: { signatureAttachmentId: ackDrawing.id } }],
  } as unknown as RepositoryRunDetails;
  const custody = { ...details, run: { ...details.run, id: randomUUID(), relatedEntityType: "impound_process", relatedEntityId: process.id, role: "custody_yard" } } as RepositoryRunDetails;
  const runs = [details, custody];
  const checklists = {
    listRuns: async (tenantId: string) => (tenantId === ORG ? runs.map((item) => item.run) : []),
    getRun: async (tenantId: string, runId: string) => (tenantId === ORG ? runs.find((item) => item.run.id === runId) : undefined),
    getTemplateForRun: async () => template,
    findCollectionAuthorName: async (tenantId: string, userId: string) => (tenantId === ORG && userId === MANAGER ? "Gestora Exemplo" : undefined),
  } as unknown as MemoryOverviewSources["checklists"];
  const asked: unknown[] = [];
  const serviceFor = (yardIds?: readonly string[]) =>
    new ChecklistOverviewService({
      overview: new InMemoryChecklistOverviewRepository({
        checklists,
        findWorkOrder: async (_tenant, id) => (id === workOrder.id ? workOrder : undefined),
        findProcess: async (_tenant, id) => (id === process.id ? process : undefined),
        findProfile: async (_tenant, id) => (id === TECH ? { id: TECH, userId: TECH, fullName: "Técnica Exemplo" } : undefined),
      }),
      checklists,
      resolveWorkOrderService: async () => ({
        readScopeFor: async () => undefined,
        yardReadScopeFor: async () => (yardIds ? { yardIds, assignedToActor: { userId: randomUUID() } } : undefined),
      }),
      accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] as never },
      readLetterhead: async (tenantId, yardId) => {
        asked.push([tenantId, yardId]);
        return { yardId: yardId ?? null, legalName: "Empresa Exemplo Ltda.", document: "00000000000191", address: "Rua Exemplo, 100", phone: "", email: "" };
      },
    });
  return { c, details, custody, photo, signature, ackDrawing, serviceFor, asked };
}

const actor = (overrides: Partial<WorkOrderActorContext> = {}) =>
  ({ tenantId: ORG, userId: randomUUID(), role: "manager", roles: ["manager"], permissions: ["checklist_runs:read", "work_orders:read", "impound:read"], ...overrides }) as WorkOrderActorContext;

const notFound = (error: unknown) => error instanceof ChecklistError && error.statusCode === 404 && error.reason === "checklist_run_not_found";

test("VI-01 a folha traz cabeçalho, veículo, itens, avarias, fotos, observações, vistoriador, ciência e assinaturas", async () => {
  const w = world();
  const print = await w.serviceFor().readRunPrint(actor(), w.details.run.id);
  assert.deepEqual(print, {
    runId: w.details.run.id,
    title: "CHECKLIST DE COLETA DO VEÍCULO",
    checklistName: "Coleta padrão",
    typeLabel: "Guincho — Coleta",
    statusLabel: "Concluída com divergência",
    workOrderCode: "OS-0007",
    yardName: "Pátio Norte",
    inspectorName: "Técnica Exemplo",
    startedAt: AT.toISOString(),
    completedAt: "2026-12-30T12:10:00.000Z",
    letterhead: { yardId: YARD, legalName: "Empresa Exemplo Ltda.", document: "00000000000191", address: "Rua Exemplo, 100", phone: "", email: "" },
    vehicle: { plate: "ABC1D23", model: "Fiat Uno", color: "Branco" },
    instruments: { odometerKm: 45210, fuelLevel: null },
    items: [
      { label: "Tipo do veículo", answer: "Utilitário" },
      { label: "Pneus", answer: "Avariado" },
      { label: "Acessórios", answer: "Macaco, Estepe" },
      { label: "Chave", answer: null },
    ],
    damages: [
      { label: "Mapa de avarias", type: "Amassado", description: "Porta esquerda" },
      { label: "Mapa de avarias", type: "Avaria", description: null },
    ],
    photos: [{ id: w.photo.id, label: "Frente", stage: "before", status: "available", takenAt: AT.toISOString() }],
    missingPhotos: ["Traseira"],
    observations: [{ label: "Condições gerais", text: "Veículo sujo." }],
    acknowledgements: [{ name: "Gestora Exemplo", message: "Ciente da divergência.", observation: "Avisei o cliente.", at: AT.toISOString(), signatureAttachmentId: w.ackDrawing.id }],
    signatures: [
      { label: "Assinatura do condutor", name: "Condutor Exemplo", status: "signed", attachmentId: w.signature.id },
      { label: "Assinatura do guincheiro", name: "Guincheiro Exemplo", status: "refused", attachmentId: null },
    ],
  });
  assert.deepEqual(w.asked, [[ORG, YARD]], "o timbre é o do pátio da OS, na organização de quem pede");
  assert.doesNotMatch(JSON.stringify(print), /segredo|bucket|nome-interno|storage|zz_interno/);
});

test("VI-02 fora do pátio, de outra organização ou inexistente: o mesmo 404, sem ler o timbre", async () => {
  const w = world();
  await assert.rejects(w.serviceFor([OTHER_YARD]).readRunPrint(actor(), w.details.run.id), notFound);
  await assert.rejects(w.serviceFor().readRunPrint(actor({ tenantId: OTHER_ORG }), w.details.run.id), notFound);
  await assert.rejects(w.serviceFor().readRunPrint(actor(), randomUUID()), notFound);
  assert.deepEqual(w.asked, []);
  assert.equal((await w.serviceFor([YARD]).readRunPrint(actor(), w.details.run.id)).workOrderCode, "OS-0007");
});

test("VI-03 a placa segue a regra do painel e some para quem não pode vê-la", async () => {
  const w = world();
  assert.equal((await w.serviceFor().readRunPrint(actor({ permissions: ["checklist_runs:read"] }), w.details.run.id)).vehicle.plate, null);
});

test("VI-04 a vistoria da custódia sai pelo termo do dossiê, não por esta folha", async () => {
  const w = world();
  await assert.rejects(w.serviceFor().readRunPrint(actor(), w.custody.run.id), (error: unknown) =>
    error instanceof ChecklistError && error.statusCode === 409 && error.reason === "custody_run_printed_in_dossier");
  assert.equal((await w.serviceFor().readRunOverview(actor(), w.custody.run.id)).canPrint, false);
  assert.equal((await w.serviceFor().readRunOverview(actor(), w.details.run.id)).canPrint, true);
});

test("VI-05 o desenho da ciência só vale se for imagem guardada desta vistoria, e não vira foto", async () => {
  const w = world();
  const [ack] = w.details.acknowledgements;
  for (const signatureAttachmentId of [randomUUID(), 7, undefined]) {
    (w.details as { acknowledgements: unknown }).acknowledgements = [{ ...ack, metadata: { signatureAttachmentId } }];
    assert.equal((await w.serviceFor().readRunPrint(actor(), w.details.run.id)).acknowledgements[0]!.signatureAttachmentId, null);
  }
  (w.details as { attachments: unknown }).attachments = [{ ...w.ackDrawing, mimeType: "application/pdf" }];
  (w.details as { acknowledgements: unknown }).acknowledgements = [ack];
  assert.equal((await w.serviceFor().readRunPrint(actor(), w.details.run.id)).acknowledgements[0]!.signatureAttachmentId, null);
});

test("VI-06 o timbre: razão social da organização e contato da unidade do pátio; sem unidade, o do pátio; sem pátio, só a empresa", async () => {
  const calls: unknown[] = [];
  const yard = { id: YARD, branchId: BRANCH as string | undefined, street: "Rua do Pátio", addressNumber: "5", addressNeighborhood: "Centro", addressCity: "Cidade", addressState: "SP", phone: "11 0000-0000", email: "patio@example.com" };
  const readers = {
    yards: { findYardById: async (...args: unknown[]) => (calls.push(args), yard) },
    branches: { findById: async (...args: unknown[]) => (calls.push(args), { street: "Rua da Unidade", number: "10", district: "Bairro", city: "Cidade", state: "SP", phone: "11 1111-1111", companyEmail: "unidade@example.com" }) },
    parties: { findLegalParty: async (...args: unknown[]) => (calls.push(args), { displayName: "Empresa Exemplo Ltda.", documentKey: "00000000000191" }) },
  } as unknown as Parameters<typeof readRunLetterhead>[0];
  const company = { legalName: "Empresa Exemplo Ltda.", document: "00000000000191" };
  assert.deepEqual(await readRunLetterhead(readers, ORG, YARD), { yardId: YARD, ...company, address: "Rua da Unidade, 10 - Bairro - Cidade - SP", phone: "11 1111-1111", email: "unidade@example.com" });
  assert.ok(calls.length === 3 && calls.every((args) => (args as unknown[])[0] === ORG), "toda leitura leva a organização");
  yard.branchId = undefined;
  assert.deepEqual(await readRunLetterhead(readers, ORG, YARD), { yardId: YARD, ...company, address: "Rua do Pátio, 5 - Centro - Cidade - SP", phone: "11 0000-0000", email: "patio@example.com" });
  assert.deepEqual(await readRunLetterhead(readers, ORG, undefined), { yardId: null, ...company, address: "", phone: "", email: "" });
});
