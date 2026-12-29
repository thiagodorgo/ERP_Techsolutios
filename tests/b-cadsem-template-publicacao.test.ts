import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryChecklistRepository } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";

test("publicar modelo inativo não admite nome ativo repetido", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const actor = { tenantId: "tenant", userId: "actor" };
  const input = { type: "custom" as const, schema: {}, components: [{ componentKey: "obs", type: "observation" as const, label: "Obs", required: true, config: {}, validationRules: {}, visibilityRules: {} }] };
  const first = await service.createTemplate(actor, { ...input, name: "Mesmo" });
  const inactive = await service.updateTemplate(actor, first.id, { expectedUpdatedAt: first.updatedAt, status: "inactive" });
  await service.createTemplate(actor, { ...input, name: "Mesmo" });
  await assert.rejects(service.publishTemplate(actor, first.id, inactive.updatedAt), { reason: "template_name_exists" });
});

test("publicação recusada por falta de componentes preserva o modelo", async () => {
  const repository = new InMemoryChecklistRepository();
  const service = new ChecklistService(repository);
  const actor = { tenantId: "tenant", userId: "actor" };
  const template = await service.createTemplate(actor, { name: "Vazio", type: "custom", schema: {}, components: [] });
  await assert.rejects(service.publishTemplate(actor, template.id, template.updatedAt), { reason: "components_required" });
  const after = await repository.getTemplate(actor.tenantId, template.id);
  assert.equal(after?.status, template.status);
  assert.equal(after?.version, template.version);
  assert.equal(after?.publishedAt, template.publishedAt);
});

const actor = { tenantId: "tenant", userId: "actor" };
const component = { componentKey: "obs", type: "observation" as const, label: "Obs", required: true, config: {}, validationRules: {}, visibilityRules: {} };
const draftInput = (name: string) => ({ name, type: "custom" as const, schema: {}, components: [component] });
const carro = { role: "custody_yard" as const, vehicleInspectionType: "CAR" };
const reachOfYard = async () => ({
  organizationWide: false,
  branchIds: new Set<string>(),
  yardIds: new Set(["patio-a"]),
  teamIds: new Set<string>(),
  authorityIds: new Set<string>(),
});

test("publicação grava a aplicabilidade junto; republicar não conflita consigo mesma", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const draft = await service.createTemplate(actor, draftInput("Entrada"));
  const published = await service.publishTemplate(actor, draft.id, draft.updatedAt, [carro]);
  assert.equal(published.status, "published");
  await service.publishTemplate(actor, draft.id, published.updatedAt, [carro]);
  const rules = await service.listApplicabilityRules(actor);
  assert.deepEqual(rules.map((rule) => [rule.templateId, rule.role, rule.vehicleInspectionType]), [[draft.id, "custody_yard", "CAR"]]);
});

test("aplicabilidade incompleta ou já ocupada recusa e nada muda", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const first = await service.createTemplate(actor, draftInput("Primeiro"));
  await service.publishTemplate(actor, first.id, first.updatedAt, [carro]);
  const second = await service.createTemplate(actor, draftInput("Segundo"));
  const moto = { role: "custody_yard" as const, vehicleInspectionType: "MOTORCYCLE" };
  await assert.rejects(service.publishTemplate(actor, second.id, second.updatedAt, [moto, carro]), { reason: "applicability_bucket_conflict" });
  await assert.rejects(service.publishTemplate(actor, second.id, second.updatedAt, [{ role: "custody_yard" }]), { reason: "applicability_incomplete" });
  await assert.rejects(service.publishTemplate(actor, second.id, second.updatedAt, [{}]), { reason: "applicability_incomplete" });
  assert.deepEqual(await service.getTemplate(actor, second.id), second);
  assert.equal((await service.listApplicabilityRules(actor)).length, 1);
});

test("regra só aponta para modelo publicado e a última de um publicado não se desativa", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const draft = await service.createTemplate(actor, draftInput("Modelo"));
  await assert.rejects(service.createApplicabilityRule(actor, { ...carro, templateId: draft.id }), { reason: "template_not_published" });
  await service.publishTemplate(actor, draft.id, draft.updatedAt, [carro]);
  const [only] = await service.listApplicabilityRules(actor);
  await assert.rejects(service.updateApplicabilityRule(actor, only.id, { isActive: false }), { reason: "applicability_incomplete" });
  await service.createApplicabilityRule(actor, { role: "custody_exit", vehicleInspectionType: "CAR", templateId: draft.id });
  assert.equal((await service.updateApplicabilityRule(actor, only.id, { isActive: false })).isActive, false);
});

test("alcance por pátio: restrito declara só no pátio dele", async () => {
  const repository = new InMemoryChecklistRepository();
  const whole = new ChecklistService(repository);
  const restricted = new ChecklistService(repository, undefined, undefined, reachOfYard);
  const draft = await whole.createTemplate(actor, draftInput("Pátio"));
  await assert.rejects(restricted.publishTemplate(actor, draft.id, draft.updatedAt, [carro]), { reason: "applicability_organization_scope_required" });
  await assert.rejects(restricted.publishTemplate(actor, draft.id, draft.updatedAt, [{ ...carro, yardId: "patio-b" }]), { reason: "yard_not_found" });
  assert.deepEqual(await whole.getTemplate(actor, draft.id), draft);
  await restricted.publishTemplate(actor, draft.id, draft.updatedAt, [{ ...carro, yardId: "patio-a" }]);
  const other = await whole.createApplicabilityRule(actor, { ...carro, yardId: "patio-b", templateId: draft.id });
  assert.deepEqual((await restricted.listApplicabilityRules(actor)).map((rule) => rule.yardId), ["patio-a"]);
  await assert.rejects(restricted.updateApplicabilityRule(actor, other.id, { isActive: false }), { reason: "applicability_rule_not_found" });
});

test("regra parada de modelo fora de uso não volta a valer", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const draft = await service.createTemplate(actor, draftInput("Fora de uso"));
  const published = await service.publishTemplate(actor, draft.id, draft.updatedAt, [carro, { role: "custody_exit", vehicleInspectionType: "CAR" }]);
  const [first] = await service.listApplicabilityRules(actor);
  await service.updateApplicabilityRule(actor, first.id, { isActive: false });
  await service.updateTemplate(actor, draft.id, { expectedUpdatedAt: published.updatedAt, status: "inactive" });
  await assert.rejects(service.updateApplicabilityRule(actor, first.id, { isActive: true }), { reason: "template_not_published" });
});

test("a vistoria só nasce em alvo que o servidor confere, também para quem vê a organização inteira", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const person = { tenantId: "tenant", userId: "actor", roles: ["tenant_admin" as const], permissions: ["checklist_runs:create"] };
  const draft = await service.createTemplate(actor, draftInput("Alvo"));
  await service.publishTemplate(actor, draft.id, draft.updatedAt, [carro]);
  const open = (target: Record<string, string>) => service.createRun(person, { checklistId: draft.id, answers: [], ...target });
  await assert.rejects(open({ relatedEntityType: "work_order", relatedEntityId: "7d0a6c1e-0000-4000-8000-000000000001" }), { statusCode: 404 });
  for (const target of [{ relatedEntityType: "work_order" }, { relatedEntityId: "x" }, { relatedEntityType: "impound_process", relatedEntityId: "x" }]) {
    await assert.rejects(open(target), { reason: "checklist_run_target_invalid" });
  }
  assert.equal((await service.listRuns(actor)).length, 0);
  assert.ok((await open({})).id);
});
