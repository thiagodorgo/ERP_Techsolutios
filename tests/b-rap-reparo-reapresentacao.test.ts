import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { presentationAct } from "./helpers/presentation-proof.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { InMemoryPresentationRepository } from "../src/modules/impound/impound.presentation.repository.js";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import { PresentationError, type PresentationActorContext } from "../src/modules/impound/impound.presentation.types.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

function actor(tenantId = randomUUID()): PresentationActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["presentation:read", "presentation:manage"],
  };
}

function processRow(tenantId: string, yardId: string): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId,
    vehicleUnidentified: false,
    yardId,
    profileId: randomUUID(),
    status: "RELEASED_FOR_REPAIR",
    originAuthority: "Autoridade de teste",
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function yardScope(userId: string, tenantId: string, yardId: string, authorityId?: string): UserAccessScopeReader {
  return {
    async listByUserForTenant(candidateUserId, candidateTenantId) {
      assert.equal(candidateUserId, userId);
      assert.equal(candidateTenantId, tenantId);
      return [
        { scope_type: "YARD", yard_id: yardId },
        ...(authorityId ? [{ scope_type: "AUTHORITY", jurisdiction_profile_id: authorityId }] : []),
      ];
    },
  };
}

function setup() {
  resetImpoundRuntimeForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const repository = new InMemoryPresentationRepository(impound);
  return { impound, repository };
}

test("Correção de apresentação valida o contrato e preserva uma versão append-only", async () => {
  const { impound, repository } = setup();
  const user = actor();
  const yardId = randomUUID();
  const process = processRow(user.tenantId, yardId);
  impound.seedProcessForTests(process);
  repository.registerForRepairReleaseForTests({
    id: randomUUID(),
    tenantId: user.tenantId,
    processId: process.id,
    kind: "FOR_REPAIR",
    status: "AUTHORIZED",
    repairDeadline: new Date("2026-12-20T12:00:00.000Z"),
  });
  const service = new PresentationService(repository, undefined, impound, yardScope(user.userId, user.tenantId, yardId));
  const created = await service.create(user, process.id);

  for (const body of [
    { due_at: "invalido", reason: "motivo valido", expected_version: 1 },
    { due_at: "2026-12-21T12:00:00.000Z", reason: "curt", expected_version: 1 },
    { due_at: "2026-12-21T12:00:00.000Z", reason: "motivo valido", expected_version: 0 },
    { due_at: "2026-12-21T12:00:00.000Z", reason: "motivo valido", expected_version: "1" },
  ]) {
    await assert.rejects(
      () => service.correct(user, process.id, created.id, body),
      (error: unknown) => error instanceof PresentationError && error.statusCode === 400,
    );
  }

  const corrected = await service.correct(user, process.id, created.id, {
    due_at: "2026-12-21T12:00:00.000Z",
    reason: "Prazo corrigido conforme documento",
    expected_version: 1,
  });
  assert.equal(corrected.version, 2);
  assert.equal(corrected.dueAt.toISOString(), "2026-12-21T12:00:00.000Z");
  assert.equal(corrected.updatedBy, user.userId);
  assert.deepEqual(repository.listVersionsForTests(created.id), [
    {
      previousDueAt: "2026-12-20T12:00:00.000Z",
      dueAt: "2026-12-21T12:00:00.000Z",
      reason: "Prazo corrigido conforme documento",
      recordedBy: user.userId,
    },
  ]);
  await assert.rejects(
    () => service.correct(user, process.id, created.id, {
      due_at: "2026-12-22T12:00:00.000Z",
      reason: "Tentativa com versão antiga",
      expected_version: 1,
    }),
    (error: unknown) => error instanceof PresentationError && error.statusCode === 409 && error.reason === "presentation_version_conflict",
  );
  await service.complete(user, process.id, created.id, {
    ...await presentationAct(user.tenantId, created.id, new Date("2026-12-21T13:00:00.000Z")),
    expected_version: corrected.version,
  });
  await assert.rejects(
    () => service.correct(user, process.id, created.id, {
      due_at: "2026-12-22T12:00:00.000Z",
      reason: "Obrigação fechada não aceita correção",
      expected_version: 2,
    }),
    (error: unknown) => error instanceof PresentationError && error.statusCode === 409 && error.reason === "presentation_closed",
  );
});

test("Correção, baixa e lista ocultam outro pátio com 404 e zero escrita", async () => {
  const { impound, repository } = setup();
  const user = actor();
  const allowedYard = randomUUID();
  const blockedYard = randomUUID();
  const blocked = processRow(user.tenantId, blockedYard);
  impound.seedProcessForTests(blocked);
  repository.registerForRepairReleaseForTests({
    id: randomUUID(), tenantId: user.tenantId, processId: blocked.id, kind: "FOR_REPAIR", status: "AUTHORIZED",
    repairDeadline: new Date("2026-12-20T12:00:00.000Z"),
  });
  const unrestricted = new PresentationService(repository, undefined, impound, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const created = await unrestricted.create(user, blocked.id);
  const service = new PresentationService(repository, undefined, impound, yardScope(user.userId, user.tenantId, allowedYard));

  assert.equal((await service.list(user, {})).total, 0);
  await assert.rejects(
    () => service.correct(user, blocked.id, created.id, {
      due_at: "2026-12-21T12:00:00.000Z", reason: "Não deveria gravar", expected_version: 1,
    }),
    (error: unknown) => error instanceof PresentationError && error.statusCode === 404,
  );
  await assert.rejects(
    () => service.complete(user, blocked.id, created.id),
    (error: unknown) => error instanceof PresentationError && error.statusCode === 404,
  );
  assert.equal((await repository.findById(user.tenantId, blocked.id, created.id))?.version, 1);
  assert.equal(repository.listVersionsForTests(created.id).length, 0);
});

test("M05-08a criação exige acesso ao pátio e não grava fora do escopo", async () => {
  const { impound, repository } = setup();
  const user = actor();
  const yard = randomUUID();
  const allowed = processRow(user.tenantId, yard);
  const blocked = processRow(user.tenantId, randomUUID());
  for (const process of [allowed, blocked]) {
    impound.seedProcessForTests(process);
    repository.registerForRepairReleaseForTests({
      id: randomUUID(), tenantId: user.tenantId, processId: process.id, kind: "FOR_REPAIR", status: "AUTHORIZED",
      repairDeadline: new Date("2026-12-20T12:00:00.000Z"),
    });
  }
  const service = new PresentationService(repository, undefined, impound, yardScope(user.userId, user.tenantId, yard));
  await assert.rejects(() => service.create(user, blocked.id),
    (error: unknown) => error instanceof PresentationError && error.statusCode === 404 && error.reason === "presentation_not_found");
  assert.equal((await repository.list({ tenantId: user.tenantId, limit: 25, offset: 0, now: new Date() })).total, 0);
  assert.equal((await impound.listEvents(user.tenantId, blocked.id)).length, 0);
  assert.equal((await service.create(user, allowed.id)).processId, allowed.id);
});

test("M05-08a anulação exige acesso ao pátio e não altera outro pátio", async () => {
  const { impound, repository } = setup();
  const user = actor();
  const yard = randomUUID();
  const allowed = processRow(user.tenantId, yard);
  const blocked = processRow(user.tenantId, randomUUID());
  for (const process of [allowed, blocked]) {
    impound.seedProcessForTests(process);
    repository.registerForRepairReleaseForTests({
      id: randomUUID(), tenantId: user.tenantId, processId: process.id, kind: "FOR_REPAIR", status: "AUTHORIZED",
      repairDeadline: new Date("2026-12-20T12:00:00.000Z"),
    });
  }
  const unrestricted = new PresentationService(repository, undefined, impound, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const blockedPresentation = await unrestricted.create(user, blocked.id);
  const allowedPresentation = await unrestricted.create(user, allowed.id);
  const service = new PresentationService(repository, undefined, impound, yardScope(user.userId, user.tenantId, yard));
  const before = await repository.findById(user.tenantId, blocked.id, blockedPresentation.id);
  const eventsBefore = await impound.listEvents(user.tenantId, blocked.id);
  await assert.rejects(() => service.void(user, blocked.id, blockedPresentation.id, { reason: "Duplicidade" }),
    (error: unknown) => error instanceof PresentationError && error.statusCode === 404 && error.reason === "presentation_not_found");
  assert.deepEqual(await repository.findById(user.tenantId, blocked.id, blockedPresentation.id), before);
  assert.deepEqual(await impound.listEvents(user.tenantId, blocked.id), eventsBefore);
  assert.ok((await service.void(user, allowed.id, allowedPresentation.id, await presentationAct(user.tenantId, allowedPresentation.id))).voidedAt);
});
