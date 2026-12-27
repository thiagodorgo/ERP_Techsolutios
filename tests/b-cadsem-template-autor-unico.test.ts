import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryChecklistRepository } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";
import { ChecklistError } from "../src/modules/checklists/checklist.types.js";

const actor = { tenantId: "10000000-0000-4000-8000-000000000001", userId: "10000000-0000-4000-8000-000000000002" };
const input = { name: "Vistoria", type: "custom" as const, schema: {}, components: [] };

test("modelo manual grava autor e recusa nome ativo repetido no tenant", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const first = await service.createTemplate(actor, input);
  assert.equal(first.createdBy, actor.userId);
  await assert.rejects(service.createTemplate(actor, input), (error: unknown) => error instanceof ChecklistError && error.statusCode === 409 && error.reason === "template_name_exists");
});

test("nome inativo ou de outra organização não impede criação", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const first = await service.createTemplate(actor, input);
  const otherActor = { ...actor, tenantId: "10000000-0000-4000-8000-000000000003" };
  await service.createTemplate(otherActor, input);
  await service.updateTemplate(actor, first.id, { expectedUpdatedAt: first.updatedAt, status: "inactive" });
  const replacement = await service.createTemplate(actor, input);
  assert.notEqual(replacement.id, first.id);
});

test("criações concorrentes de mesmo nome admitem apenas uma", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const results = await Promise.allSettled([service.createTemplate(actor, input), service.createTemplate(actor, input)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.ok(rejected.reason instanceof ChecklistError);
  assert.equal(rejected.reason.statusCode, 409);
  assert.equal(rejected.reason.reason, "template_name_exists");
});

test("publicação sem aplicabilidade não altera o modelo", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const draft = await service.createTemplate(actor, {
    name: "Vistoria sem aplicabilidade", type: "custom", schema: {},
    components: [{ componentKey: "obs", type: "observation", label: "Observação", required: true, config: {}, validationRules: {}, visibilityRules: {} }],
  });
  await assert.rejects(service.publishTemplate(actor, draft.id, draft.updatedAt));
  assert.deepEqual(await service.getTemplate(actor, draft.id), draft);
});
