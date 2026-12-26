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
