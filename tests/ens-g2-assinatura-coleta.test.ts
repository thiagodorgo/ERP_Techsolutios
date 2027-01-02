import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toChecklistTemplateComponentDto } from "../src/modules/checklists/checklist.dto.js";
import { InMemoryChecklistRepository } from "../src/modules/checklists/checklist.repository.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";
import { assertChecklistSignatureUpload, parseChecklistSignatureAnswer } from "../src/modules/checklists/checklist.signature.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { syncMobileChecklistActions } from "../src/modules/mobile/mobile-checklist-sync.js";

// D-56 (ensaio de 02/01): o app lê a vistoria por `GET /mobile/checklists/:id/render` e monta a assinatura com o papel que
// essa resposta traz. Sem o papel, ele assume o vistoriador, o servidor recusa a assinatura do responsável e a vistoria
// fica concluída sem ela. Aqui a resposta sai pelo mesmo DTO do render e volta pelo mesmo envio do app.
const APP_DEFAULT_ROLE = "inspector";

for (const definition of YARD_CHECKLIST_TEMPLATE_DEFINITIONS) {
  test(`D-56 · ${definition.name}: toda assinatura da coleta entra com o papel lido no render`, async () => {
    const repository = new InMemoryChecklistRepository();
    const reader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
    const service = new ChecklistService(repository, undefined, undefined, undefined, reader,
      new ImpoundService(new InMemoryImpoundRepository(), undefined, reader));
    const actor = {
      tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"] as const,
      permissions: ["checklist_runs:update", "checklist_runs:complete", "checklist_runs:execute_collection_exception"] as const,
      explicitPermissions: true,
    };
    const draft = await service.createTemplate(actor, {
      name: definition.name, type: "custom", schema: {},
      components: definition.components.filter((component) => component.type === "signature").map((component) => ({
        componentKey: component.key, type: component.type, label: component.label, required: false,
        config: { ...component.config }, validationRules: {}, visibilityRules: {},
      })),
    });
    const template = await service.publishTemplate(actor, draft.id, undefined, [
      { role: "collection", vehicleInspectionType: definition.vehicleInspectionType },
    ]);
    const { run } = await repository.createRun({
      tenantId: actor.tenantId, actorUserId: actor.userId, checklistId: template.id,
      role: "collection", collectionJustification: "Vistoria em campo indisponível.", answers: [],
    }, template);

    const rendered = template.components.map(toChecklistTemplateComponentDto);
    const roleOf = (field: (typeof rendered)[number]) =>
      (field as { metadata?: Record<string, string> }).metadata?.signatureRole ?? APP_DEFAULT_ROLE;
    const answer = (field: (typeof rendered)[number], role: string) => ({
      client_action_id: randomUUID(), type: "checklist.item_answer", local_created_at: new Date().toISOString(),
      payload: {
        run_id: run.id, component_id: field.id,
        value: JSON.stringify({ status: "signed", role, name: "Pessoa de Teste", attachmentId: `local-${field.id}` }),
      },
    });
    const send = (actions: readonly ReturnType<typeof answer>[]) => syncMobileChecklistActions(actor, { actions }, async () => service);

    // A proteção continua: papel trocado segue recusado.
    const responsible = rendered.find((field) => field.label === "Assinatura responsavel")!;
    const swapped = await send([answer(responsible, "inspector")]);
    assert.deepEqual(swapped.rejected.map((item) => item.error?.reason), ["signature_answer_invalid"]);

    const sent = await send(rendered.map((field) => answer(field, roleOf(field))));
    assert.deepEqual(sent.rejected.map((item) => item.error?.reason), [], "nenhuma assinatura é recusada");
    assert.equal(sent.accepted.length, rendered.length);
    assert.equal(roleOf(responsible), "responsible");

    // A imagem sobe depois com o mesmo papel da resposta.
    for (const component of template.components) {
      const field = rendered.find((item) => item.id === component.id)!;
      assert.doesNotThrow(() => assertChecklistSignatureUpload(component, "image/png",
        { signatureStatus: "signed", signatureRole: roleOf(field), signerName: "Pessoa de Teste" }));
    }

    const completed = await service.completeRun(actor, run.id, { hasDivergence: false });
    assert.equal(completed.run.status, "completed");
    const kept = completed.answers.map((item) => parseChecklistSignatureAnswer(item.value)?.role).sort();
    assert.deepEqual(kept, template.components.map((component) => String(component.config.signatureRole)).sort(),
      "a vistoria concluída guarda todas as assinaturas");
  });
}
