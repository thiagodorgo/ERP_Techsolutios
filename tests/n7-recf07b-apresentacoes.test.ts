import assert from "node:assert/strict";
import test from "node:test";
import { PresentationService } from "../src/modules/impound/impound.presentation.service.js";
import type { PresentationRepository } from "../src/modules/impound/impound.presentation.repository.js";
import type { NotificationService } from "../src/modules/impound/impound.notifications.service.js";

const actor = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002", roles: [], permissions: [] } as const;
const processId = "00000000-0000-4000-8000-000000000003";
const authorityId = "00000000-0000-4000-8000-000000000004";
const yardId = "00000000-0000-4000-8000-000000000005";

test("autoridade concedida alcança processo de outro pátio", async () => {
  const repo = { history: async () => ({ versions: [] }) } as unknown as PresentationRepository;
  const process = { findProcessById: async () => ({ yardId, profileId: authorityId }) };
  const scopes = { listByUserForTenant: async () => [{ scope_type: "AUTHORITY", jurisdiction_profile_id: authorityId }] };
  const service = new PresentationService(repo, undefined, process as never, scopes);
  assert.deepEqual(await service.history(actor, processId, actor.userId), { versions: [] });
});

test("processo fora do alcance e inexistente retornam o mesmo erro", async () => {
  const repo = {} as PresentationRepository;
  const process = { findProcessById: async (_tenant: string, id: string) => id === processId ? { yardId, profileId: authorityId } : undefined };
  const scopes = { listByUserForTenant: async () => [] };
  const service = new PresentationService(repo, undefined, process as never, scopes);
  const failure = async (id: string) => {
    try { await service.history(actor, id, actor.userId); assert.fail("esperava 404"); }
    catch (error: any) { return [error.statusCode, error.code, error.reason, error.message]; }
  };
  assert.deepEqual(await failure(processId), await failure(actor.userId));
  assert.equal((await failure(processId))[0], 404);
});

test("ausência de leitores recusa listagem e criação antes do repositório", async () => {
  let calls = 0;
  const repo = new Proxy({}, { get: () => () => { calls++; throw new Error("repository called"); } }) as PresentationRepository;
  const service = new PresentationService(repo);
  for (const action of [
    () => service.list(actor, {}),
    () => service.history(actor, processId, actor.userId),
    () => service.create(actor, processId),
    () => service.complete(actor, processId, actor.userId),
    () => service.correct(actor, processId, actor.userId, { patch: { note: "teste" }, reason: "correção", expectedVersion: 1 }),
    () => service.void(actor, processId, actor.userId, {}),
  ]) {
    await assert.rejects(action, (error: any) => error.statusCode === 503 && error.reason === "scope_reader_unavailable");
  }
  assert.equal(calls, 0);
});

test("sem leitor de alcance não consulta nem o processo", async () => {
  let calls = 0;
  const repo = new Proxy({}, { get: () => () => { calls++; throw new Error("repository called"); } }) as PresentationRepository;
  const process = { findProcessById: async () => { calls++; throw new Error("process called"); } };
  const service = new PresentationService(repo, undefined, process as never);
  await assert.rejects(() => service.create(actor, processId), { statusCode: 503, reason: "scope_reader_unavailable" });
  assert.equal(calls, 0);
});

test("sem leitor do processo não consulta a apresentação", async () => {
  let calls = 0;
  const repo = new Proxy({}, { get: () => () => { calls++; throw new Error("repository called"); } }) as PresentationRepository;
  const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const service = new PresentationService(repo, undefined, undefined, scopes);
  await assert.rejects(() => service.create(actor, processId), { statusCode: 503, reason: "scope_reader_unavailable" });
  assert.equal(calls, 0);
});

test("erro de regra de uma vencida não impede varredura", async () => {
  const repo = { listOverdueCandidates: async () => [{ id: processId, processId, dueAt: new Date(0) }] } as unknown as PresentationRepository;
  const notification = { markRepairPresentationOverdue: async () => { throw new Error("regra"); } } as unknown as NotificationService;
  assert.equal(await new PresentationService(repo, notification).markOverdueTenant(actor.tenantId), 0);
});

test("erro transitório de banco torna a varredura malsucedida", async () => {
  const repo = { listOverdueCandidates: async () => [{ id: processId, processId, dueAt: new Date(0) }] } as unknown as PresentationRepository;
  const error = Object.assign(new Error("pool"), { code: "P2024" });
  const notification = { markRepairPresentationOverdue: async () => { throw error; } } as unknown as NotificationService;
  await assert.rejects(() => new PresentationService(repo, notification).markOverdueTenant(actor.tenantId), error);
});

test("falha de uma vencida não impede marcação das demais", async () => {
  const repo = { listOverdueCandidates: async () => [
    { id: processId, processId, dueAt: new Date(0) },
    { id: actor.userId, processId: actor.userId, dueAt: new Date(1) },
  ] } as unknown as PresentationRepository;
  const notification = { markRepairPresentationOverdue: async (_tenant: string, id: string) => {
    if (id === processId) throw new Error("regra");
    return true;
  } } as unknown as NotificationService;
  assert.equal(await new PresentationService(repo, notification).markOverdueTenant(actor.tenantId), 1);
});

for (const reader of ["escopo", "processo"] as const) {
  test(`P2028 no leitor de ${reader} retorna 503 antes de delegar`, async () => {
    const timeout = Object.assign(new Error("timeout"), { code: "P2028" });
    let calls = 0;
    const repo = new Proxy({}, { get: () => () => { calls++; throw new Error("repository called"); } }) as PresentationRepository;
    const scopes = { listByUserForTenant: async () => {
      if (reader === "escopo") throw timeout;
      return [{ scope_type: "ORGANIZATION" }];
    } };
    const process = { findProcessById: async () => { throw timeout; } };
    const service = new PresentationService(repo, undefined, process, scopes);
    const unavailable = { statusCode: 503, code: "SCOPE_READER_UNAVAILABLE", reason: "scope_reader_unavailable" };
    if (reader === "escopo") await assert.rejects(() => service.list(actor, {}), unavailable);
    await assert.rejects(() => service.create(actor, processId), unavailable);
    await assert.rejects(() => service.void(actor, processId, actor.userId, {}), unavailable);
    assert.equal(calls, 0);
  });
}

test("falha inesperada de cada leitor propaga o próprio erro", async () => {
  const failure = new Error("unexpected");
  const fail = async () => { throw failure; };
  const process = { findProcessById: fail };
  const repo = {} as PresentationRepository;
  const scopes = new PresentationService(repo, undefined, process, { listByUserForTenant: fail });
  const processes = new PresentationService(repo, undefined, process, { listByUserForTenant: async () => [] });
  await assert.rejects(() => scopes.list(actor, {}), (error) => error === failure);
  await assert.rejects(() => processes.create(actor, processId), (error) => error === failure);
});
