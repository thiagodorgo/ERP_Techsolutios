import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { MobileDispatchSyncResponse } from "../src/modules/mobile/mobile-dispatch-sync.js";
import type { MobileWorkOrderSyncResponse } from "../src/modules/mobile/mobile-work-order-sync.js";
import { requestJson } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { regraSemEfeito } from "./helpers/regra-de-publicacao.js";
import {
  aceitarRevisado, COMPLETO, desmontarMundoTriagem, linhasDa, montarMundoTriagem, noConsole,
  noPortal, novaCredencial, pedir, pessoa,
} from "./helpers/triagem-mundo.js";
import { JPEG_BYTES } from "./helpers/upload-fixtures.js";

const databaseUrl = process.env.DATABASE_URL;
const orderActions = "/api/v1/mobile/sync/work-order-actions";
const dispatches = "/api/v1/operations/dispatches";
const plate = "MTE1S19";

function data<T>(response: { status: number; body: { data?: unknown } }, status = 200): T {
  assert.equal(response.status, status, JSON.stringify(response.body));
  assert.ok(response.body.data);
  return response.body.data as T;
}

test("M10-08 08c DB: chamado a custódia fecha uma única cadeia após queda e replay", {
  skip: !databaseUrl && "backend-postgres fornece banco migrado",
}, async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  assert.ok(databaseUrl);
  const m = await montarMundoTriagem(databaseUrl);
  t.after(() => desmontarMundoTriagem(m));
  const { admin, client, baseUrl } = m.h;
  const tenant = { tenant_id: m.org };
  assert.deepEqual(await client.$queryRaw`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `, [{ rolsuper: false, rolbypassrls: false }]);

  const credential = await novaCredencial(m, m.unidade);
  assert.equal((await pedir(m, credential, { ...COMPLETO, plate })).status, 200);
  const requests = await linhasDa(m, credential);
  assert.equal(requests.length, 1);
  assert.equal((await aceitarRevisado(m, m.gestor, requests[0].id)).status, 200);
  const [received] = await linhasDa(m, credential);
  const orderId = received.work_order_id;
  assert.ok(orderId);
  const order = { ...tenant, work_order_id: orderId };

  const driver = await pessoa(m, "field_technician", "empresa");
  const intakePermission = await ensurePermission(admin, "mobile:tow:intake");
  await admin.userPermissionGrant.create({ data: {
    ...tenant, user_id: driver.userId, permission_id: intakePermission.id,
    effect: "allow", reason: "Liberação nominal para o ensaio",
    created_by: m.gestor.userId, updated_by: m.gestor.userId,
  } });
  const dispatchInput = { workOrderId: orderId, operatorUserId: driver.userId, idempotencyKey: randomUUID() };
  const attempts = await Promise.all([0, 1].map(() => requestJson(baseUrl, dispatches, {
    method: "POST", headers: m.gestor.headers, body: dispatchInput,
  })));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 201], JSON.stringify(attempts));
  const [dispatchId, replayedDispatchId] = attempts.map((response) => data<{ id: string }>(response, response.status).id);
  assert.equal(dispatchId, replayedDispatchId);

  const accept = data<MobileDispatchSyncResponse>(await requestJson(baseUrl, "/api/v1/mobile/sync/dispatch-actions", {
    method: "POST", headers: driver.headers,
    body: { client_batch_id: randomUUID(), actions: [{
      client_action_id: randomUUID(), type: "field_dispatch_decision",
      payload: { dispatch_id: dispatchId, decision: "accept", expected_status: "assigned" },
    }] },
  }));
  assert.deepEqual(accept.results.map(({ status }) => status), ["applied"]);
  assert.equal(accept.results[0].dispatch?.work_order_id, orderId);

  const transition = async (status: string) => {
    const current = await admin.workOrder.findFirstOrThrow({ where: { ...tenant, id: orderId } });
    if (current.status === status) return;
    data(await requestJson(m.h.baseUrl, `/api/v1/work-orders/${orderId}/status`, {
      method: "PATCH", headers: driver.headers, body: { status },
    }));
  };
  const sync = async (action: Record<string, unknown>) =>
    data<MobileWorkOrderSyncResponse>(await requestJson(m.h.baseUrl, orderActions, {
      method: "POST", headers: driver.headers,
      body: { client_batch_id: randomUUID(), actions: [action] },
    }));

  await transition("accepted");
  await transition("on_route");
  const arrival = await sync({
    client_action_id: randomUUID(), type: "work_order.status_change",
    payload: { work_order_id: orderId, status: "on_site", checkin_confirmation: { last_digits: "19" } },
  });
  assert.equal(arrival.accepted[0]?.work_order_id, orderId, JSON.stringify(arrival));
  await transition("in_progress");

  const { createDefaultChecklistService } = await import("../src/modules/checklists/checklist.service.js");
  const checklists = await createDefaultChecklistService();
  const checklistActor = { tenantId: m.org, userId: m.gestor.userId };
  const template = await checklists.createTemplate(checklistActor, {
    name: "Vistoria de coleta sintética", type: "towing_collection", schema: {},
    components: [{
      type: "observation", label: "Observações", required: false, config: {}, validationRules: {}, visibilityRules: {},
    }],
  });
  await checklists.publishTemplate(checklistActor, template.id, undefined, regraSemEfeito());
  // A vistoria da coleta nasce do despacho e quem preenche é o guincheiro no app, sem a exceção da web.
  const collection = await checklists.provisionDispatchRun(checklistActor, {
    checklistId: template.id, clientRunKey: randomUUID(), relatedEntityType: "work_order", relatedEntityId: orderId, role: "collection",
  });
  const { configureAttachmentScannerForTests, resetAttachmentScannerForTests } = await import("../src/modules/attachments/attachment.storage.js");
  const { FakeEvidenceScanner } = await import("../src/modules/evidence/evidence-storage.js");
  configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
  t.after(resetAttachmentScannerForTests);
  const [component] = template.components;
  assert.ok(component);
  await t.test("T-C07: a foto da coleta sobrevive ao reenvio e chega com a mesma OS", async () => {
    const route = "/api/v1/mobile/checklist-runs/" + collection.id + "/attachments";
    const where = { ...tenant, run_id: collection.id, component_id: component.id };
    const upload = () => {
      const form = new FormData();
      form.set("componentId", component.id);
      form.set("file", new Blob([new Uint8Array(JPEG_BYTES)], { type: "image/jpeg" }), "coleta.jpg");
      return fetch(m.h.baseUrl + route, { method: "POST", headers: driver.headers, body: form });
    };

    configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "failed" }));
    const unavailable = await upload();
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).error.reason, "scan_unavailable");
    assert.equal(await admin.checklistAttachment.count({ where }), 0);

    configureAttachmentScannerForTests(new FakeEvidenceScanner({ status: "clean" }));
    const storedResponse = await upload();
    const stored = data<{ id: string; runId: string; componentId: string; fileUrl: string }>(
      { status: storedResponse.status, body: await storedResponse.json() }, 201,
    );
    assert.deepEqual([stored.runId, stored.componentId], [collection.id, component.id]);
    assert.equal(stored.fileUrl, route + "/" + stored.id + "/download");
    const downloaded = await fetch(m.h.baseUrl + stored.fileUrl, { headers: driver.headers });
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), Buffer.from(JPEG_BYTES));
    assert.equal(await admin.checklistAttachment.count({ where }), 1);
  });
  const collectionReceipt = data<{ accepted: Array<{ client_action_id: string }> }>(
    await requestJson(m.h.baseUrl, "/api/v1/mobile/sync/checklist-actions", {
      method: "POST", headers: driver.headers,
      body: { client_batch_id: randomUUID(), actions: [{
        client_action_id: `collection-${collection.id}`, type: "checklist_run.complete",
        local_created_at: new Date().toISOString(),
        payload: { run_id: collection.id, has_divergence: false },
      }] },
    }),
  );
  assert.equal(collectionReceipt.accepted[0]?.client_action_id, `collection-${collection.id}`, JSON.stringify(collectionReceipt));
  const yardArrival = await sync({
    client_action_id: randomUUID(), type: "work_order.yard_arrival",
    payload: { work_order_id: orderId },
  });
  assert.equal(yardArrival.accepted[0]?.work_order_id, orderId, JSON.stringify(yardArrival));
  assert.equal(await admin.workOrderEvent.count({ where: { ...order, event_type: "work_order_yard_arrival" } }), 1);

  const intake = {
    client_action_id: randomUUID(), type: "work_order.tow_complete_with_intake",
    payload: {
      work_order_id: orderId, version: "tow_intake_v1", drv_number: "DRV-M10",
      vehicle: { plate, brand: "Marca", model: COMPLETO.vehicle.model, color: COMPLETO.vehicle.color },
      driver: { name: "Motorista sintético", document: "11122233344", phone: "11999998888" },
      owner: { name: COMPLETO.ownerName, document: "55566677788", phone: "11977776666" },
      call: { origin: COMPLETO.location, destination: "Pátio 1" },
    },
  };
  const readIntake = async () => ({
    order: await admin.workOrder.findFirstOrThrow({ where: { ...tenant, id: orderId } }),
    receipts: await admin.towIntakeActionReceipt.findMany({
      where: { ...tenant, actor_user_id: driver.userId, client_action_id: intake.client_action_id },
    }),
    completions: await admin.workOrderEvent.count({ where: { ...order, event_type: "work_order_completed" } }),
    approvals: await admin.operationalApproval.count({ where: order }),
    financialItems: await admin.workOrderFinancialItem.count({ where: order }),
  });

  const before = await readIntake();
  const failed = await sync({ ...intake, payload: { ...intake.payload, amount: "100.00" } });
  assert.equal(failed.rejected.length, 1, JSON.stringify(failed));
  assert.equal(failed.rejected[0].client_action_id, intake.client_action_id);
  assert.deepEqual(await readIntake(), before);

  const first = await fetch(m.h.baseUrl + orderActions, {
    method: "POST",
    headers: { ...driver.headers, "content-type": "application/json" },
    body: JSON.stringify({ client_batch_id: randomUUID(), actions: [intake] }),
  });
  assert.equal(first.status, 200);
  assert.ok(first.body);
  assert.equal(first.bodyUsed, false);
  // Os cabeçalhos confirmam que houve resposta. Cancela o corpo antes de ler o recibo.
  await first.body.cancel();
  const after = await readIntake();
  assert.equal(after.order.status, "completed");
  assert.equal(after.receipts.length, 1);
  assert.equal(after.completions - before.completions, 1);
  assert.equal(after.approvals - before.approvals, 1);
  assert.equal(after.financialItems, before.financialItems);

  // A primeira gravação ocorreu; simula o cliente que perdeu a resposta e reenvia após reiniciar.
  const { resetMobileWorkOrderSyncRuntimeForTests } = await import("../src/modules/mobile/mobile-work-order-sync.js");
  resetMobileWorkOrderSyncRuntimeForTests();
  await t.test("T-C03: reenvio da pré-entrada conserva o recibo durável e os efeitos da mesma sessão", async () => {
    const replay = await sync(intake);
    assert.deepEqual(replay.accepted, []);
    assert.deepEqual(replay.already_applied.map(({ client_action_id, type, status, work_order_id }) => ({
      client_action_id, type, status, work_order_id,
    })), [{
      client_action_id: intake.client_action_id, type: intake.type, status: "already_applied", work_order_id: orderId,
    }]);
    assert.deepEqual(await readIntake(), after);
  });
  await t.test("T-C03: mesma ação com conteúdo divergente conflita no recibo durável", async () => {
    resetMobileWorkOrderSyncRuntimeForTests();
    const conflict = await sync({
      ...intake,
      payload: { ...intake.payload, drv_number: "DRV-M10-ALTERADO" },
    });
    assert.deepEqual(conflict.accepted, []);
    assert.deepEqual(conflict.already_applied, []);
    assert.deepEqual(conflict.rejected, []);
    assert.deepEqual(conflict.conflicts.map(({ client_action_id, status, work_order_id, error }) => ({
      client_action_id, status, work_order_id, reason: error?.reason,
    })), [{
      client_action_id: intake.client_action_id,
      status: "conflict",
      work_order_id: orderId,
      reason: "tow_intake_payload_mismatch",
    }]);
    assert.deepEqual(await readIntake(), after);
  });

  const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
  const { reconcileTenantRemovals } = await import("../src/modules/impound/impound.reconcile.service.js");
  const impound = await createDefaultImpoundService();
  await reconcileTenantRemovals(client, m.org, impound, new Date());
  assert.equal(await reconcileTenantRemovals(client, m.org, impound, new Date()), 0);
  const linkedProcess = { ...tenant, service_order_id: orderId };
  const custody = await admin.impoundProcess.findFirstOrThrow({ where: linkedProcess });
  assert.equal(custody.yard_id, m.p1);
  assert.equal(custody.vehicle_plate, plate);

  const yardOperator = await pessoa(m, "legacy_yard_operator", { patios: [m.p1] });
  const path = `/api/v1/impound-processes/${custody.id}`;
  const headers = { ...yardOperator.headers, "x-screen-path": `/patios/processos/${custody.id}` };
  const reception = (method: string, suffix: string, body?: Record<string, unknown>) =>
    requestJson(m.h.baseUrl, path + suffix, { method, headers, body });
  data(await reception("POST", "/transitions", { to: "RECEPTION" }));
  data(await reception("PUT", "/inspection", { inspected_at: new Date().toISOString(), expected_draft_revision: "vistoria-nova" }));
  const inspection = await reception("GET", "/inspection");
  assert.equal(inspection.status, 200, JSON.stringify(inspection.body));
  const draft = inspection.body as { draftRevision: string; requiredSets: string[] };
  await t.test("T-C02: recusa de custódia antes da vistoria completa preserva processo e eventos", async () => {
    const readCustody = async () => ({
      process: await admin.impoundProcess.findFirstOrThrow({ where: { ...linkedProcess, id: custody.id } }),
      events: await admin.custodyEvent.findMany({
        where: { ...tenant, process_id: custody.id }, orderBy: { id: "asc" },
      }),
    });
    const beforeCustody = await readCustody();
    const refused = await reception("POST", "/transitions", { to: "ACTIVE_CUSTODY" });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error?.reason, "reception_inspection_incomplete");
    assert.deepEqual(await readCustody(), beforeCustody);
  });
  let revision = draft.draftRevision;
  for (const fields of [
    { bodywork_state: "Sem avarias" }, { paint_state: "Sem riscos" }, { tires_state: "Em bom estado" },
    { internal_objects: "Nenhum" }, { missing_equipment: "Nenhum" },
  ]) {
    revision = data<{ draftRevision: string }>(await reception("PUT", "/inspection", {
      ...fields, expected_draft_revision: revision,
    })).draftRevision;
  }
  assert.ok(draft.requiredSets.length > 0);
  for (const position of draft.requiredSets) {
    const photo = new FormData();
    photo.set("stage", "ENTRY");
    photo.set("position", position);
    photo.set("client_action_id", randomUUID());
    photo.set("file", new Blob([new Uint8Array(JPEG_BYTES)], { type: "image/jpeg" }), "vistoria.jpg");
    const response = await fetch(`${m.h.baseUrl}${path}/inspection/photos`, { method: "POST", headers, body: photo });
    assert.equal(response.status, 201, await response.text());
  }
  data(await reception("POST", "/inspection/complete", {}));
  data(await reception("POST", "/reception-documents/confirm", { paper: ["trv"], version: 0 }));
  data(await reception("POST", "/transitions", { to: "ACTIVE_CUSTODY" }));
  const consoleProcess = data<{ id: string; status: string; yardId: string; vehiclePlate: string }>(await reception("GET", ""));
  const portal = data<{ items: Array<{ processId: string; status: string; yardId: string; vehiclePlate: string }> }>(
    await noPortal(m, credential, "GET", "/impound-queue?limit=20&offset=0"),
  );
  const identity = { processId: custody.id, status: "ACTIVE_CUSTODY", yardId: m.p1, vehiclePlate: plate };
  assert.deepEqual({ processId: consoleProcess.id, status: consoleProcess.status, yardId: consoleProcess.yardId, vehiclePlate: consoleProcess.vehiclePlate }, identity);
  assert.deepEqual(portal.items.map(({ processId, status, yardId, vehiclePlate }) => ({
    processId, status, yardId, vehiclePlate,
  })), [identity]);
  const finalRequests = await linhasDa(m, credential);
  assert.deepEqual(finalRequests.map(({ id, work_order_id }) => ({ id, work_order_id })), [
    { id: requests[0].id, work_order_id: orderId },
  ]);
  assert.equal(await admin.workOrder.count({ where: tenant }), 1);
  const finalDispatches = await admin.fieldDispatch.findMany({ where: order });
  assert.deepEqual(finalDispatches.map(({ id, operator_user_id }) => ({ id, operator_user_id })), [
    { id: dispatchId, operator_user_id: driver.userId },
  ]);
  assert.equal(await admin.impoundProcess.count({ where: tenant }), 1);
  assert.equal(await admin.checklistAttachment.count({
    where: { ...tenant, run_id: collection.id, component_id: component.id },
  }), 1);
});
