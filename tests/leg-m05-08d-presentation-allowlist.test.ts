// B-LEG-M05-08d — T-A03 do plano: a resposta e a auditoria das ações sobre a reapresentação só levam o que está na lista
// permitida. Em memória a auditoria não grava; o teste liga a gravação e entrega ao singleton um escritor falso que só
// captura (nenhum banco, molde de `charging-m03-03-audit.test.ts`). O motivo, o comprovante e o conteúdo corrigido
// nunca aparecem na trilha.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Request } from "express";
import { storedPresentationProof } from "./helpers/presentation-proof.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.DATABASE_URL ??= "postgresql://auditoria-falsa:x@127.0.0.1:9/nenhum"; // nunca conecta: o escritor é falso

const SENTINEL = "SENTINELA-MOTIVO-M0508D";
const DTO_KEYS = ["createdAt", "dueAt", "id", "presentedAt", "processId", "releaseId", "updatedAt", "version", "voidReason", "voidedAt"];
type Captured = { action: string; entity: string; entity_id: string | null; tenant_id: string; metadata: Record<string, unknown> };
const captured: Captured[] = [];
(globalThis as { prisma?: unknown }).prisma = {
  $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
    $executeRaw: async () => 1,
    auditLog: { create: async ({ data }: { data: Captured }) => { captured.push(data); return { id: randomUUID(), ...data, created_at: new Date() }; } },
  }),
};

test("M05-08a T-A03: resposta e auditoria das ações respeitam a lista permitida", async () => {
  const [{ env }, impound, notifications, presentations, { PresentationController }, { getMemoryUserAccessScopeStoreForTests }] = await Promise.all([
    import("../src/config/env.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/impound/impound.notifications.service.js"),
    import("../src/modules/impound/impound.presentation.service.js"),
    import("../src/modules/impound/impound.presentation.controller.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"),
  ]);
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: ["impound:read", "impound:transition", "release:process"] };
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId: actor.tenantId, userId: actor.userId, actorUserId: actor.userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  const service = presentations.createMemoryPresentationService(notifications.createMemoryNotificationService());
  const controller = new PresentationController(async () => service);
  const request = (params: Record<string, string>, body?: unknown, method = "POST") => ({
    params, body, method, query: {}, tenantContext: actor, ip: "127.0.0.1", header: () => undefined,
  }) as unknown as Request;
  const release = (): ImpoundProcess => {
    const now = new Date();
    const row: ImpoundProcess = {
      id: randomUUID(), tenantId: actor.tenantId, vehiclePlate: "TST1A23", vehicleUnidentified: false, profileId: randomUUID(),
      status: "RELEASED_FOR_REPAIR", originAuthority: "Autoridade de teste", custodySeqHead: 0, createdAt: now, updatedAt: now,
    };
    impound.getMemoryImpoundRepositoryForTests().seedProcessForTests(row);
    presentations.getMemoryPresentationRepositoryForTests().registerForRepairReleaseForTests({
      id: randomUUID(), tenantId: row.tenantId, processId: row.id, kind: "FOR_REPAIR", status: "AUTHORIZED", repairDeadline: new Date("2026-12-10T12:00:00.000Z"),
    });
    return row;
  };

  const previous = env.CORE_SAAS_PERSISTENCE;
  (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma"; // liga só a gravação da auditoria
  try {
    const first = release();
    const second = release();
    const created = (await controller.create(request({ processId: first.id }))).data;
    const target = { processId: first.id, presentationId: created.id };
    const patched = (await controller.correct(request(target, { due_at: "2026-12-20T12:00:00.000Z", reason: SENTINEL, expected_version: 1 }, "PATCH"))).data;
    const versioned = (await controller.correct(request(target, { patch: { dueAt: "2026-12-21T12:00:00.000Z" }, reason: SENTINEL, expectedVersion: 2 }))).data;
    const proofId = await storedPresentationProof(actor.tenantId, created.id);
    const completed = (await controller.complete(request(target, { occurredAt: new Date().toISOString(), reason: SENTINEL, proofId, expected_version: 3 }))).data;
    const other = (await controller.create(request({ processId: second.id }))).data;
    const otherProof = await storedPresentationProof(actor.tenantId, other.id);
    const voided = (await controller.void(request({ processId: second.id, presentationId: other.id },
      { occurredAt: new Date().toISOString(), reason: SENTINEL, proofId: otherProof, expected_version: 1 }))).data;

    for (const dto of [created, patched, versioned, completed, voided]) {
      assert.deepEqual(Object.keys(dto).sort(), DTO_KEYS);
      assert.ok(![actor.tenantId, actor.userId, proofId, otherProof].some((secret) => JSON.stringify(dto).includes(secret)));
    }
    const listed = (await controller.list(request({}, undefined, "GET"))).body.items;
    assert.equal(listed.length, 2);
    for (const item of listed) {
      assert.deepEqual(Object.keys(item).sort(), [...DTO_KEYS, "notification", "overdue", "state", "vehicle"].sort());
      assert.deepEqual(Object.keys(item.vehicle).sort(), ["brand", "color", "model", "plate"]);
    }

    // O envelope comum do serviço de auditoria fica fora: compara-se só o que a ação acrescenta.
    const own = (row: Captured) => Object.fromEntries(Object.entries(row.metadata)
      .filter(([key]) => ["processId", "presentationId", "version", "previousVersion", "changedFields"].includes(key)));
    assert.deepEqual(captured.map((row) => [row.action, row.entity, row.entity_id, own(row)]), [
      ["impound.presentation.created", "impound_presentation", created.id, { processId: first.id }],
      ["impound.presentation.corrected", "impound_presentation", created.id, { ...target, version: 2, previousVersion: 1 }],
      ["impound.presentation.corrected", "impound_presentation", created.id, { ...target, version: 3, changedFields: ["dueAt"] }],
      ["impound.presentation.completed", "impound_presentation", created.id, { processId: first.id }],
      ["impound.presentation.created", "impound_presentation", other.id, { processId: second.id }],
      ["impound.presentation.voided", "impound_presentation", other.id, { processId: second.id }],
    ]);
    const extra = new Set(captured.flatMap((row) => Object.keys(row.metadata)));
    for (const key of ["processId", "presentationId", "version", "previousVersion", "changedFields"]) extra.delete(key);
    assert.deepEqual([...extra].filter((key) => !["resourceType", "resourceId", "actorType", "outcome", "severity", "ipAddress", "userAgent", "requestId", "correlationId", "actorEmail"].includes(key)), []);
    const trail = JSON.stringify(captured);
    for (const secret of [SENTINEL, proofId, otherProof, "TST1A23", "2026-12-20"]) assert.ok(!trail.includes(secret), `fora da trilha: ${secret}`);
  } finally {
    (env as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = previous;
  }
});
