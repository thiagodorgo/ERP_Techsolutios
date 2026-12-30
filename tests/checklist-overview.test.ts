import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryChecklistOverviewRepository, type MemoryOverviewSources } from "../src/modules/checklists/checklist-overview.repository.js";
import { ChecklistOverviewService } from "../src/modules/checklists/checklist-overview.service.js";
import type { RepositoryRunDetails } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistError, type ChecklistRun, type ChecklistTemplate, type ChecklistTemplateComponent } from "../src/modules/checklists/checklist.types.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import type { WorkOrder, WorkOrderActorContext, WorkOrderAssignedToActorScope, WorkOrderYardReadScope } from "../src/modules/work-orders/work-order.types.js";

// Painel de vistorias em memória: os números, o alcance e o que não pode sair na resposta. O mesmo no banco está em
// tests/checklist-overview-db.test.ts; a permissão das rotas, em tests/checklist-overview-routes.test.ts.

const NOW = new Date("2026-12-30T02:30:00.000Z"); // 29/12 às 23:30 em São Paulo
const DAYS = ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"];
const [ORG, OTHER_ORG, YARD_1, YARD_2, TECH_1, TECH_2, PROFILE_1] = Array.from({ length: 7 }, () => randomUUID()) as [string, string, string, string, string, string, string];
const PLATE = "ABC1D23";

type Reach = { field?: WorkOrderAssignedToActorScope; yardRead?: WorkOrderYardReadScope; scopes?: readonly Record<string, unknown>[] };
type Query = Record<string, string>;

function component(templateId: string, type: ChecklistTemplateComponent["type"], extra: Partial<ChecklistTemplateComponent> = {}): ChecklistTemplateComponent {
  return {
    id: randomUUID(), tenantId: ORG, templateId, componentKey: type, type, label: `Campo ${type}`, required: false, orderIndex: 0,
    config: {}, validationRules: {}, visibilityRules: {}, createdAt: NOW, updatedAt: NOW, ...extra,
  };
}

function template(name: string, type: ChecklistTemplate["type"]): ChecklistTemplate {
  const id = randomUUID();
  return {
    id, tenantId: ORG, name, type, status: "published", version: 1, schema: {}, createdAt: NOW, updatedAt: NOW,
    components: [
      component(id, "observation"),
      component(id, "photo_upload", { label: "Frente do veículo" }),
      component(id, "damage_map"),
      component(id, "signature", { required: true }),
      component(id, "comparison"),
    ],
  };
}

function world() {
  const collection = template("Coleta padrão", "towing_collection");
  const delivery = template("Entrega 100%", "towing_delivery");
  const workOrders = new Map<string, WorkOrder>();
  const processes = new Map<string, ImpoundProcess>();
  const details = new Map<string, RepositoryRunDetails>();

  const addWorkOrder = (code: string, yardId: string, operatorId: string) => {
    const id = randomUUID();
    const serviceDetails = { plate: PLATE, vehicle: "Fiat Uno", color: "Branco" };
    workOrders.set(id, { id, tenantId: ORG, code, yardId, yardName: `Pátio ${code}`, assignedOperatorId: operatorId, serviceDetails } as unknown as WorkOrder);
    return id;
  };
  const addRun = (status: ChecklistRun["status"], startedAt: string, completedAt: string | undefined, extra: Partial<ChecklistRun> & { checklist?: ChecklistTemplate } = {}) => {
    const { checklist = collection, ...rest } = extra;
    const id = randomUUID();
    const run = {
      id, tenantId: ORG, templateId: checklist.id, templateVersion: 1, status, startedAt: new Date(startedAt),
      ...(completedAt ? { completedAt: new Date(completedAt) } : {}), ...rest,
    } as unknown as ChecklistRun;
    details.set(id, { run, answers: [], attachments: [], markers: [], acknowledgements: [] });
    return id;
  };

  const os1 = addWorkOrder("OS-0001", YARD_1, PROFILE_1);
  const os2 = addWorkOrder("OS-0002", YARD_2, TECH_2);
  const onOs = (id: string) => ({ relatedEntityType: "work_order", relatedEntityId: id });
  const processId = randomUUID();
  processes.set(processId, { id: processId, yardId: YARD_2, vehiclePlate: "XYZ9K88", vehicleBrand: "VW", vehicleModel: "Gol", vehicleColor: "Preto" } as unknown as ImpoundProcess);

  const runs = {
    oldOpen: addRun("in_progress", "2026-11-01T12:00:00Z", undefined, onOs(os1)),
    pending: addRun("pending_acknowledgement", "2026-12-20T12:00:00Z", undefined, onOs(os2)),
    today: addRun("completed", "2026-12-29T12:00:00Z", "2026-12-30T01:00:00Z", onOs(os2)),
    divergentToday: addRun("completed_with_divergence", "2026-12-29T12:00:00Z", "2026-12-29T03:00:00Z", { ...onOs(os1), checklist: delivery }),
    yesterday: addRun("completed_with_divergence", "2026-12-28T12:00:00Z", "2026-12-29T02:59:59Z", onOs(os1)),
    firstDay: addRun("completed", "2026-12-22T12:00:00Z", "2026-12-23T03:00:00Z", { ...onOs(os1), checklist: delivery }),
    tooOld: addRun("completed", "2026-12-22T12:00:00Z", "2026-12-23T02:59:59Z", onOs(os1)),
    cancelled: addRun("cancelled", "2026-12-29T12:00:00Z", undefined, onOs(os1)),
    replaced: addRun("completed", "2026-12-28T12:00:00Z", "2026-12-28T15:00:00Z", onOs(os1)),
    custody: addRun("in_progress", "2026-12-29T10:00:00Z", undefined, { relatedEntityType: "impound_process", relatedEntityId: processId, startedBy: TECH_2 }),
    standalone: addRun("completed", "2026-12-26T12:00:00Z", "2026-12-26T15:00:00Z", { startedBy: TECH_2 }),
  };
  const reopened = addRun("in_progress", "2026-12-28T16:00:00Z", undefined, { ...onOs(os1), reopenedFromRunId: runs.replaced });

  const sources: MemoryOverviewSources = {
    checklists: {
      listRuns: async (tenantId: string) => (tenantId === ORG ? [...details.values()].map((item) => item.run) : []),
      getRun: async (tenantId: string, runId: string) => (tenantId === ORG ? details.get(runId) : undefined),
      getTemplateForRun: async (_tenantId: string, id: string) => [collection, delivery].find((item) => item.id === id),
    } as MemoryOverviewSources["checklists"],
    findWorkOrder: async (_tenantId, id) => workOrders.get(id),
    findProcess: async (_tenantId, id) => processes.get(id),
    findProfile: async (_tenantId, id) => ([PROFILE_1, TECH_1].includes(id) ? { id: PROFILE_1, userId: TECH_1, fullName: "Técnica Um" } : undefined),
  };
  const serviceFor = (reach: Reach = {}) =>
    new ChecklistOverviewService({
      overview: new InMemoryChecklistOverviewRepository(sources),
      checklists: sources.checklists,
      resolveWorkOrderService: async () => ({ readScopeFor: async () => reach.field, yardReadScopeFor: async () => reach.yardRead }),
      accessScopes: { listByUserForTenant: async () => (reach.scopes ?? [{ scope_type: "ORGANIZATION" }]) as never },
    });
  return { runs: { ...runs, reopened }, details, collection, serviceFor, os1, processId };
}

function actor(overrides: Partial<WorkOrderActorContext> = {}): WorkOrderActorContext {
  const permissions = ["checklist_runs:read", "checklist_runs:create", "work_orders:read", "impound:read"];
  return { tenantId: ORG, userId: randomUUID(), role: "manager", roles: ["manager"], permissions, ...overrides } as WorkOrderActorContext;
}

test("T04C-ROTA-UNICA o painel geral permite consultar a saída sem oferecer o executor genérico", async () => {
  const w = world();
  const record = w.details.get(w.runs.custody)!;
  w.details.set(w.runs.custody, { ...record, run: { ...record.run, role: "custody_exit" } });
  const service = w.serviceFor();
  assert.equal((await service.readRunOverview(actor(), w.runs.oldOpen)).canOpen, true);
  const exit = await service.readRunOverview(actor(), w.runs.custody);
  assert.equal(exit.runId, w.runs.custody);
  assert.equal(exit.canOpen, false);
});

test("PV-06 a vistoria de pátio leva ao processo dela, onde o termo é impresso, só para quem consulta a custódia", async () => {
  const w = world();
  const service = w.serviceFor();
  assert.equal((await service.readRunOverview(actor(), w.runs.custody)).processId, w.processId);
  const semCustodia = actor({ permissions: ["checklist_runs:read", "work_orders:read"] } as never);
  assert.equal((await service.readRunOverview(semCustodia, w.runs.custody)).processId, null);
  assert.equal((await service.readRunOverview(actor(), w.runs.oldOpen)).processId, null);
  assert.equal((await service.readRunOverview(actor(), w.runs.standalone)).processId, null);
});

const idsOf = (page: { items: readonly { runId: string }[] }) => page.items.map((item) => item.runId);
const sameSet = (actual: readonly string[], expected: readonly string[], message?: string) => assert.deepEqual([...actual].sort(), [...expected].sort(), message);

test("PV-01 cada número é o tamanho da lista que ele abre, com qualquer filtro e alcance", async () => {
  const w = world();
  const yardRead = { yardIds: [YARD_1], assignedToActor: { userId: TECH_1 } };
  const reaches: Reach[] = [{}, { yardRead, scopes: [{ scope_type: "YARD", yard_id: YARD_1 }] }, { field: { userId: TECH_2 } }];
  const filters: Query[] = [{}, { type: "towing_delivery" }, { yardId: YARD_1 }, { technicianId: TECH_1 }, { search: "os-0001" }, { search: "100%" }, { search: "abc-1d" }];
  for (const reach of reaches) {
    const service = w.serviceFor(reach);
    for (const filter of filters) {
      const who = actor({ userId: TECH_2 });
      const listed = async (extra: Query) => (await service.readOverview(who, { ...filter, ...extra, limit: "100" }, NOW)).items.length;
      for (const range of ["today", "7d"]) {
        const { counters, completedLast7Days, byType } = await service.readOverview(who, { ...filter, range }, NOW);
        const label = JSON.stringify({ reach, filter, range });
        assert.equal(counters.inProgress, await listed({ range, status: "in_progress" }), label);
        assert.equal(counters.pending, await listed({ range, status: "pending" }), label);
        assert.equal(counters.withDivergence, await listed({ range, status: "divergent" }), label);
        assert.equal(counters.completedToday, await listed({ range: "today", status: "completed" }), label);
        for (const { date, total } of completedLast7Days) assert.equal(total, await listed({ range: "7d", date }), `${label} ${date}`);
        if (!filter.type) for (const { type, total } of byType) assert.equal(total, await listed({ range, type }), `${label} ${type}`);
      }
    }
  }
});

test("PV-02 os números absolutos: abertas de qualquer dia, substituída e cancelada fora", async () => {
  const w = world();
  const service = w.serviceFor();
  const all = await service.readOverview(actor(), {}, NOW);
  assert.deepEqual(all.counters, { inProgress: 3, pending: 1, completedToday: 2, withDivergence: 2 });
  assert.deepEqual(all.byType.map(({ type, total }) => [type, total]), [["towing_collection", 7], ["towing_delivery", 2]]);
  const { tooOld, cancelled, replaced, ...visible } = w.runs;
  sameSet(idsOf(all), Object.values(visible));
  for (const hidden of [tooOld, cancelled, replaced]) assert.equal(idsOf(all).includes(hidden), false);
  // Filtrar a lista por situação não muda os blocos.
  assert.deepEqual((await service.readOverview(actor(), { status: "pending" }, NOW)).counters, all.counters);
});

test("PV-03 os 7 dias são os de São Paulo, e dia sem vistoria sai com zero", async () => {
  const w = world();
  const { completedLast7Days } = await w.serviceFor().readOverview(actor(), { range: "today" }, NOW);
  assert.deepEqual(completedLast7Days.map((day) => day.date), DAYS);
  assert.deepEqual(completedLast7Days.map((day) => day.total), [1, 0, 0, 1, 0, 1, 2]);
  const inDay = await w.serviceFor().readOverview(actor(), { range: "7d", date: "2026-12-28" }, NOW);
  assert.deepEqual(idsOf(inDay), [w.runs.yesterday], "23:59:59 de 28/12 em São Paulo já é dia 29 em UTC");
});

test("PV-04 quem é de um pátio vê as OS e a custódia dele, e da avulsa só a que fez", async () => {
  const w = world();
  const inYard = (yardId: string): Reach => ({ yardRead: { yardIds: [yardId], assignedToActor: { userId: "ninguem" } }, scopes: [{ scope_type: "YARD", yard_id: yardId }] });
  const { oldOpen, divergentToday, yesterday, firstDay, reopened, pending, today, custody, standalone } = w.runs;
  sameSet(idsOf(await w.serviceFor(inYard(YARD_1)).readOverview(actor(), {}, NOW)), [oldOpen, divergentToday, yesterday, firstDay, reopened]);
  sameSet(idsOf(await w.serviceFor(inYard(YARD_2)).readOverview(actor(), {}, NOW)), [pending, today, custody]);
  sameSet(idsOf(await w.serviceFor(inYard(YARD_2)).readOverview(actor({ userId: TECH_2 }), {}, NOW)), [pending, today, custody, standalone]);
  const service = w.serviceFor(inYard(YARD_1));
  const notFound = async (runId: string) => service.readRunOverview(actor(), runId).then(() => "leu", (error: ChecklistError) => [error.statusCode, error.reason, error.message]);
  assert.deepEqual(await notFound(today), [404, "checklist_run_not_found", "Checklist run not found."]);
  for (const runId of [custody, standalone, w.runs.cancelled, randomUUID()]) assert.deepEqual(await notFound(runId), await notFound(today));
  assert.equal((await service.readRunOverview(actor(), oldOpen)).runId, oldOpen);
});

test("CA-04W-2 Operador abre a vistoria de custódia visível com a chave de leitura", async () => {
  const w = world();
  const service = w.serviceFor({ scopes: [{ scope_type: "YARD", yard_id: YARD_2 }] });
  const operator = actor({
    role: "legacy_yard_operator",
    roles: ["legacy_yard_operator"],
    permissions: ["impound:read", "checklist_runs:read", "impound:yard_exit_checklist_execute"],
  });
  const detail = await service.readRunOverview(operator, w.runs.custody);
  assert.equal(detail.runId, w.runs.custody);
  assert.equal(detail.canOpen, true);
});

test("PV-05 técnico de campo só vê as próprias", async () => {
  const w = world();
  const technician = actor({ userId: TECH_1, role: "field_technician", roles: ["field_technician"] } as never);
  const service = w.serviceFor({ field: { userId: TECH_1, operatorProfileId: PROFILE_1 }, scopes: [] });
  const { oldOpen, divergentToday, yesterday, firstDay, reopened } = w.runs;
  sameSet(idsOf(await service.readOverview(technician, {}, NOW)), [oldOpen, divergentToday, yesterday, firstDay, reopened]);
  await assert.rejects(service.readRunOverview(technician, w.runs.today), (error: ChecklistError) => error.statusCode === 404);
});

test("PV-06 a placa só sai, e só se procura, para quem já a vê", async () => {
  const w = world();
  const service = w.serviceFor();
  const { oldOpen, custody } = w.runs;
  const find = async (who: WorkOrderActorContext, search: string) => (await service.readOverview(who, { search }, NOW)).items.length;
  const sees = actor();
  assert.deepEqual((await service.readRunOverview(sees, oldOpen)).vehicle, { plate: PLATE, model: "Fiat Uno", color: "Branco" });
  assert.equal((await service.readRunOverview(sees, custody)).vehicle.plate, "XYZ9K88");
  assert.equal(await find(sees, "abc-1d23"), 7);
  assert.equal(await find(sees, "xyz9"), 1);

  const without = actor({ permissions: ["checklist_runs:read"] } as never);
  const technician = actor({ role: "field_technician", roles: ["field_technician"], permissions: ["checklist_runs:read", "work_orders:read"] } as never);
  for (const who of [without, technician]) {
    for (const runId of [oldOpen, custody]) {
      const body = await service.readRunOverview(who, runId);
      assert.equal(body.vehicle.plate, null);
      assert.doesNotMatch(JSON.stringify(body), /ABC1D23|XYZ9K88/);
    }
    assert.equal(await find(who, "abc1d23"), 0);
    assert.equal(await find(who, "xyz9"), 0);
  }
});

test("PV-07 respondidos, avarias, fotos e assinatura saem do que foi gravado, sem endereço de armazenamento", async () => {
  const w = world();
  const runId = w.runs.oldOpen;
  const [observation, photo, damage, signature] = w.collection.components as [ChecklistTemplateComponent, ChecklistTemplateComponent, ChecklistTemplateComponent, ChecklistTemplateComponent];
  const empty = await w.serviceFor().readRunOverview(actor(), runId);
  assert.deepEqual([empty.answered, empty.total, empty.damages, empty.signature, empty.photos], [0, 4, 0, "missing", []], "a comparação não se responde");

  const base = { tenantId: ORG, runId, createdAt: new Date("2026-12-29T12:00:00Z") };
  const attachment = (componentId: string, metadata: Record<string, unknown>, minute: number) => ({
    ...base, id: randomUUID(), componentId, fileUrl: "s3://balde-secreto/caminho/foto.jpg", fileName: "nome-interno.jpg", mimeType: "image/jpeg",
    metadata, createdAt: new Date(Date.UTC(2026, 11, 29, 12, minute)),
  });
  const stored = attachment(photo.id, { storageKey: "chave/secreta.jpg", storageProvider: "s3", stage: "before" }, 1);
  const lost = attachment(photo.id, {}, 2);
  const seal = attachment(signature.id, { storageKey: "chave/assinatura.png", storageProvider: "s3" }, 3);
  w.details.set(runId, {
    run: w.details.get(runId)!.run,
    answers: [{ ...base, id: randomUUID(), componentId: observation.id, value: "", metadata: {}, updatedAt: NOW }],
    attachments: [lost, stored, seal],
    markers: [1, 2].map(() => ({ ...base, id: randomUUID(), componentId: damage.id, x: 1, y: 1, markerType: "damage", metadata: {} })),
    acknowledgements: [],
  });
  const full = await w.serviceFor().readRunOverview(actor(), runId);
  assert.deepEqual([full.answered, full.total, full.damages, full.signature], [3, 4, 2, "done"], "resposta vazia não conta");
  assert.deepEqual(full.photos, [
    { id: stored.id, label: "Frente do veículo", stage: "before", status: "available", takenAt: "2026-12-29T12:01:00.000Z" },
    { id: lost.id, label: "Frente do veículo", stage: null, status: "missing", takenAt: "2026-12-29T12:02:00.000Z" },
  ]);
  const overview = await w.serviceFor().readOverview(actor(), {}, NOW);
  const item = overview.items.find((entry) => entry.runId === runId)!;
  assert.deepEqual([item.answered, item.total], [full.answered, full.total]);
  for (const body of [full, overview]) assert.doesNotMatch(JSON.stringify(body), /balde-secreto|secreta|nome-interno|storage|fileUrl|bucket|tenant/i);
});

test("PV-08 as páginas percorrem a lista inteira, sem repetir nem pular", async () => {
  const w = world();
  const service = w.serviceFor();
  const whole = idsOf(await service.readOverview(actor(), { limit: "100" }, NOW));
  const walked: string[] = [];
  let cursor: string | null = "";
  while (cursor !== null) {
    const page: Awaited<ReturnType<typeof service.readOverview>> = await service.readOverview(actor(), { limit: "2", cursor }, NOW);
    assert.ok(page.items.length <= 2);
    walked.push(...idsOf(page));
    cursor = page.nextCursor;
  }
  assert.deepEqual(walked, whole);
  assert.equal(whole.length, 9);
});

test("PV-09 filtro inválido é recusado, e outra organização não vê nada", async () => {
  const w = world();
  const service = w.serviceFor();
  const invalid: Query[] = [{ range: "30d" }, { status: "cancelled" }, { date: "2026-13-40" }, { type: "outro" }, { yardId: "x" }, { cursor: "x" }, { limit: "0" }, { limit: "101" }];
  for (const query of invalid) {
    const field = Object.keys(query)[0];
    await assert.rejects(service.readOverview(actor(), query, NOW), (error: ChecklistError) => error.statusCode === 400 && error.reason === `invalid_${field}`, JSON.stringify(query));
  }
  const stranger = actor({ tenantId: OTHER_ORG } as never);
  const nothing = await service.readOverview(stranger, {}, NOW);
  assert.deepEqual([nothing.items, nothing.byType, nothing.nextCursor], [[], [], null]);
  assert.deepEqual(nothing.counters, { inProgress: 0, pending: 0, completedToday: 0, withDivergence: 0 });
  await assert.rejects(service.readRunOverview(stranger, w.runs.today), (error: ChecklistError) => error.statusCode === 404);
});
