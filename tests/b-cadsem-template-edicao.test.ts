import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryChecklistRepository } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";

test("renomeação de modelo ativo não admite nome já usado", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const actor = { tenantId: "tenant", userId: "actor" };
  const input = { type: "custom" as const, schema: {}, components: [] };
  await service.createTemplate(actor, { ...input, name: "Primeiro" });
  const second = await service.createTemplate(actor, { ...input, name: "Segundo" });
  await assert.rejects(service.updateTemplate(actor, second.id, { expectedUpdatedAt: second.updatedAt, name: "Primeiro" }), { reason: "template_name_exists" });
});

test("modelo inativo pode receber nome de modelo ativo", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const actor = { tenantId: "tenant", userId: "actor" };
  const input = { type: "custom" as const, schema: {}, components: [] };
  await service.createTemplate(actor, { ...input, name: "Primeiro" });
  const second = await service.createTemplate(actor, { ...input, name: "Segundo" });
  const inactive = await service.updateTemplate(actor, second.id, { expectedUpdatedAt: second.updatedAt, status: "inactive" });
  const renamed = await service.updateTemplate(actor, second.id, { expectedUpdatedAt: inactive.updatedAt, name: "Primeiro" });
  assert.equal(renamed.name, "Primeiro");
});

test("reativar modelo com nome ativo repetido é recusado", async () => {
  const service = new ChecklistService(new InMemoryChecklistRepository());
  const actor = { tenantId: "tenant", userId: "actor" };
  const input = { type: "custom" as const, schema: {}, components: [] };
  const first = await service.createTemplate(actor, { ...input, name: "Mesmo" });
  const inactive = await service.updateTemplate(actor, first.id, { expectedUpdatedAt: first.updatedAt, status: "inactive" });
  await service.createTemplate(actor, { ...input, name: "Mesmo" });
  await assert.rejects(service.updateTemplate(actor, first.id, { expectedUpdatedAt: inactive.updatedAt, status: "draft" }), { reason: "template_name_exists" });
});
