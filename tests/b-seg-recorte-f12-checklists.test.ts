import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

import { InMemoryChecklistRepository } from "../src/modules/checklists/checklist.repository.js";
import { createChecklistRouter } from "../src/modules/checklists/checklist.routes.js";
import { ChecklistService } from "../src/modules/checklists/checklist.service.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundChecklistLinkRepositoryForTests, ImpoundChecklistLinkService } from "../src/modules/impound/impound.checklist-link.service.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { getMemoryImpoundRepositoryForTests, ImpoundService } from "../src/modules/impound/impound.service.js";
import { syncMobileChecklistActions } from "../src/modules/mobile/mobile-checklist-sync.js";

const missingRun = {
  statusCode: 404,
  code: "CHECKLIST_RUN_NOT_FOUND",
  reason: "checklist_run_not_found",
  message: "Checklist run not found.",
};

async function setup(role: "custody_yard" | "custody_exit", actorRole: "manager" | "field_technician" | "operator" | "legacy_yard_operator") {
  const tenantId = randomUUID();
  const actor = {
    tenantId,
    userId: randomUUID(),
    roles: [actorRole] as const,
    permissions: actorRole === "operator" || actorRole === "legacy_yard_operator"
      ? ROLE_PERMISSIONS[actorRole]
      : ["impound:yard_checklist_create", "checklist_runs:update", "checklist_runs:complete"] as const,
    explicitPermissions: true,
  };
  const organization = { ...actor, userId: randomUUID(), roles: ["manager"] as const };
  const yardA = randomUUID();
  const yardB = randomUUID();
  const profileId = randomUUID();
  const processes = new InMemoryImpoundRepository();
  let yardInReach = yardA;
  const reader: UserAccessScopeReader = {
    listByUserForTenant: async (userId) =>
      userId === organization.userId
        ? [{ scope_type: "ORGANIZATION" }]
        : [{ scope_type: "YARD", yard_id: yardInReach }],
  };
  const repository = new InMemoryChecklistRepository();
  const service = new ChecklistService(repository, undefined, undefined, undefined, reader, new ImpoundService(processes, undefined, reader));
  const template = await service.createTemplate(organization, {
    name: "Vistoria de custódia",
    type: "custom",
    schema: {},
    components: [{ componentKey: "nota", type: "observation", label: "Nota", required: false, config: {}, validationRules: {}, visibilityRules: {} }],
  });
  const published = await service.publishTemplate(organization, template.id, undefined, [{ role, vehicleInspectionType: "CAR" }]);
  const componentId = published.components[0]!.id;
  const actionId = randomUUID();
  const create = async (yardId: string) => {
    const process = await processes.createProcess({
      tenantId, yardId, profileId, originAuthority: "Autoridade de teste", vehicleUnidentified: true,
      createdBy: actor.userId, updatedBy: actor.userId,
      openingEvent: { type: "STATUS_CHANGE", payload: {}, occurredAt: new Date(), actorId: actor.userId },
    });
    return (await repository.createRun({
      tenantId, actorUserId: actor.userId, checklistId: published.id, role,
      relatedEntityType: "impound_process", relatedEntityId: process.id,
      answers: [{ componentId, value: "Nota original", metadata: { sync_client_action_id: actionId } }],
    }, published)).run;
  };
  const a = await create(yardA);
  const b = await create(yardB);
  return { service, repository, actor, organization, a, b, componentId, actionId, moveReachToYardB: () => { yardInReach = yardB; } };
}

test("CA-04W-2 leitura da entrada do próprio pátio preserva o alcance e a escrita", async () => {
  const { service, repository, actor, a, b, componentId } = await setup("custody_yard", "manager");
  const server = express().use(express.json(), createChecklistRouter(async () => service)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const runPath = `/mobile/checklist-runs/${a.id}`;
    const externalUserId = randomUUID();
    const call = async (
      path: string, method = "GET", body?: object, role = "legacy_yard_operator", tenantId = actor.tenantId,
    ) => {
      const response = await fetch(base + path, {
        method,
        headers: {
          "x-tenant-id": tenantId, "x-user-id": tenantId === actor.tenantId ? actor.userId : externalUserId,
          "x-role": role, "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };

    const detail = await call(runPath + "/comparison");
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.data.run.id, a.id);
    assert.equal(detail.body.data.template.components[0].id, componentId);
    assert.equal(detail.body.data.answers[0].value, "Nota original");
    assert.equal((await call(`/mobile/checklists/${a.templateId}/render`)).status, 200);
    const missingPhoto = await call(runPath + `/attachments/${randomUUID()}/download`);
    assert.equal(missingPhoto.status, 404);
    assert.equal(missingPhoto.body.error.reason, "checklist_attachment_not_found");

    const otherYard = await call(`/mobile/checklist-runs/${b.id}/comparison`);
    const otherTenant = await call(runPath + "/comparison", "GET", undefined, "legacy_yard_operator", randomUUID());
    for (const reply of [otherYard, otherTenant]) {
      assert.equal(reply.status, 404);
      assert.equal(reply.body.error.reason, missingRun.reason);
    }

    const before = await repository.getRun(actor.tenantId, a.id);
    const input = { answers: [{ componentId, value: "Nota editada" }] };
    assert.equal((await call("/mobile/checklist-runs", "POST", { checklistId: a.templateId, answers: [] })).status, 403);
    // O operador agora preenche e conclui; a testemunha sem escrita continua sendo viewer.
    assert.equal((await call(runPath, "PATCH", input, "viewer")).status, 403);
    assert.equal((await call(runPath + "/complete", "POST", {}, "viewer")).status, 403);
    assert.deepEqual(await repository.getRun(actor.tenantId, a.id), before);

    const created = await call("/mobile/checklist-runs", "POST", { checklistId: a.templateId, answers: [] }, "legacy_yard_supervisor");
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.status, "in_progress");
    const updated = await call(runPath, "PATCH", input, "legacy_yard_supervisor");
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.data.answers[0].value, "Nota editada");
    const completed = await call(runPath + "/complete", "POST", {}, "legacy_yard_supervisor");
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.equal(completed.body.data.run.status, "completed");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

for (const role of ["custody_yard", "custody_exit"] as const) {
  for (const actorRole of role === "custody_yard"
    ? ["manager", "field_technician", "operator", "legacy_yard_operator"] as const
    : ["manager", "field_technician"] as const) {
    const suffix = `${role} / ${actorRole}`;
    test(`T-F12-SVC/read ${suffix}`, async () => {
      const { service, actor, organization, a, b } = await setup(role, actorRole);
      await assert.rejects(service.getRunWithinReach(actor, b.id), missingRun);
      await assert.rejects(service.getRunWithinReach(actor, randomUUID()), missingRun);
      await assert.rejects(service.getComparison(actor, b.id), missingRun);
      await assert.rejects(service.getAttachmentDownload(actor, b.id, randomUUID()), missingRun);
      assert.equal((await service.getRunWithinReach(actor, a.id)).run.id, a.id);
      assert.equal((await service.getComparison(actor, a.id)).run.id, a.id);
      assert.equal((await service.getRunWithinReach(organization, b.id)).run.id, b.id);
    });

    test(`T-F12-SVC/mutate ${suffix}`, async () => {
      const { service, repository, actor, organization, a, b, componentId } = await setup(role, actorRole);
      const before = await repository.getRun(actor.tenantId, b.id);
      const input = { answers: [{ componentId, value: "Nota editada", metadata: {} }] };
      await assert.rejects(service.updateRun(actor, b.id, input), missingRun);
      await assert.rejects(service.createMarker(actor, b.id, { componentId, x: 0.4, y: 0.5, markerType: "risco", metadata: {} }), missingRun);
      await assert.rejects(service.createAttachment(actor, b.id, { componentId, fileUrl: "https://example.invalid/foto.jpg", metadata: {} }), missingRun);
      await assert.rejects(service.registerDivergence(actor, b.id, { componentId, observation: "Avaria", metadata: {} }), missingRun);
      await assert.rejects(service.acknowledgeRun(actor, b.id, { message: "Ciente", metadata: {} }), missingRun);
      await assert.rejects(service.completeRun(actor, b.id, { hasDivergence: false }), missingRun);
      assert.deepEqual(await repository.getRun(actor.tenantId, b.id), before);
      const completed = await repository.completeRun(actor.tenantId, b.id, actor.userId, "completed", { meterCompletion: false });
      await assert.rejects(service.reopenRun(actor, b.id, { reason: "Ajuste da vistoria" }), missingRun);
      assert.deepEqual(await repository.getRun(actor.tenantId, b.id), completed);
      assert.equal((await service.updateRun(actor, a.id, input)).answers[0]?.value, "Nota editada");
      assert.equal((await service.completeRun(actor, a.id, { hasDivergence: false })).run.status, "completed");
      const reopened = await service.reopenRun(organization, b.id, { reason: "Ajuste da vistoria" });
      assert.equal(reopened.previousRunId, b.id);
      assert.equal(reopened.run.run.reopenedFromRunId, b.id);
    });

    test(`T-F12-SVC/sync ${suffix}`, async () => {
      const { service, repository, actor, a, b, componentId, actionId } = await setup(role, actorRole);
      const before = await repository.getRun(actor.tenantId, b.id);
      const payload = (runId: string) => ({
        actions: [{
          client_action_id: actionId, type: "checklist.item_answer",
          local_created_at: "2026-12-26T00:00:00Z", payload: { run_id: runId, component_id: componentId, value: "Nota original" },
        }],
      });
      const sync = (runId: string) => syncMobileChecklistActions(actor, payload(runId), async () => service);
      const denied = await sync(b.id);
      const absent = await sync(randomUUID());
      assert.deepEqual(denied.rejected[0]?.error, absent.rejected[0]?.error);
      assert.equal(denied.rejected[0]?.error?.reason, missingRun.reason);
      assert.deepEqual(await repository.getRun(actor.tenantId, b.id), before);
      assert.equal((await sync(a.id)).already_applied.length, 1);
    });
  }
}

test("T-F12-SVC/sync-receipt — recibo existente respeita o alcance atual", async () => {
  const { service, actor, a, b, componentId, actionId, moveReachToYardB } = await setup("custody_yard", "field_technician");
  const payload = (runId: string) => ({
    actions: [{
      client_action_id: actionId, type: "checklist.item_answer", local_created_at: "2026-12-26T00:00:00Z",
      payload: { run_id: runId, component_id: componentId, value: "Nota original" },
    }],
  });
  const sync = (runId: string) => syncMobileChecklistActions(actor, payload(runId), async () => service);
  assert.equal((await sync(a.id)).already_applied.length, 1);
  moveReachToYardB();
  for (const runId of [a.id, b.id]) {
    const result = await sync(runId);
    assert.equal(result.rejected[0]?.error?.reason, missingRun.reason);
    assert.equal(result.rejected[0]?.server_state, undefined);
    assert.equal(result.already_applied.length, 0);
    assert.equal(result.conflicts.length, 0);
  }
});

test("T-F12-SVC/wire — sem leitor, a porta falha antes de consultar a vistoria", async () => {
  const repository = new InMemoryChecklistRepository();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"] as const };
  const read = test.mock.method(repository, "getRun");
  const readByKey = test.mock.method(repository, "getRunByClientKey");
  const readTemplate = test.mock.method(repository, "getTemplate");
  const processes = new InMemoryImpoundRepository();
  const service = new ChecklistService(repository, undefined, undefined, undefined, undefined, new ImpoundService(processes));
  const unavailable = { statusCode: 503, reason: "scope_reader_unavailable" };
  const runId = randomUUID();
  await assert.rejects(service.getRunWithinReach(actor, runId), unavailable);
  await assert.rejects(service.getRunForReplay(actor, runId), unavailable);
  await assert.rejects(service.updateRun(actor, runId, { answers: [] }), unavailable);
  await assert.rejects(service.findRunByClientKey(actor, runId), unavailable);
  await assert.rejects(service.createRun(actor, { checklistId: randomUUID(), answers: [] }), unavailable);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(readByKey.mock.callCount(), 0);
  assert.equal(readTemplate.mock.callCount(), 0);
  read.mock.restore();
  readByKey.mock.restore();
  readTemplate.mock.restore();
});

// O alcance da vistoria é o da porta que lista e cria: filial, UOP ou pátio (b-leg-m02-03, T-04).
for (const dimension of ["uop", "branch", "yard"] as const) {
  test(`T-F12-SVC/reach ${dimension} — cria, lê, responde, marca, anexa e conclui; fora do alcance 404`, async () => {
    const tenantId = randomUUID();
    const actor = {
      tenantId,
      userId: randomUUID(),
      roles: ["field_technician"] as const,
      permissions: ["impound:yard_checklist_create", "checklist_runs:update", "checklist_runs:complete"] as const,
      explicitPermissions: true,
    };
    const organization = { ...actor, userId: randomUUID(), roles: ["manager"] as const };
    const target = { uop: randomUUID(), branch: randomUUID(), yard: randomUUID() };
    const reader: UserAccessScopeReader = {
      listByUserForTenant: async (userId) =>
        userId === organization.userId
          ? [{ scope_type: "ORGANIZATION" }]
          : [dimension === "yard" ? { scope_type: "YARD", yard_id: target.yard } : { scope_type: "BRANCH", branch_id: target[dimension] }],
    };
    const repository = new InMemoryChecklistRepository();
    const links = getMemoryImpoundChecklistLinkRepositoryForTests();
    const custody = new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, reader);
    const service = new ChecklistService(repository, undefined, undefined, undefined, reader, custody);
    const yardService = new ImpoundChecklistLinkService(links, async () => service, reader);
    const template = await service.createTemplate(organization, {
      name: "Vistoria de entrada",
      type: "custom",
      schema: {},
      components: [{ componentKey: "nota", type: "observation", label: "Nota", required: false, config: {}, validationRules: {}, visibilityRules: {} }],
    });
    const published = await service.publishTemplate(organization, template.id, undefined, [{ role: "custody_yard", vehicleInspectionType: "CAR" }]);
    const componentId = published.components[0]!.id;
    links.registerYardTemplateForTests(tenantId, "CAR", "custody_yard", published.id);
    const register = (location: { uopId: string; branchId: string; yardId: string }) => {
      const id = randomUUID();
      links.registerYardProcessForTests(tenantId, id, "CAR", location);
      return id;
    };
    const own = register({ uopId: target.uop, branchId: target.branch, yardId: target.yard });
    const other = register({ uopId: randomUUID(), branchId: randomUUID(), yardId: randomUUID() });
    const create = (who: typeof actor | typeof organization, processId: string) =>
      yardService.createYardChecklistRunFromSync(who, { processId, phase: "entry", clientActionId: randomUUID() });

    const created = await create(actor, own);
    assert.equal(created.kind, "created");
    if (created.kind === "conflict") return;
    const runId = created.run.id;
    assert.equal((await service.getRunWithinReach(actor, runId)).run.id, runId);
    assert.equal((await service.getRunForReplay(actor, runId)).run.id, runId);
    assert.equal((await service.getComparison(actor, runId)).run.id, runId);
    await service.updateRun(actor, runId, { answers: [{ componentId, value: "Nota", metadata: {} }] });
    await service.createMarker(actor, runId, { componentId, x: 0.4, y: 0.5, markerType: "risco", metadata: {} });
    await service.createAttachment(actor, runId, { componentId, fileUrl: "https://example.invalid/foto.jpg", metadata: {} });
    assert.equal((await service.completeRun(actor, runId, { hasDivergence: false })).run.status, "completed");

    await assert.rejects(create(actor, other), { statusCode: 404 });
    const outside = await create(organization, other);
    if (outside.kind === "conflict") return assert.fail("a organização cria a vistoria do outro pátio");
    const b = outside.run.id;
    const before = await repository.getRun(tenantId, b);
    for (const door of [
      () => service.getRunWithinReach(actor, b),
      () => service.getRunForReplay(actor, b),
      () => service.getComparison(actor, b),
      () => service.getAttachmentDownload(actor, b, randomUUID()),
      () => service.updateRun(actor, b, { answers: [{ componentId, value: "X", metadata: {} }] }),
      () => service.createMarker(actor, b, { componentId, x: 0.4, y: 0.5, markerType: "risco", metadata: {} }),
      () => service.createAttachment(actor, b, { componentId, fileUrl: "https://example.invalid/foto.jpg", metadata: {} }),
      () => service.completeRun(actor, b, { hasDivergence: false }),
    ]) await assert.rejects(door(), missingRun);
    assert.deepEqual(await repository.getRun(tenantId, b), before);

    // Outra organização com o mesmo recorte: inexistente.
    await assert.rejects(service.getRunWithinReach({ ...actor, tenantId: randomUUID() }, runId), missingRun);
  });
}
