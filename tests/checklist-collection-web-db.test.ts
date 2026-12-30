import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";

import { requestJson, suffix, withPostgresChecklistApi } from "./helpers/checklist-db-api.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

const connection = process.env.DATABASE_URL;

test("T-01/T-02/T-03/T-05/T-08: a coleta genérica exige a justificativa nas escritas e a projeta no detalhe", { skip: !connection }, async () => {
  await withPostgresChecklistApi(connection!, async ({ baseUrl, client, headers, tenantId }) => {
    const model = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
      method: "POST",
      headers,
      body: {
        name: `Coleta ${suffix()}`,
        type: "towing_collection",
        schema: {},
        components: [{ type: "observation", label: "Observação", required: false }],
      },
    });
    assert.equal(model.status, 201);
    const template = model.body.data;
    const published = await requestJson(baseUrl, `/api/v1/tenant/checklists/${template.id}/publish`, {
      method: "POST", headers,
      body: { expectedUpdatedAt: template.updatedAt, applicability: regraSemEfeito() },
    });
    assert.equal(published.status, 200);

    const user = await client.user.create({
      data: { tenant_id: tenantId, name: "Supervisor do teste", email: `supervisor-${suffix()}@example.com` },
    });
    const role = await client.role.create({
      data: { tenant_id: tenantId, key: "legacy_yard_supervisor", name: "Supervisor de pátio", scope: "tenant" },
    });
    await client.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
    await client.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
    });
    for (const key of ["checklist_runs:read", "checklist_runs:update", "checklist_runs:complete", "screen:operations.checklists", "screen:operations.checklistRun"]) {
      const permission = await client.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
      await client.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["legacy_yard_supervisor"] });
    const supervisor = { authorization: `Bearer ${token}`, "x-screen-path": "/operations/checklists" };
    const manager = { ...headers, "x-screen-path": "/operations/checklists" };

    const run = await client.checklistRun.create({
      data: {
        tenant_id: tenantId, template_id: template.id, template_version: published.body.data.version,
        role: "generic", execution_template_type: "towing_collection", status: "in_progress", started_by: user.id,
      },
    });
    const path = `/api/v1/mobile/checklist-runs/${run.id}`;
    const observed = await requestJson(baseUrl, `${path}/comparison`, { headers: supervisor });
    assert.equal(observed.status, 200);
    const patch = { answers: [{ componentId: published.body.data.components[0].id, value: "Sem avarias" }] };

    for (const [method, route, body] of [
      ["PATCH", path, patch],
      ["POST", `${path}/complete`, { hasDivergence: false }],
    ] as const) {
      const denied = await requestJson(baseUrl, route, { headers: supervisor, method, body });
      assert.deepEqual([denied.status, denied.body.error?.reason], [403, "collection_execution_permission_required"]);
    }
    assert.equal(observed.body.data.run.isCollectionException, true);
    const componentId = published.body.data.components[0].id;
    for (const [method, route, body] of [
      ["PATCH", path, { ...patch, collectionJustification: "Motivo enviado no campo errado." }],
      ["PATCH", path, { status: "cancelled" }],
      ["POST", `${path}/complete`, { hasDivergence: false }],
      ["POST", `${path}/markers`, { componentId, markerType: "damage", x: 0.5, y: 0.5 }],
      ["POST", `${path}/attachments`, { componentId, fileUrl: "/vistoria/foto.jpg" }],
      ["POST", `${path}/divergence`, { componentId, observation: "Avaria na frente", fileUrl: "/vistoria/foto.jpg" }],
      ["POST", `${path}/acknowledgement`, { message: "Ciência registrada" }],
    ] as const) {
      const missing = await requestJson(baseUrl, route, { headers: manager, method, body });
      assert.deepEqual([missing.status, missing.body.error?.reason], [409, "collection_justification_required"], `${method} ${route}`);
    }

    const form = new FormData();
    form.append("componentId", componentId);
    const upload = await fetch(`${baseUrl}${path}/attachments`, { method: "POST", headers: manager, body: form });
    assert.deepEqual([upload.status, (await upload.json()).error?.reason], [409, "collection_justification_required"]);

    const sync = await requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST", headers: manager,
      body: {
        client_batch_id: randomUUID(),
        actions: ["checklist.item_answer", "checklist.item_note"].map((type) => ({
          client_action_id: randomUUID(),
          type,
          local_created_at: "2026-12-29T12:00:00.000Z",
          payload: { run_id: run.id, component_id: componentId, value: "Sem avarias", note: "Checagem inicial" },
        })),
      },
    });
    assert.equal(sync.status, 200);
    assert.equal(sync.body.data.summary.accepted, 0);
    assert.equal(sync.body.data.summary.conflicts, 2);
    assert.deepEqual(
      sync.body.data.conflicts.map(({ error }: { error: { reason: string } }) => error.reason),
      ["collection_justification_required", "collection_justification_required"],
    );
    assert.deepEqual(await client.checklistRun.findUnique({ where: { id: run.id } }), run);
    assert.equal(await client.checklistRunAnswer.count({ where: { tenant_id: tenantId, run_id: run.id } }), 0);

    const reason = "Sem sinal para enviar a vistoria no local.";
    const recorded = await requestJson(baseUrl, `${path}/collection-justification`, {
      headers: manager, method: "POST", body: { reason },
    });
    assert.equal(recorded.status, 201);
    const replayRecorded = await requestJson(baseUrl, `${path}/collection-justification`, {
      headers: manager, method: "POST", body: { reason },
    });
    assert.equal(replayRecorded.status, 200);
    const conflict = await requestJson(baseUrl, `${path}/collection-justification`, {
      headers: manager, method: "POST", body: { reason: "Outra justificativa válida." },
    });
    assert.deepEqual([conflict.status, conflict.body.error?.reason], [409, "collection_justification_conflict"]);
    const audit = await client.auditLog.findMany({
      where: { tenant_id: tenantId, entity_id: run.id, action: "checklist_run.collection_justification_recorded" },
    });
    assert.equal(audit.length, 1);
    assert.doesNotMatch(JSON.stringify(audit[0].metadata), /Sem sinal para enviar/);
    const saved = await requestJson(baseUrl, path, { headers: manager, method: "PATCH", body: patch });
    assert.equal(saved.status, 200);
    const detail = await requestJson(baseUrl, `${path}/comparison`, { headers: supervisor });
    assert.equal(detail.body.data.run.collectionJustification.reason, reason);
    assert.equal(detail.body.data.run.collectionJustification.justifiedByName, "Gestora do checklist");
    assert.equal("justifiedBy" in detail.body.data.run.collectionJustification, false);
    assert.equal(detail.body.data.answers[0].value, "Sem avarias");

    const body = { checklistId: template.id, collectionJustification: reason, clientActionId: randomUUID() };
    const created = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", { headers: manager, method: "POST", body });
    assert.equal(created.status, 201);
    const replay = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", { headers: manager, method: "POST", body });
    assert.equal(replay.status, 201);
    assert.equal(replay.body.data.id, created.body.data.id);
    const divergent = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
      headers: manager, method: "POST", body: { ...body, collectionJustification: "Outro motivo para o mesmo pedido." },
    });
    assert.deepEqual([divergent.status, divergent.body.error?.reason], [409, "collection_start_conflict"]);
    assert.equal(await client.checklistRun.count({ where: { tenant_id: tenantId, template_id: template.id } }), 2);
  });
});
