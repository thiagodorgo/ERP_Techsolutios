import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryAuctionEventRepository } from "../src/modules/auction/auction.repository.js";
import { AuctionEventService, type AuctionEligibilityCandidateData } from "../src/modules/auction/auction.service.js";
import { AuctionError } from "../src/modules/auction/auction.types.js";
import { ChargeError } from "../src/modules/charging/charge.types.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";

const day = 86_400_000;

function candidate(yardId: string, authorityId: string, branchId: string): AuctionEligibilityCandidateData & {
  yardId: string;
  authorityId: string;
} {
  const processId = randomUUID();
  const enteredAt = new Date(Date.now() - 90 * day);
  return {
    processId, yardId, authorityId, branchId, enteredAt, ownerArAt: enteredAt,
    auctionEligibleDay: 60, plate: processId.slice(0, 7), vehicleLabel: "Veículo",
    timezone: "America/Sao_Paulo", restrictionAlerts: [], notificationTrailComplete: true,
    chainOk: true, hasActiveRelease: false,
  };
}

async function fixture() {
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: ["charging:project"] };
  const branchId = randomUUID();
  const own = candidate(randomUUID(), randomUUID(), branchId);
  const foreign = candidate(randomUUID(), randomUUID(), branchId);
  const authority = candidate(foreign.yardId, randomUUID(), branchId);
  const inactive = candidate(foreign.yardId, foreign.authorityId, branchId);
  const processes = new Map([own, foreign, authority, inactive].map((item) => [item.processId, item]));
  const repo = Object.assign(new InMemoryAuctionEventRepository(
    async (tenantId, id) => tenantId === actor.tenantId && processes.has(id),
    async () => false, async () => true,
  ), {
    async findProcessScope(tenantId: string, id: string) {
      return tenantId === actor.tenantId ? processes.get(id) : undefined;
    },
  });
  const open = async (eventBranch: string) => (await repo.create(actor.tenantId, actor.userId, randomUUID(), {
    branchId: eventBranch, name: "Leilão", classification: "CONSERVED", legacyClassificationLabel: null,
    auctionOn: new Date(new Date(Date.now() + 2 * day).toISOString().slice(0, 10)), edictOn: null,
  })).event;
  const event = await open(branchId);
  const hidden = await open(randomUUID());
  const requestedBalances: string[] = [];
  const branch: PersistedUserAccessScope = { scope_type: "BRANCH", branch_id: branchId };
  const yard: PersistedUserAccessScope = { scope_type: "YARD", yard_id: own.yardId };
  const byAuthority: PersistedUserAccessScope = { scope_type: "AUTHORITY", jurisdiction_profile_id: authority.authorityId };
  const organization: PersistedUserAccessScope = { scope_type: "ORGANIZATION" };
  const service = (scopes?: PersistedUserAccessScope[]) => new AuctionEventService(
    repo,
    scopes && { listByUserForTenant: async () => scopes },
    async () => [foreign, own, authority],
    async (_tenant, id, asOf) => {
      requestedBalances.push(id);
      return { projectionBalance: "20.00", asOf, asOfSource: "requested" };
    },
    { listYardBranches: async () => [{ yardId: own.yardId, branchId }] },
  );

  return { actor, repo, event, hidden, branchId, own, foreign, authority, inactive, branch, yard, byAuthority,
    organization, service, open, requestedBalances };
}

async function rejection(promise: Promise<unknown>) {
  let response: object | undefined;
  await assert.rejects(promise, (error: unknown) => {
    if (!(error instanceof AuctionError)) return false;
    assert.equal(error.statusCode, 404);
    response = { status: error.statusCode, code: error.code, reason: error.reason, message: error.message };
    return true;
  });
  return response;
}

test("T-F05-write: editar e cancelar distinguem só o evento que o ator pode ler", async () => {
  const f = await fixture();
  const branch = f.service([f.branch]);
  const yard = f.service([f.yard]);
  const absent = randomUUID();
  const hiddenBefore = await f.repo.get(f.actor.tenantId, f.hidden.id);
  const ownBefore = await f.repo.get(f.actor.tenantId, f.event.id);
  for (const change of [
    (service: AuctionEventService, id: string) => service.update(f.actor, id, { name: "Outro nome", expectedVersion: 1 }),
    (service: AuctionEventService, id: string) => service.cancel(f.actor, id, { reason: "Motivo", expectedVersion: 1 }),
  ]) {
    assert.deepEqual(await rejection(change(branch, f.hidden.id)), await rejection(change(branch, absent)));
    await assert.rejects(change(yard, f.event.id), (error: unknown) =>
      error instanceof AuctionError && error.statusCode === 403 && error.reason === "branch_scope_forbidden");
  }
  assert.deepEqual(await f.repo.get(f.actor.tenantId, f.hidden.id), hiddenBefore);
  assert.deepEqual(await f.repo.get(f.actor.tenantId, f.event.id), ownBefore);
});

test("T-F05-leitor: catálogo e gravação recusam quando o leitor de alcance falta", async () => {
  const f = await fixture();
  const service = f.service();
  const unavailable = { statusCode: 503, reason: "scope_reader_unavailable" };
  await assert.rejects(service.list(f.actor, {}), unavailable);
  await assert.rejects(service.get(f.actor, f.event.id), unavailable);
  await assert.rejects(service.update(f.actor, f.event.id, { name: "Outro nome", expectedVersion: 1 }), unavailable);
  await assert.rejects(service.cancel(f.actor, f.event.id, { reason: "Motivo", expectedVersion: 1 }), unavailable);
});

test("T-F05b-list: recorta pátio e autoridade antes da página, total e saldo", async () => {
  const f = await fixture();
  const service = f.service([f.yard, f.byAuthority]);
  const page = await service.listEligible(f.actor, f.event.id, { limit: 1, offset: 1 });
  assert.deepEqual(page.items.map((item) => item.process_id), [f.authority.processId]);
  assert.deepEqual(f.requestedBalances, [f.own.processId, f.authority.processId]);
  assert.equal(page.total, 2);
  const filtered = await service.listEligible(f.actor, f.event.id, { limit: 1, offset: 0, process_id: f.foreign.processId });
  assert.deepEqual(filtered.items, []);
  assert.equal(filtered.total, 0);
});

test("T-F05b-org: organização inteira mantém todos os candidatos", async () => {
  const f = await fixture();
  const page = await f.service([f.organization]).listEligible(f.actor, f.event.id, { limit: 10, offset: 0 });
  assert.deepEqual(page.items.map((item) => item.process_id), [f.foreign.processId, f.own.processId, f.authority.processId]);
  assert.equal(page.total, 3);
});

test("T-F05b-evento: evento de outra filial e inexistente respondem com o mesmo 404", async () => {
  const f = await fixture();
  const service = f.service([f.branch, f.yard]);
  const list = (id: string) => service.listEligible(f.actor, id, { limit: 10, offset: 0 });
  assert.deepEqual(await rejection(list(f.hidden.id)), await rejection(list(randomUUID())));
  assert.deepEqual(f.requestedBalances, []);
});

test("T-F05b-massa: lote misto devolve o mesmo 404 do inexistente sem gravar ou calcular saldo", async () => {
  const f = await fixture();
  const service = f.service([f.branch, f.yard]);
  const add = (id: string) => service.addLots(f.actor, f.event.id, { classification: "CONSERVED", process_ids: [f.own.processId, id] });
  assert.deepEqual(await rejection(add(f.foreign.processId)), await rejection(add(randomUUID())));
  assert.equal((await f.repo.listLots(f.actor.tenantId, f.event.id, 0, 10)).total, 0);
  assert.deepEqual(f.requestedBalances, []);
});

test("T-F05b-avulso: processo alheio já lotado recebe 404 em vez de 409", async () => {
  const f = await fixture();
  const other = await f.open(f.branchId);
  await f.repo.addLots(f.actor.tenantId, other.id, [f.foreign.processId], f.actor.userId, new Map(), { classification: "CONSERVED", legacyLabel: null, mode: "batch" });
  const service = f.service([f.branch, f.yard]);
  const add = (id: string) => service.addLot(f.actor, f.event.id, { classification: "CONSERVED", process_id: id });
  assert.deepEqual(await rejection(add(f.foreign.processId)), await rejection(add(randomUUID())));
  assert.equal((await f.repo.listLots(f.actor.tenantId, f.event.id, 0, 10)).total, 0);
});

test("T-F05b-inativo: processo sem custódia fora do alcance recebe 404 antes da elegibilidade", async () => {
  const f = await fixture();
  const service = f.service([f.branch, f.yard]);
  const add = (id: string) => service.addLots(f.actor, f.event.id, { classification: "CONSERVED", process_ids: [id] });
  assert.deepEqual(await rejection(add(f.inactive.processId)), await rejection(add(randomUUID())));
});

test("T-F05b-leitor: sem leitor, lista e inclusão devolvem 503 antes do repositório", async (t) => {
  const f = await fixture();
  const get = t.mock.method(f.repo, "getEventForEligible");
  const service = f.service();
  for (const promise of [
    () => service.listEligible(f.actor, f.event.id, { limit: 10, offset: 0 }),
    () => service.addLots(f.actor, f.event.id, { classification: "CONSERVED", process_ids: [f.own.processId] }),
    () => service.addLot(f.actor, f.event.id, { classification: "CONSERVED", process_id: f.own.processId }),
  ]) {
    await assert.rejects(promise, { statusCode: 503, reason: "scope_reader_unavailable" });
  }
  assert.equal(get.mock.callCount(), 0);
});

test("T-F05b-gravação: concessão retirada durante a fotografia impede todos os lotes", async () => {
  const f = await fixture();
  const scopes = [f.branch, f.yard];
  const service = new AuctionEventService(
    f.repo,
    { listByUserForTenant: async () => scopes },
    async () => [f.own],
    async (_tenant, _id, asOf) => {
      scopes.splice(0, scopes.length, f.branch, f.byAuthority);
      f.requestedBalances.push(f.own.processId);
      return { projectionBalance: "20.00", asOf, asOfSource: "requested" };
    },
    { listYardBranches: async () => [{ yardId: f.own.yardId, branchId: f.branchId }] },
  );
  await assert.rejects(service.addLots(f.actor, f.event.id, { classification: "CONSERVED", process_ids: [f.own.processId] }), {
    statusCode: 404, reason: "process_not_found", message: "Custody process was not found.",
  });
  assert.deepEqual(f.requestedBalances, [f.own.processId]);
  assert.equal((await f.repo.listLots(f.actor.tenantId, f.event.id, 0, 10)).total, 0);
});


test("T-F05b-app: lista, saldo e montagem respeitam o alcance do pátio", async () => {
  const [{ app }, { seedEligibleProcess }, { getMemoryImpoundRepositoryForTests },
    { getMemoryAuctionEventRepositoryForTests }, { getMemoryUserAccessScopeStoreForTests },
    { getMemoryBranchRepositoryForTests }, { getMemoryYardRepositoryForTests }] = await Promise.all([
    import("../src/app.js"),
    import("./helpers/auction-eligible-memory.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/auction/auction.service.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/yard/yard.service.js"),
  ]);
  const tenantId = randomUUID();
  const yardActor = randomUUID();
  const orgActor = randomUUID();
  const branchActor = randomUUID();
  const ownId = await seedEligibleProcess(tenantId);
  const foreignId = await seedEligibleProcess(tenantId);
  const impound = getMemoryImpoundRepositoryForTests();
  const own = await impound.findProcessById(tenantId, ownId);
  assert.ok(own?.yardId);
  const branch = await getMemoryBranchRepositoryForTests().create({
    tenantId, name: "Filial A", code: "A", kind: "FILIAL", status: "active",
    cnpj: null, tradeName: null, stateRegistration: null, phone: null, companyEmail: null,
    postalCode: null, street: null, number: null, complement: null, district: null, city: null,
    cityIbge: null, state: null, contactName: null, contactEmail: null, contactPhone: null,
    accountantName: null, accountantEmail: null, accountantPhone: null,
  });
  await getMemoryYardRepositoryForTests().updateYard({ tenantId, yardId: own.yardId, branchId: branch.id });
  impound.seedProcessForTests({ ...own, branchId: branch.id });
  const scopes = getMemoryUserAccessScopeStoreForTests();
  await scopes.replace({ tenantId, userId: yardActor, actorUserId: orgActor, scopes: [{ scopeType: "YARD", resourceId: own.yardId }] });
  await scopes.replace({ tenantId, userId: orgActor, actorUserId: orgActor, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }] });
  await scopes.replace({ tenantId, userId: branchActor, actorUserId: orgActor, scopes: [
    { scopeType: "BRANCH", resourceId: branch.id }, { scopeType: "YARD", resourceId: own.yardId },
  ] });
  const repo = getMemoryAuctionEventRepositoryForTests();
  const auctionOn = new Date(new Date(Date.now() + 2 * day).toISOString().slice(0, 10));
  const open = (branchId: string | null) => repo.create(tenantId, orgActor, randomUUID(), {
    branchId, name: "Leilão", auctionOn, classification: "CONSERVED", legacyClassificationLabel: null, edictOn: null,
  });
  const { event } = await open(null);
  const { event: branchEvent } = await open(branch.id);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const request = async (actorId: string, path: string, body?: object, eventId = event.id) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/auction-events/${eventId}/${path}`, {
        headers: {
          "x-tenant-id": tenantId, "x-user-id": actorId, "x-role": "tenant_admin",
          "x-permissions": "impound:read,auction:manage,charging:project", "content-type": "application/json",
        },
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
    const restricted = await request(yardActor, "eligible?limit=1");
    assert.equal(restricted.status, 200, JSON.stringify(restricted.body));
    assert.equal(restricted.body.total, 1);
    assert.deepEqual(restricted.body.items.map((item: { process_id: string }) => item.process_id), [ownId]);
    assert.equal(typeof restricted.body.items[0].balance, "string");
    const nextPage = await request(yardActor, "eligible?limit=1&offset=1");
    assert.equal(nextPage.status, 200);
    assert.equal(nextPage.body.total, 1);
    assert.deepEqual(nextPage.body.items, []);
    const whole = await request(orgActor, "eligible");
    assert.equal(whole.status, 200, JSON.stringify(whole.body));
    assert.equal(whole.body.total, 2);
    assert.deepEqual(new Set(whole.body.items.map((item: { process_id: string }) => item.process_id)), new Set([ownId, foreignId]));
    const denied = await request(yardActor, "lots", { classification: "CONSERVED", process_ids: [ownId, foreignId] });
    assert.equal(denied.status, 404);
    assert.equal(denied.body.error.reason, "process_not_found");
    assert.equal((await repo.listLots(tenantId, event.id, 0, 10)).total, 0);
    const mixed = await request(branchActor, "lots", { classification: "CONSERVED", process_ids: [ownId, foreignId] }, branchEvent.id);
    assert.equal(mixed.status, 404, JSON.stringify(mixed.body));
    assert.equal(mixed.body.error.reason, "process_not_found");
    assert.equal((await repo.listLots(tenantId, branchEvent.id, 0, 10)).total, 0);
    const single = await request(branchActor, "lots", { classification: "CONSERVED", process_id: ownId }, branchEvent.id);
    assert.equal(single.status, 201, JSON.stringify(single.body));
    assert.equal(single.body.process_id, ownId);
    const batch = await request(orgActor, "lots", { classification: "CONSERVED", process_ids: [foreignId] });
    assert.equal(batch.status, 201, JSON.stringify(batch.body));
    assert.equal(batch.body.items[0].lot.process_id, foreignId);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-F05b-filial: com alcance de edição, avulso e massa gravam somente o processo alcançado", async () => {
  const f = await fixture();
  const service = f.service([f.branch, f.yard]);
  const included = await service.addLot(f.actor, f.event.id, { process_id: f.own.processId, classification: "CONSERVED" });
  assert.equal(included.created, true);
  assert.equal(included.lot.processId, f.own.processId);
  assert.equal(included.lot.classification, "CONSERVED");
  const replay = await service.addLots(f.actor, f.event.id, { classification: "CONSERVED", process_ids: [f.own.processId] });
  assert.equal(replay.created_count, 0);
  assert.equal(replay.skipped_count, 1);
  assert.equal(replay.items[0]?.lot.id, included.lot.id);
  await assert.rejects(service.addLots(f.actor, f.event.id, { classification: "CONSERVED", process_ids: [f.own.processId, f.foreign.processId] }), {
    statusCode: 404, reason: "process_not_found",
  });
  assert.deepEqual((await f.repo.listLots(f.actor.tenantId, f.event.id, 0, 10)).items.map(({ lot }) => lot.processId), [f.own.processId]);
});


test("T-F05b-saldo: perda do alcance durante o saldo tem o mesmo 404 da inclusão de processo inexistente", async () => {
  const f = await fixture();
  const service = new AuctionEventService(f.repo,
    { listByUserForTenant: async () => [f.branch, f.yard] },
    async () => [f.own],
    async () => { throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found."); },
    { listYardBranches: async () => [{ yardId: f.own.yardId, branchId: f.branchId }] },
  );
  const add = (processId: string) => service.addLots(f.actor, f.event.id, { classification: "CONSERVED", process_ids: [processId] });
  assert.deepEqual(await rejection(add(f.own.processId)), await rejection(add(randomUUID())));
  assert.equal((await f.repo.listLots(f.actor.tenantId, f.event.id, 0, 10)).total, 0);
});
