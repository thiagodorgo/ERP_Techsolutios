import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { toImpoundProcessListDto } from "../src/modules/impound/impound.dto.js";
import {
  createMemoryImpoundService,
  getMemoryImpoundRepositoryForTests,
  ImpoundService,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import {
  ImpoundError,
  type ImpoundActorContext,
  type ImpoundProcess,
  type LegalRestrictionType,
} from "../src/modules/impound/impound.types.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { memoryVehicleTypeId, withVehicleType } from "./helpers/tipo-de-veiculo.js";

// -------------------------------------------------------------------------------------------------------------
// B-LEG-M01-04b0 — filtro `restriction_type=ANY` da lista de processos. Contracto: devolve cada processo da
// organização (e do recorte do ator) com pelo menos uma restrição ATIVA de qualquer tipo, uma única vez; o
// `pagination.total` é essa contagem. `any` minúsculo e valores fora da allowlist seguem 400; vazio segue
// "sem filtro"; não existe variante negativa.
// -------------------------------------------------------------------------------------------------------------

const MANAGER: ImpoundActorContext["permissions"] = ["impound:read", "impound:create", "impound:update", "impound:transition"];

function actor(tenantId = randomUUID(), permissions = MANAGER): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions };
}

function setup(): ImpoundService {
  resetImpoundRuntimeForTests();
  return createMemoryImpoundService();
}

const ENTRY = {
  vehicle_brand: "Fiat",
  owner_name: "Proprietario de teste",
  vehicle_model: "Uno",
  vehicle_color: "Prata",
  removal_document_number: "REM-2026-0001",
  yard_id: randomUUID(),
  origin_authority: "Autoridade Municipal",
  profile_id: randomUUID(),
};

async function makeProcess(service: ImpoundService, a: ImpoundActorContext, extra: Record<string, unknown> = {}): Promise<ImpoundProcess> {
  return service.create(a, withVehicleType(a, { ...ENTRY, profile_id: randomUUID(), yard_id: randomUUID(), vehicle_plate: "PLA1A23", ...extra }));
}

function restrictionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "RENAJUD",
    reason: "Restrição registrada pelo órgão de trânsito",
    origin: "MANUAL",
    valid_from: new Date(Date.now() - 86_400_000).toISOString(),
    ...overrides,
  };
}

function seededProcess(tenantId: string, overrides: Partial<ImpoundProcess> = {}): ImpoundProcess {
  const now = new Date();
  return {
    id: randomUUID(),
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade Municipal",
    custodySeqHead: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function isImpoundError(status: number, reason?: string) {
  return (error: unknown): boolean =>
    error instanceof ImpoundError && error.statusCode === status && (reason === undefined || error.reason === reason);
}

const PAST = () => new Date(Date.now() - 86_400_000);
const FUTURE = () => new Date(Date.now() + 86_400_000);

type InMemoryRepo = ReturnType<typeof getMemoryImpoundRepositoryForTests>;

async function addRestriction(
  repo: InMemoryRepo,
  tenantId: string,
  processId: string,
  type: LegalRestrictionType,
  overrides: { readonly validFrom?: Date; readonly validTo?: Date } = {},
): Promise<void> {
  const created = await repo.createLegalRestriction({
    tenantId,
    processId,
    type,
    reason: "Restrição registrada para o teste",
    origin: "MANUAL",
    validFrom: overrides.validFrom ?? PAST(),
    createdBy: "seed",
  });
  if (overrides.validTo !== undefined) {
    await repo.updateLegalRestriction({
      tenantId,
      processId,
      restrictionId: created.id,
      validTo: overrides.validTo,
      closureReason: "Baixa fundamentada",
      updatedBy: "seed",
    });
  }
}

// ── T-29 (memória) · ANY conta cada processo UMA vez ────────────────────────────────────────────────────────
test("T-29: restriction_type=ANY conta cada processo uma vez", async () => {
  const service = setup();
  const a = actor();
  const p1 = await makeProcess(service, a, { vehicle_plate: "ANY1A01" });
  const p2 = await makeProcess(service, a, { vehicle_plate: "ANY1A02" });
  const p3 = await makeProcess(service, a, { vehicle_plate: "ANY1A03" });
  const p4 = await makeProcess(service, a, { vehicle_plate: "ANY1A04" });
  const p5 = await makeProcess(service, a, { vehicle_plate: "ANY1A05" });

  await service.createLegalRestriction(a, p1.id, restrictionBody({ type: "RENAJUD" }));
  await service.createLegalRestriction(a, p1.id, restrictionBody({ type: "THEFT" }));
  await service.createLegalRestriction(a, p2.id, restrictionBody({ type: "BLOCK" }));
  const closed = await service.createLegalRestriction(a, p3.id, restrictionBody({ type: "FINANCING" }));
  await service.updateLegalRestriction(a, p3.id, closed.id, { valid_to: PAST().toISOString(), closure_reason: "Baixa" });
  await service.createLegalRestriction(a, p4.id, restrictionBody({ type: "THEFT", valid_from: FUTURE().toISOString() }));

  const any = toImpoundProcessListDto(await service.list(a, { restriction_type: "ANY" }));
  assert.equal(any.pagination.total, 2, "P1 e P2 elegíveis; encerrada, futura e sem restrição não contam");
  assert.deepEqual(any.items.map((item) => item.id).sort(), [p1.id, p2.id].sort());
  assert.equal(any.items.filter((item) => item.id === p1.id).length, 1, "P1 aparece uma única vez");
  const p1Row = any.items.find((item) => item.id === p1.id);
  assert.equal(p1Row?.restrictionAlerts.length, 2, "as duas restrições ativas viram duas entradas de texto");
});

// ── T-30 (memória) · organização, recorte do ator e fila de liberados ───────────────────────────────────────
test("T-30: ANY respeita organização, recorte e os outros filtros", async () => {
  resetImpoundRuntimeForTests();
  const repo = getMemoryImpoundRepositoryForTests();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantC = randomUUID();
  const profileIn = randomUUID();
  const profileOut = randomUUID();

  const accessScopes = {
    listByUserForTenant: async (_userId: string, tenantId: string) =>
      tenantId === tenantA ? [{ scope_type: "AUTHORITY" as const, jurisdiction_profile_id: profileIn }] : [],
  };
  const service = new ImpoundService(repo, undefined, accessScopes);
  const scopedA: ImpoundActorContext = { tenantId: tenantA, userId: randomUUID(), roles: ["manager"], permissions: MANAGER };
  const scopedB: ImpoundActorContext = { tenantId: tenantB, userId: randomUUID(), roles: ["manager"], permissions: MANAGER };

  const inScope = seededProcess(tenantA, { profileId: profileIn, status: "ACTIVE_CUSTODY", vehiclePlate: "SOC0A01" });
  const released = seededProcess(tenantA, { profileId: profileIn, status: "RELEASED", vehiclePlate: "SOC0A02" });
  const outOfScope = seededProcess(tenantA, { profileId: profileOut, status: "ACTIVE_CUSTODY", vehiclePlate: "SOC0A03" });
  const otherOrgB = seededProcess(tenantB, { profileId: profileIn, status: "ACTIVE_CUSTODY", vehiclePlate: "SOC0B01" });
  const otherOrgC = seededProcess(tenantC, { profileId: profileIn, status: "ACTIVE_CUSTODY", vehiclePlate: "SOC0C01" });
  for (const process of [inScope, released, outOfScope, otherOrgB, otherOrgC]) repo.seedProcessForTests(process);
  repo.seedReleaseForTests(released.id, new Date());

  await addRestriction(repo, tenantA, inScope.id, "RENAJUD");
  await addRestriction(repo, tenantA, released.id, "THEFT");
  await addRestriction(repo, tenantA, outOfScope.id, "BLOCK");
  await addRestriction(repo, tenantB, otherOrgB.id, "RENAJUD");
  await addRestriction(repo, tenantC, otherOrgC.id, "JUDICIAL_CASE");

  const any = toImpoundProcessListDto(await service.list(scopedA, { restriction_type: "ANY" }));
  assert.equal(any.pagination.total, 2, "só os processos no recorte do ator em A");
  assert.deepEqual(any.items.map((item) => item.id).sort(), [inScope.id, released.id].sort());

  const releasedOnly = toImpoundProcessListDto(await service.list(scopedA, { restriction_type: "ANY", queue: "released" }));
  assert.equal(releasedOnly.pagination.total, 1, "ANY combina com a fila de liberados");
  assert.deepEqual(releasedOnly.items.map((item) => item.id), [released.id]);

  const outside = toImpoundProcessListDto(await service.list(scopedB, { restriction_type: "ANY" }));
  assert.equal(outside.pagination.total, 0, "ator sem grant não lê linha do próprio tenant (falha fechada)");
});

// ── harness de rota (três organizações) ──────────────────────────────────────────────────────────────────────
type SeedData = {
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly tenantC: Tenant;
  readonly adminA: User;
  readonly adminB: User;
  readonly adminC: User;
};

async function withApi(run: (context: { baseUrl: string; seed: SeedData; repo: InMemoryRepo }) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetImpoundRuntimeForTests();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização A" });
  const tenantB = core.createTenant({ name: "Organização B" });
  const tenantC = core.createTenant({ name: "Organização C" });
  const seed: SeedData = {
    tenantA,
    tenantB,
    tenantC,
    adminA: core.createUser({ tenantId: tenantA.id, name: "Gestor A", email: "gestor-a@example.com", roles: ["manager"] }),
    adminB: core.createUser({ tenantId: tenantB.id, name: "Gestor B", email: "gestor-b@example.com", roles: ["manager"] }),
    adminC: core.createUser({ tenantId: tenantC.id, name: "Gestor C", email: "gestor-c@example.com", roles: ["manager"] }),
  };
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await baseUrlOf(server);
  try {
    await run({ baseUrl, seed, repo: getMemoryImpoundRepositoryForTests() });
  } finally {
    await closeServer(server);
    resetImpoundRuntimeForTests();
  }
}

function authHeaders(tenant: Tenant, user: User, role: string, permissions: readonly string[]): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": role, "x-permissions": permissions.join(",") };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : null, text };
}

function baseUrlOf(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.once("listening", () => {
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

const WRITE = ["impound:read", "impound:create", "impound:update", "impound:transition"];

async function createProcess(baseUrl: string, headers: Record<string, string>, plate = "PLA1A23"): Promise<string> {
  const response = await requestJson(baseUrl, "/api/v1/impound-processes", {
    method: "POST",
    headers,
    body: {
      vehicle_type_id: memoryVehicleTypeId(headers["x-tenant-id"]!),
      profile_id: randomUUID(),
      origin_authority: "Autoridade Municipal",
      vehicle_plate: plate,
      vehicle_brand: "Fiat",
      owner_name: "Proprietario de teste",
      vehicle_model: "Uno",
      vehicle_color: "Prata",
      removal_document_number: "REM-2026-0001",
      yard_id: randomUUID(),
    },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data.id as string;
}

// ── T-29 (rota) · a mesma regra pela rota real (organização A) ──────────────────────────────────────────────
test("T-29 (rota): restriction_type=ANY conta cada processo uma vez", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const write = authHeaders(seed.tenantA, seed.adminA, "manager", WRITE);
    const p1 = await createProcess(baseUrl, write, "ANY2A01");
    const p2 = await createProcess(baseUrl, write, "ANY2A02");
    const p3 = await createProcess(baseUrl, write, "ANY2A03");
    const p4 = await createProcess(baseUrl, write, "ANY2A04");
    const p5 = await createProcess(baseUrl, write, "ANY2A05");

    await requestJson(baseUrl, `/api/v1/impound-processes/${p1}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "RENAJUD" }) });
    await requestJson(baseUrl, `/api/v1/impound-processes/${p1}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "THEFT" }) });
    await requestJson(baseUrl, `/api/v1/impound-processes/${p2}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "BLOCK" }) });
    const closed = await requestJson(baseUrl, `/api/v1/impound-processes/${p3}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "FINANCING" }) });
    await requestJson(baseUrl, `/api/v1/impound-processes/${p3}/legal-restrictions/${closed.body.data.id}`, {
      method: "PATCH", headers: write, body: { valid_to: PAST().toISOString(), closure_reason: "Baixa" },
    });
    await requestJson(baseUrl, `/api/v1/impound-processes/${p4}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "THEFT", valid_from: FUTURE().toISOString() }) });

    const any = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=ANY", { headers: write });
    assert.equal(any.status, 200, JSON.stringify(any.body));
    assert.equal(any.body.pagination.total, 2);
    assert.deepEqual(any.body.items.map((item: any) => item.id).sort(), [p1, p2].sort());
  });
});

// ── T-30 (rota) · organização e fila de liberados pela rota real ─────────────────────────────────────────────
test("T-30 (rota): ANY respeita organização e combina com queue=released", async () => {
  await withApi(async ({ baseUrl, seed, repo }) => {
    const writeA = authHeaders(seed.tenantA, seed.adminA, "manager", WRITE);
    const writeB = authHeaders(seed.tenantB, seed.adminB, "manager", WRITE);

    const inYard = await createProcess(baseUrl, writeA, "QRE1A01");
    await requestJson(baseUrl, `/api/v1/impound-processes/${inYard}/legal-restrictions`, { method: "POST", headers: writeA, body: restrictionBody({ type: "RENAJUD" }) });

    const releasedProcess = seededProcess(seed.tenantA.id, { profileId: randomUUID(), status: "RELEASED", vehiclePlate: "QRE1A02" });
    repo.seedProcessForTests(releasedProcess);
    repo.seedReleaseForTests(releasedProcess.id, new Date());
    await addRestriction(repo, seed.tenantA.id, releasedProcess.id, "THEFT");

    await createProcess(baseUrl, writeB, "QRE1B01");
    const other = await createProcess(baseUrl, writeB, "QRE1B02");
    await requestJson(baseUrl, `/api/v1/impound-processes/${other}/legal-restrictions`, { method: "POST", headers: writeB, body: restrictionBody({ type: "RENAJUD" }) });

    const anyA = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=ANY", { headers: writeA });
    assert.equal(anyA.status, 200, JSON.stringify(anyA.body));
    assert.equal(anyA.body.pagination.total, 2, "organização A não vê restrição da B");
    assert.deepEqual(anyA.body.items.map((item: any) => item.id).sort(), [inYard, releasedProcess.id].sort());

    const releasedOnly = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=ANY&queue=released", { headers: writeA });
    assert.equal(releasedOnly.status, 200, JSON.stringify(releasedOnly.body));
    assert.equal(releasedOnly.body.pagination.total, 1);
    assert.deepEqual(releasedOnly.body.items.map((item: any) => item.id), [releasedProcess.id]);
  });
});

// ── T-31 (rota) · regressão do contrato: minúsculo 400, vazio sem filtro, tipo único inalterado ─────────────
test("T-31: valor inválido, vazio e tipo único seguem iguais", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const write = authHeaders(seed.tenantA, seed.adminA, "manager", WRITE);
    const first = await createProcess(baseUrl, write, "REG1A01");
    const second = await createProcess(baseUrl, write, "REG1A02");
    await requestJson(baseUrl, `/api/v1/impound-processes/${first}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "RENAJUD" }) });
    await requestJson(baseUrl, `/api/v1/impound-processes/${second}/legal-restrictions`, { method: "POST", headers: write, body: restrictionBody({ type: "THEFT" }) });

    const lowercase = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=any", { headers: write });
    assert.equal(lowercase.status, 400);
    assert.equal(lowercase.body.error.reason, "invalid_restriction_type");

    const vazio = await requestJson(baseUrl, "/api/v1/impound-processes", { headers: write });
    assert.equal(vazio.status, 200);
    assert.equal(vazio.body.pagination.total, 2, "vazio segue sem filtro");

    const renajud = await requestJson(baseUrl, "/api/v1/impound-processes?restriction_type=RENAJUD", { headers: write });
    assert.equal(renajud.status, 200);
    assert.equal(renajud.body.pagination.total, 1, "tipo único segue igual ao contrato anterior");
    assert.deepEqual(renajud.body.items.map((item: any) => item.id), [first]);
  });
});

// ── regressão de memória para o erro de contrato (sem ramo ANY, ainda 400) ──────────────────────────────────
test("T-31 (memória): minúsculo e fora da allowlist seguem rejeitados; vazio sem filtro", async () => {
  const service = setup();
  const a = actor();
  const first = await makeProcess(service, a, { vehicle_plate: "REG2A01" });
  const second = await makeProcess(service, a, { vehicle_plate: "REG2A02" });
  await service.createLegalRestriction(a, first.id, restrictionBody({ type: "RENAJUD" }));

  await assert.rejects(() => service.list(a, { restriction_type: "any" }), isImpoundError(400, "invalid_restriction_type"));
  await assert.rejects(() => service.list(a, { restriction_type: "INEXISTENTE" }), isImpoundError(400, "invalid_restriction_type"));

  const vazio = toImpoundProcessListDto(await service.list(a, {}));
  assert.equal(vazio.pagination.total, 2, "vazio devolve todos os processos da organização");

  const renajud = toImpoundProcessListDto(await service.list(a, { restriction_type: "RENAJUD" }));
  assert.equal(renajud.pagination.total, 1);
  assert.deepEqual(renajud.items.map((item) => item.id), [first.id]);
});

test("M10-05 T1: totais da fila usam toda a seleção e contam processos com restrição ativa uma vez", async () => {
  const service = setup();
  const current = actor();
  const repo = getMemoryImpoundRepositoryForTests();
  const yardId = randomUUID();
  const first = seededProcess(current.tenantId, { yardId, status: "RELEASE_IN_PROGRESS", originAuthority: "PRF" });
  const second = seededProcess(current.tenantId, { yardId, status: "RELEASE_IN_PROGRESS", originAuthority: "PRF" });
  const repair = seededProcess(current.tenantId, { yardId, status: "RELEASED_FOR_REPAIR", originAuthority: "PC" });
  const otherYardId = randomUUID();
  const other = seededProcess(current.tenantId, { yardId: otherYardId, status: "RELEASE_IN_PROGRESS", originAuthority: "PC" });
  for (const row of [first, second, repair, other]) repo.seedProcessForTests(row);
  await addRestriction(repo, current.tenantId, first.id, "RENAJUD");
  await addRestriction(repo, current.tenantId, first.id, "BLOCK");
  await addRestriction(repo, current.tenantId, second.id, "THEFT", { validFrom: FUTURE() });

  const response = toImpoundProcessListDto(await service.list(current, {
    yard_id: yardId, status: "RELEASE_IN_PROGRESS", queue_totals: "true", limit: "1", offset: "2",
  }));
  assert.equal(response.pagination.total, 2);
  assert.deepEqual(response.items, []);
  assert.deepEqual(response.queueTotals, [{
    status: "RELEASE_IN_PROGRESS", total: 2, withRestriction: 1,
    byYard: [{ yardId, count: 2 }], byAuthority: [{ originAuthority: "PRF", count: 2 }],
  }]);

  const all = toImpoundProcessListDto(await service.list(current, { yard_id: yardId, queue_totals: "true" }));
  assert.deepEqual(all.queueTotals, [
    { status: "RELEASED_FOR_REPAIR", total: 1, withRestriction: 0, byYard: [{ yardId, count: 1 }], byAuthority: [{ originAuthority: "PC", count: 1 }] },
    { status: "RELEASE_IN_PROGRESS", total: 2, withRestriction: 1, byYard: [{ yardId, count: 2 }], byAuthority: [{ originAuthority: "PRF", count: 2 }] },
  ]);
  const acrossYards = toImpoundProcessListDto(await service.list(current, { status: "RELEASE_IN_PROGRESS", queue_totals: true }));
  assert.deepEqual(acrossYards.queueTotals, [{
    status: "RELEASE_IN_PROGRESS", total: 3, withRestriction: 1,
    byYard: [{ yardId, count: 2 }, { yardId: otherYardId, count: 1 }],
    byAuthority: [{ originAuthority: "PRF", count: 2 }, { originAuthority: "PC", count: 1 }],
  }]);
  const normal = toImpoundProcessListDto(await service.list(current, { status: "RELEASE_IN_PROGRESS" }));
  assert.equal(normal.queueTotals, undefined);
});

test("M10-05 T-05D-03: o agregado de Liberações usa o mesmo alcance da lista comum", async () => {
  resetImpoundRuntimeForTests();
  const repo = getMemoryImpoundRepositoryForTests();
  const current = actor();
  const unassigned = actor(current.tenantId);
  const yardId = randomUUID();
  const branchId = randomUUID();
  const profileId = randomUUID();
  const service = new ImpoundService(repo, undefined, {
    listByUserForTenant: async (userId) => userId === current.userId ? [
      { scope_type: "YARD", yard_id: yardId },
      { scope_type: "BRANCH", branch_id: branchId },
      { scope_type: "AUTHORITY", jurisdiction_profile_id: profileId },
    ] : [],
  });
  const status = "RELEASE_IN_PROGRESS";
  const byYard = seededProcess(current.tenantId, { status, yardId, originAuthority: "PRF" });
  const byBranch = seededProcess(current.tenantId, { status, branchId, yardId: randomUUID(), originAuthority: "PC" });
  const byAuthority = seededProcess(current.tenantId, { status, profileId, yardId: randomUUID(), originAuthority: "PC" });
  const outside = seededProcess(current.tenantId, { status, yardId: randomUUID(), originAuthority: "PM" });
  for (const row of [byYard, byBranch, byAuthority, outside]) repo.seedProcessForTests(row);
  await addRestriction(repo, current.tenantId, byAuthority.id, "BLOCK");

  const common = await service.list(current, { status });
  assert.deepEqual(common.items.map(({ id }) => id).sort(), [byYard.id, byBranch.id, byAuthority.id].sort());
  const aggregated = await service.list(current, { status, queue_totals: true, limit: 1, offset: 3 });
  assert.deepEqual(aggregated.items, []);
  assert.equal(aggregated.total, common.total);
  assert.deepEqual(aggregated.queueTotals?.map(({ total, withRestriction, byAuthority }) => ({ total, withRestriction, byAuthority })), [{
    total: 3, withRestriction: 1, byAuthority: [{ originAuthority: "PC", count: 2 }, { originAuthority: "PRF", count: 1 }],
  }]);

  const empty = await service.list(unassigned, { status, queue_totals: true });
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.queueTotals, []);
});
