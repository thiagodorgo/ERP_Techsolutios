import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { requestJson, suffix, withPostgresChecklistApi } from "./helpers/checklist-db-api.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";

const connection = process.env.DATABASE_URL;

test("J1-3: web e fila offline preservam a resposta atual e aceitam componentes distintos", { skip: !connection }, async () => {
  await withPostgresChecklistApi(connection!, async ({ baseUrl, headers }) => {
    const manager = { ...headers, "x-screen-path": "/operations/checklists" };
    const model = await requestJson(baseUrl, "/api/v1/tenant/checklists", {
      headers, method: "POST", body: {
        name: `Coleta · versões ${suffix()}`, type: "towing_collection", schema: {},
        components: ["Identificação", "Avarias", "Observações"].map((label) => ({ type: "observation", label, required: false })),
      },
    });
    assert.equal(model.status, 201, JSON.stringify(model.body));
    const published = await requestJson(baseUrl, `/api/v1/tenant/checklists/${model.body.data.id}/publish`, {
      headers, method: "POST", body: { expectedUpdatedAt: model.body.data.updatedAt, applicability: regraSemEfeito() },
    });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const [first, second, third] = published.body.data.components.map(({ id }: { id: string }) => id);
    const started = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
      headers: manager, method: "POST", body: {
        checklistId: model.body.data.id, collectionJustification: "Vistoria realizada sem sinal no local.",
      },
    });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const runId = started.body.data.id;
    const path = `/api/v1/mobile/checklist-runs/${runId}`;
    const patch = (...answers: { componentId: string; value: string; expectedVersion: string | null }[]) =>
      requestJson(baseUrl, path, { headers: manager, method: "PATCH", body: { answers } });
    const app = (componentId: string, value: string) => requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      headers: manager, method: "POST", body: {
        client_batch_id: randomUUID(), actions: [{
          client_action_id: randomUUID(), type: "checklist.item_answer", local_created_at: new Date().toISOString(),
          payload: { run_id: runId, component_id: componentId, value },
        }],
      },
    });

    const simultaneous = await Promise.all([
      app(first, "Identificação do app"),
      patch({ componentId: second, value: "Avaria confirmada na web", expectedVersion: null }),
    ]);
    assert.equal(simultaneous[0].body.data.summary.accepted, 1);
    assert.equal(simultaneous[1].status, 200);

    const staleWeb = await patch(
      { componentId: third, value: "Não pode entrar parcialmente", expectedVersion: null },
      { componentId: first, value: "Correção sobre retrato antigo", expectedVersion: null },
    );
    assert.equal(staleWeb.status, 409);
    assert.equal(staleWeb.body.error.current.value, "Identificação do app");
    const staleApp = await app(second, "Avaria em retrato antigo");
    assert.equal(staleApp.body.data.summary.conflicts, 1);
    assert.equal(staleApp.body.data.conflicts[0].error.reason, "checklist_answer_conflict");
    assert.equal(staleApp.body.data.conflicts[0].conflict.retriable, false);

    const current = await requestJson(baseUrl, `${path}/comparison`, { headers: manager });
    const answers = current.body.data.answers as { componentId: string; value: string; updatedAt: string }[];
    assert.deepEqual(Object.fromEntries(answers.map(({ componentId, value }) => [componentId, value])), {
      [first]: "Identificação do app", [second]: "Avaria confirmada na web",
    });
    const retry = await patch({ componentId: first, value: "Confirmada após revisão", expectedVersion: staleWeb.body.error.current.version });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.data.answers.find(({ componentId }: { componentId: string }) => componentId === first).value, "Confirmada após revisão");
  });
});

test("T-01/T-02/T-03/T-05/T-06/T-08: a coleta genérica exige a justificativa nas escritas e a projeta no detalhe", { skip: !connection }, async () => {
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
    // A concessão persistida mantém a prova do piso de perfil independente da presença da chave.
    for (const key of [
      "checklist_runs:read", "checklist_runs:update", "checklist_runs:complete",
      "checklist_runs:execute_collection_exception", "screen:operations.checklists", "screen:operations.checklistRun",
    ]) {
      const permission = await client.permission.upsert({ where: { key }, update: {}, create: { key, description: key } });
      await client.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["legacy_yard_supervisor"] });
    const supervisor = { authorization: `Bearer ${token}`, "x-screen-path": "/operations/checklists" };
    const manager = { ...headers, "x-screen-path": "/operations/checklists" };

    const supervisorStart = await requestJson(baseUrl, "/api/v1/mobile/checklist-runs", {
      headers: supervisor, method: "POST",
      body: { checklistId: template.id, collectionJustification: "Tentativa de criar coleta pela web." },
    });
    assert.deepEqual([supervisorStart.status, supervisorStart.body.error?.reason], [403, "collection_execution_permission_required"]);
    assert.equal(await client.checklistRun.count({ where: { tenant_id: tenantId, template_id: template.id } }), 0);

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
    const start = "/api/v1/mobile/checklist-runs";
    const body = { checklistId: template.id, collectionJustification: reason, clientActionId: randomUUID() };
    const justificationAudit = { tenant_id: tenantId, action: "checklist_run.collection_justification_recorded" };
    const usage = { tenant_id: tenantId, metric_key: "checklist_run.created" };
    const beforeUsage = await client.cloudUsageEvent.count({ where: usage });

    // A falha afeta só a auditoria da organização descartável deste teste.
    assert.match(tenantId, /^[0-9a-f-]{36}$/i);
    const fault = `test_collection_audit_${tenantId.replaceAll("-", "")}`;
    await client.$executeRawUnsafe(`
      ALTER TABLE audit_logs ADD CONSTRAINT ${fault}
      CHECK (tenant_id <> '${tenantId}'::uuid OR action <> 'checklist_run.collection_justification_recorded')
      NOT VALID
    `);
    try {
      const failedRecord = await requestJson(baseUrl, `${path}/collection-justification`, {
        headers: manager, method: "POST", body: { reason },
      });
      assert.equal(failedRecord.status, 500);
      assert.deepEqual(await client.checklistRun.findUnique({ where: { id: run.id } }), run);
      const failedStart = await requestJson(baseUrl, start, { headers: manager, method: "POST", body });
      assert.equal(failedStart.status, 500);
      assert.equal(await client.checklistRun.count({ where: { tenant_id: tenantId, template_id: template.id } }), 1);
      assert.equal(await client.auditLog.count({ where: justificationAudit }), 0);
      assert.equal(await client.cloudUsageEvent.count({ where: usage }), beforeUsage);
    } finally {
      await client.$executeRawUnsafe(`ALTER TABLE audit_logs DROP CONSTRAINT ${fault}`);
    }

    const recorded = await requestJson(baseUrl, `${path}/collection-justification`, {
      headers: manager, method: "POST", body: { reason },
    });
    assert.equal(recorded.status, 201);
    const instruments = [
      { componentId: "collection-odometer", value: 58_421 },
      { componentId: "collection-fuel-level", value: "half" },
    ].map(({ componentId, value }) => ({
      client_action_id: randomUUID(),
      type: "checklist.item_answer",
      local_created_at: new Date().toISOString(),
      payload: { run_id: run.id, component_id: componentId, value },
    }));
    const syncInstruments = () => requestJson(baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      headers: manager, method: "POST", body: { client_batch_id: randomUUID(), actions: instruments },
    });
    const instrumentResult = await syncInstruments();
    assert.equal(instrumentResult.status, 200, JSON.stringify(instrumentResult.body));
    assert.equal(instrumentResult.body.data.summary.accepted, 2, JSON.stringify(instrumentResult.body));
    const withInstruments = await client.checklistRun.findUniqueOrThrow({ where: { id: run.id } });
    assert.deepEqual(
      [withInstruments.collection_odometer_km, withInstruments.collection_fuel_level,
        withInstruments.collection_odometer_action_id, withInstruments.collection_fuel_action_id],
      [58_421, "half", instruments[0]!.client_action_id, instruments[1]!.client_action_id],
    );
    const { resetMobileChecklistSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-checklist-sync.js");
    resetMobileChecklistSyncRuntimeForTests();
    const instrumentReplay = await syncInstruments();
    assert.equal(instrumentReplay.body.data.summary.already_applied, 2, JSON.stringify(instrumentReplay.body));
    assert.deepEqual(await client.checklistRun.findUnique({ where: { id: run.id } }), withInstruments);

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

    const created = await requestJson(baseUrl, start, { headers: manager, method: "POST", body });
    assert.equal(created.status, 201);
    const replay = await requestJson(baseUrl, start, { headers: manager, method: "POST", body });
    assert.equal(replay.status, 201);
    assert.equal(replay.body.data.id, created.body.data.id);
    const divergent = await requestJson(baseUrl, start, {
      headers: manager, method: "POST", body: { ...body, collectionJustification: "Outro motivo para o mesmo pedido." },
    });
    assert.deepEqual([divergent.status, divergent.body.error?.reason], [409, "collection_start_conflict"]);
    assert.equal(await client.checklistRun.count({ where: { tenant_id: tenantId, template_id: template.id } }), 2);

    const createdId = created.body.data.id;
    assert.equal(await client.auditLog.count({ where: { ...justificationAudit, entity_id: createdId } }), 1);
    assert.equal(await client.cloudUsageEvent.count({ where: { ...usage, source_id: createdId } }), 1);

    const createdPath = `${start}/${createdId}`;
    const completed = await requestJson(baseUrl, `${createdPath}/complete`, {
      headers: manager, method: "POST", body: { hasDivergence: false },
    });
    assert.equal(completed.status, 200);
    const closedRun = await client.checklistRun.findUniqueOrThrow({ where: { id: createdId } });
    assert.equal(closedRun.collection_justification, reason);
    assert.ok(closedRun.collection_justified_by && closedRun.collection_justified_at);

    const reopenReason = "Conferir uma avaria que ficou fora do laudo.";
    const reopened = await requestJson(baseUrl, `${createdPath}/reopen`, {
      headers: manager, method: "POST", body: { reason: reopenReason },
    });
    assert.equal(reopened.status, 201);
    const successor = reopened.body.data.run;
    assert.equal(successor.reopenedFromRunId, createdId);
    assert.equal(successor.reopenReason, reopenReason);
    const successorPath = `${start}/${successor.id}`;
    const changed = await requestJson(baseUrl, successorPath, {
      headers: manager, method: "PATCH", body: { answers: [{ componentId, value: "Avaria lateral" }] },
    });
    assert.equal(changed.status, 200);
    assert.equal(await client.auditLog.count({ where: { ...justificationAudit, entity_id: successor.id } }), 0);

    const immutableOriginal = await requestJson(baseUrl, createdPath, {
      headers: manager, method: "PATCH", body: patch,
    });
    assert.equal(immutableOriginal.status, 409);
    assert.deepEqual(await client.checklistRun.findUnique({ where: { id: createdId } }), closedRun);
    const receipt = await requestJson(baseUrl, start, { headers: manager, method: "POST", body });
    assert.equal(receipt.status, 201);
    assert.equal(receipt.body.data.id, createdId);
  });
});

test("T-04 · CA-04: a fila de coleta sobrevive à reatribuição e ao reinício da API", { skip: !connection }, async () => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  const { montarSessaoReal, novaOrganizacao, desmontarSessaoReal } = await import("./helpers/users-seg-desativado-sessao.js");
  const { garantirPatioDaOs, novaPessoa } = await import("./helpers/work-order-yard.js");
  const { TODOS_OS_MODULOS } = await import("./helpers/san3-18-modulos.js");
  const { JPEG_BYTES, PNG_BYTES } = await import("./helpers/upload-fixtures.js");
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  let runtimeUrl = connection!;
  const h = await montarSessaoReal(connection!, {
    criarCliente: (url) => {
      runtimeUrl = url;
      return createPrismaClient(url);
    },
  });
  let api: Awaited<ReturnType<typeof startCollectionApi>> | undefined;
  try {
    const { tenantId } = await novaOrganizacao(h, "coleta-fila");
    const tenant = { tenant_id: tenantId };
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    const { yardId } = await garantirPatioDaOs(h.admin, tenantId);
    const administrador = await novaPessoa(h, tenantId, "tenant_admin", "empresa");
    const gestor = await novaPessoa(h, tenantId, "manager", "empresa");
    const legado = await novaPessoa(h, tenantId, "field_technician", "empresa");
    const misto = await novaPessoa(h, tenantId, "technician", "empresa");
    const papelGestao = await h.admin.role.findFirstOrThrow({ where: { ...tenant, key: "manager" } });
    await h.admin.userRoleAssignment.create({ data: { ...tenant, user_id: misto.userId, role_id: papelGestao.id } });
    const atual = await misto.entrarNovamente();
    api = await startCollectionApi(runtimeUrl);
    let baseUrl = api.baseUrl;

    const call = async (headers: Record<string, string>, method: string, route: string, status: number, body?: unknown) => {
      const response = await requestJson(baseUrl, `/api/v1${route}`, { method, headers, body });
      assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(response.body)}`);
      return response.body.data;
    };
    const model = await call(administrador.headers, "POST", "/tenant/checklists", 201, {
      name: `Coleta na fila ${suffix()}`, type: "towing_collection", schema: {},
      components: [
        { type: "observation", label: "Estado do veículo", required: true },
        { type: "signature", label: "Assinatura do condutor", required: true },
        { type: "photo_upload", label: "Foto da coleta", required: false },
      ],
    });
    const published = await call(administrador.headers, "POST", `/tenant/checklists/${model.id}/publish`, 200, {
      expectedUpdatedAt: model.updatedAt, applicability: regraSemEfeito(),
    });
    const [observation, signatureField, photoField] = published.components as Array<{ id: string }>;
    assert.ok(observation && signatureField && photoField);
    const signed = `data:image/png;base64,${PNG_BYTES.toString("base64")}`;
    const dispatches = "/operations/dispatches";
    const runs = "/mobile/checklist-runs";
    const queue = "/mobile/sync/checklist-actions";
    const createAndDispatch = async (title: string) => {
      const os = await call(gestor.headers, "POST", "/work-orders", 201, {
        title, yardId, service_details: { is_vehicle: false }, checklistId: model.id,
      });
      const dispatch = await call(gestor.headers, "POST", dispatches, 201, {
        workOrderId: os.id, operatorUserId: legado.userId, idempotencyKey: randomUUID(),
      });
      const downloaded = await call(legado.headers, "GET", `${runs}?workOrderId=${os.id}&roleAware=1`, 200);
      assert.equal(downloaded.length, 1);
      const [run] = downloaded;
      const detail = await call(legado.headers, "GET", `${runs}/${run.id}/comparison`, 200);
      assert.equal(detail.run.collectionJustification, null);
      assert.equal(detail.run.isCollectionException, true);
      const stored = await h.admin.checklistRun.findUniqueOrThrow({ where: { id: run.id } });
      assert.equal(stored.execution_template_type, "towing_collection");
      assert.equal(stored.collection_justification, null);
      assert.equal(await h.admin.checklistRunAnswer.count({ where: { ...tenant, run_id: run.id } }), 0);
      return { os, dispatch, run };
    };

    const coleta = await createAndDispatch("Coleta a reatribuir");
    const segunda = await createAndDispatch("Coleta que continua na fila");
    const action = (type: string, payload: Record<string, unknown>) => ({
      client_action_id: randomUUID(), type, local_created_at: new Date().toISOString(), payload,
    });
    const answer = (runId: string, value: string) =>
      action("checklist.item_answer", { run_id: runId, component_id: observation.id, value });
    const sync = (headers: Record<string, string>, actions: readonly ReturnType<typeof action>[]) =>
      call(headers, "POST", queue, 200, { client_batch_id: randomUUID(), actions });
    const oldQueuedAnswer = answer(coleta.run.id, "Resposta ainda na fila do ex-técnico");
    const eligible = answer(segunda.run.id, "Resposta da OS que continua atribuída");
    const storedByOldDriver = action("checklist.item_answer", {
      run_id: coleta.run.id, component_id: signatureField.id, value: signed,
    });
    const photoQueued = action("checklist_attachment.attach", {
      run_id: coleta.run.id, field_id: photoField.id, local_att_id: randomUUID(), file_name: "coleta.jpg", mime_type: "image/jpeg",
    });
    const first = await sync(legado.headers, [storedByOldDriver, photoQueued]);
    assert.equal(first.accepted[0]?.client_action_id, storedByOldDriver.client_action_id);
    const runPath = `${runs}/${coleta.run.id}`;
    const descriptor = first.accepted[1]?.attachment;
    assert.deepEqual(descriptor, {
      local_att_id: photoQueued.payload.local_att_id, component_id: photoField.id, file_name: "coleta.jpg",
      status: "pending_binary_upload", upload_endpoint: `/api/v1${runPath}/attachments`,
    });
    assert.equal(await h.admin.checklistAttachment.count({ where: { ...tenant, run_id: coleta.run.id } }), 0);
    const photo = new FormData();
    photo.set("componentId", photoField.id);
    photo.set("file", new Blob([new Uint8Array(JPEG_BYTES)], { type: "image/jpeg" }), "coleta.jpg");
    const upload = await fetch(baseUrl + descriptor.upload_endpoint, {
      method: "POST", headers: legado.headers, body: photo,
    });
    assert.equal(upload.status, 201);
    const uploaded = (await upload.json()).data;

    const reassign = await call(gestor.headers, "PATCH", `${dispatches}/${coleta.dispatch.id}/reassign`, 200, {
      operatorUserId: atual.userId,
    });
    assert.equal(reassign.operatorUserId, atual.userId);
    const downloaded = await call(atual.headers, "GET", `${runs}?workOrderId=${coleta.os.id}&roleAware=1`, 200);
    assert.deepEqual(downloaded.map(({ id }: { id: string }) => id), [coleta.run.id]);

    await api.close();
    api = await startCollectionApi(runtimeUrl);
    baseUrl = api.baseUrl;

    const replay = await sync(legado.headers, [storedByOldDriver, oldQueuedAnswer, eligible]);
    assert.deepEqual(replay.already_applied.map(({ client_action_id }: { client_action_id: string }) => client_action_id), [storedByOldDriver.client_action_id]);
    assert.deepEqual(replay.accepted.map(({ client_action_id }: { client_action_id: string }) => client_action_id), [eligible.client_action_id]);
    assert.deepEqual(replay.conflicts.map((item: { client_action_id: string; conflict: { conflict_type: string }; error: { reason: string } }) =>
      [item.client_action_id, item.conflict.conflict_type, item.error.reason]),
    [[oldQueuedAnswer.client_action_id, "assignment_changed_pending_review", "not_assigned_to_actor"]]);
    assert.equal(replay.summary.rejected, 0);

    const validAnswer = answer(coleta.run.id, "Veículo recolhido sem avaria nova");
    const validComplete = action("checklist_run.complete", { run_id: coleta.run.id, has_divergence: false });
    const accepted = await sync(atual.headers, [validAnswer, validComplete]);
    const ids = [validAnswer.client_action_id, validComplete.client_action_id];
    assert.deepEqual(accepted.accepted.map(({ client_action_id }: { client_action_id: string }) => client_action_id), ids);

    await api.close();
    api = await startCollectionApi(runtimeUrl);
    baseUrl = api.baseUrl;
    const repeated = await sync(atual.headers, [validAnswer, validComplete]);
    assert.deepEqual(repeated.already_applied.map(({ client_action_id }: { client_action_id: string }) => client_action_id), ids);
    assert.equal(repeated.summary.accepted, 0);

    const detail = await call(atual.headers, "GET", `${runPath}/comparison`, 200);
    assert.equal(detail.run.status, "completed");
    assert.equal(detail.run.collectionJustification, null);
    assert.deepEqual(detail.answers.map(({ value }: { value: string }) => value).sort(), [signed, validAnswer.payload.value].sort());
    assert.deepEqual(detail.attachments.map(({ id }: { id: string }) => id), [uploaded.id]);
    const file = await fetch(baseUrl + uploaded.fileUrl, { headers: atual.headers });
    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.from(JPEG_BYTES));

    const related = { ...tenant, related_entity_type: "work_order", related_entity_id: coleta.os.id };
    const persisted = await h.admin.checklistRun.findMany({ where: related, select: { id: true } });
    assert.deepEqual(persisted, [{ id: coleta.run.id }]);
    await api.close();
    api = undefined;
    assert.equal(await h.admin.cloudUsageEvent.count({ where: { ...tenant, metric_key: "checklist_run.created", source_id: coleta.run.id } }), 1);
    assert.equal(await h.admin.cloudUsageEvent.count({ where: { ...tenant, metric_key: "checklist_run.completed", source_id: coleta.run.id } }), 1);
  } finally {
    try { await api?.close(); } finally { await desmontarSessaoReal(h); }
  }
});

// Cada instância termina antes da seguinte. O único estado compartilhado é o persistido
// no PostgreSQL e no armazenamento local das fotos. A configuração chega pelo ambiente.
async function startCollectionApi(databaseUrl: string) {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
    import { createApp } from "./src/app.ts";
    import { createCoreSaasService } from "./src/modules/core-saas/index.ts";
    import { prisma } from "./src/database/prisma.ts";
    import { configureAttachmentScannerForTests } from "./src/modules/attachments/attachment.storage.ts";
    import { FakeEvidenceScanner } from "./src/modules/evidence/evidence-storage.ts";
    import { drainCloudUsageBestEffortForTests } from "./src/modules/cloud-usage/cloud-usage.service.ts";

    configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
    const server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1", () => {
      process.send(server.address().port);
    });
    process.once("disconnect", () => server.close(async (error) => {
      if (error) throw error;
      await drainCloudUsageBestEffortForTests();
      await prisma.$disconnect();
    }));
  `], {
    env: { ...process.env, DATABASE_URL: databaseUrl, CORE_SAAS_PERSISTENCE: "prisma" },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const ended = once(child, "exit");
  try {
    const port = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(45_000) }).then(([port]) => port),
      ended.then(([code]) => { throw new Error(`API de coleta encerrou antes de iniciar (código ${code})`); }),
    ]);
    assert.equal(typeof port, "number");
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      async close() {
        if (child.connected) child.disconnect();
        const deadline = setTimeout(() => child.kill(), 15_000);
        try {
          const [code] = await ended;
          assert.equal(code, 0, "a instância HTTP encerrou e descarregou os eventos pendentes");
        } finally {
          clearTimeout(deadline);
        }
      },
    };
  } catch (error) {
    child.kill();
    await ended.catch(() => {});
    throw error;
  }
}
