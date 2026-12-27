import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const ORG_A = "00000000-0000-4000-8000-000000000101";
const ORG_B = "00000000-0000-4000-8000-000000000102";
const ORG_C = "00000000-0000-4000-8000-000000000103";

type JsonResponse = { readonly status: number; readonly body: any };
type Fixture = {
  readonly baseUrl: string;
  readonly tenants: readonly Tenant[];
  readonly users: ReadonlyMap<string, User>;
  readonly processA: string;
  readonly processB: string;
  readonly processWithoutBranch: string;
  readonly yardA: string;
  readonly yardBranchA: string;
  readonly entryBranchA: string;
  readonly uopA: string;
};

function minimumEntry(yardId: string, overrides: Record<string, unknown> = {}) {
  return {
    profile_id: randomUUID(),
    origin_authority: "Autoridade de teste",
    vehicle_plate: "ABC1D23",
    vehicle_brand: "Marca",
    owner_name: "Proprietario de teste",
    vehicle_model: "Modelo",
    vehicle_color: "Cinza",
    removal_document_number: `REM-${randomUUID().slice(0, 8)}`,
    yard_id: yardId,
    ...overrides,
  };
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const [{ createApp }, coreModule, storeModule, branches, impound] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/impound/impound.service.js"),
  ]);
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  branches.resetBranchRuntimeForTests();
  impound.resetImpoundRuntimeForTests();
  const store = new storeModule.InMemoryCoreSaasStore();
  const core = new coreModule.CoreSaasRegistry(store);
  const tenants = [ORG_A, ORG_B, ORG_C].map((id, index) => store.saveTenant({
    id,
    name: `Organização sintética ${index}`,
    status: "active",
    modules: ["dashboard", "patios"],
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  }));
  const users = new Map<string, User>();
  for (const tenant of tenants) {
    for (const role of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      const input = { tenantId: tenant.id, name: `Teste ${role}`, email: `${role}-${tenant.id.slice(-3)}@example.test`, roles: [role] as Role[] };
      const user = role === "super_admin" || role === "platform_admin"
        ? store.saveUser({ id: randomUUID(), ...input, branchIds: [], teams: [], status: "active", createdAt: new Date("2026-01-01T00:00:00.000Z") })
        : core.createUser(input);
      users.set(`${tenant.id}:${role}`, user);
    }
  }

  const branchService = branches.createMemoryBranchService();
  const manager = (tenantId: string) => ({
    tenantId,
    userId: users.get(`${tenantId}:manager`)!.id,
    roles: ["manager"],
    permissions: ROLE_PERMISSIONS.manager,
  } as never);
  const yardA = randomUUID();
  const yardB = randomUUID();
  const yardWithoutBranch = randomUUID();
  const yardBranch = await branchService.create(manager(ORG_A), {
    name: "Filial Centro",
    tradeName: "Depósito Central",
    code: "CENTRO",
    cnpj: "00000000000191",
    phone: "1133334444",
    companyEmail: "contato@example.test",
    postalCode: "01001000",
    street: "Rua A",
    number: "100",
    district: "Centro",
    city: "Cidade",
    state: "SP",
  });
  const branchRepo = branches.getMemoryBranchRepositoryForTests();
  branchRepo.registerYardForTests(ORG_A, yardA, yardBranch.id);
  const entryBranch = await branchService.create(manager(ORG_A), { name: "Setor divergente", code: "SETOR", kind: "SETOR", parent_branch_id: yardBranch.id });
  const uop = await branchService.create(manager(ORG_A), { name: "UOP divergente", code: "UOP", kind: "UOP", parent_branch_id: entryBranch.id, yard_id: yardA });
  const foreignBranch = await branchService.create(manager(ORG_B), { ...FILIAL_COMPLETA, name: "Filial vizinha", code: "VIZINHA" });
  branchRepo.registerYardForTests(ORG_B, yardB, foreignBranch.id);
  branchRepo.registerYardForTests(ORG_A, yardWithoutBranch);

  const impoundService = impound.createMemoryImpoundService();
  const actor = (tenantId: string) => ({ tenantId, userId: users.get(`${tenantId}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager } as never);
  const processA = await impoundService.create(actor(ORG_A), withVehicleType(actor(ORG_A), minimumEntry(yardA, { branch_id: entryBranch.id, uop_id: uop.id })));
  const processB = await impoundService.create(actor(ORG_B), withVehicleType(actor(ORG_B), minimumEntry(yardB, { vehicle_plate: "XYZ9K87" })));
  const noBranch = await impoundService.create(actor(ORG_A), withVehicleType(actor(ORG_A), minimumEntry(yardWithoutBranch, { vehicle_plate: "DEF4G56" })));

  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    await run({
      baseUrl: `http://127.0.0.1:${address.port}/api/v1`, tenants, users,
      processA: processA.id, processB: processB.id, processWithoutBranch: noBranch.id,
      yardA, yardBranchA: yardBranch.id, entryBranchA: entryBranch.id, uopA: uop.id,
    });
  } finally {
    await close(server);
    branches.resetBranchRuntimeForTests();
    impound.resetImpoundRuntimeForTests();
  }
}

function headers(fixture: Fixture, tenantIndex: number, role: Role, extra: Record<string, string> = {}): Record<string, string> {
  const tenant = fixture.tenants[tenantIndex]!;
  return {
    "x-tenant-id": tenant.id,
    "x-user-id": fixture.users.get(`${tenant.id}:${role}`)!.id,
    "x-role": role,
    ...extra,
  };
}

async function json(fixture: Fixture, path: string, requestHeaders: Record<string, string>): Promise<JsonResponse> {
  const response = await fetch(`${fixture.baseUrl}${path}`, { headers: requestHeaders });
  return { status: response.status, body: await response.json() };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("T-01: os 32 papéis — 200 com o timbre para quem tem impound:read, 403 permission_required para quem não tem", async () => {
  await withFixture(async (f) => {
    const roles = Object.keys(ROLE_PERMISSIONS) as Role[];
    assert.equal(roles.length, 32);
    for (const role of roles) {
      const got = await json(f, `/impound-processes/${f.processA}/issuing-letterhead`, headers(f, 0, role));
      if (ROLE_PERMISSIONS[role].includes("impound:read")) assert.equal(got.status, 200, role);
      else {
        assert.equal(got.status, 403, role);
        assert.equal(got.body.error.reason, "permission_required", role);
      }
    }
  });
});

test("T-02: pátio de outra organização devolve o mesmo status:code:reason:corpo do UUID aleatório", async () => {
  await withFixture(async (f) => {
    const h = headers(f, 0, "legacy_yard_operator");
    const foreign = await json(f, `/impound-processes/${f.processB}/issuing-letterhead`, h);
    const missing = await json(f, `/impound-processes/${randomUUID()}/issuing-letterhead`, h);
    assert.deepEqual(foreign, missing);
    assert.equal(foreign.status, 404);
  });
});

test("T-03: processo fora do recorte do ator devolve o mesmo 404 do inexistente", async () => {
  await withFixture(async (f) => {
    const impound = await import("../src/modules/impound/impound.service.js");
    const branches = await import("../src/modules/branches/branch.service.js");
    const accessScopes = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: randomUUID() }] };
    const service = new ImpoundService(impound.getMemoryImpoundRepositoryForTests(), undefined, accessScopes as never, undefined, undefined, branches.getMemoryBranchRepositoryForTests());
    const actor = { tenantId: ORG_A, userId: randomUUID(), roles: ["legacy_yard_operator"], permissions: ["impound:read"] } as never;
    const capture = async (id: string) => service.getIssuingLetterhead(actor, id).then(() => null, (error: any) => ({ status: error.statusCode, code: error.code, reason: error.reason, message: error.message }));
    assert.deepEqual(await capture(f.processA), await capture(randomUUID()));
  });
});

test("T-04: o payload tem exatamente as chaves do contrato e nenhum identificador interno", async () => {
  await withFixture(async (f) => {
    const got = await json(f, `/impound-processes/${f.processA}/issuing-letterhead`, headers(f, 0, "legacy_yard_operator"));
    assert.equal(got.status, 200);
    assert.deepEqual(Object.keys(got.body.data).sort(), ["address", "cnpj", "companyEmail", "displayName", "phone", "source"]);
    assert.deepEqual(Object.keys(got.body.data.address).sort(), ["city", "district", "number", "postalCode", "state", "street"]);
    assert.equal(JSON.stringify(got.body).match(/tenant|branchId|yardId|attachment|storage|bucket|path|base64/gi), null);
  });
});

test("T-05: pátio sem filial é 404 letterhead_not_found; UUID inválido é 400 invalid_uuid antes de qualquer leitura", async () => {
  await withFixture(async (f) => {
    const branches = await import("../src/modules/branches/branch.service.js");
    const repo = branches.getMemoryBranchRepositoryForTests();
    const original = repo.findYardBranchId.bind(repo);
    let reads = 0;
    repo.findYardBranchId = async (tenantId, yardId) => { reads += 1; return original(tenantId, yardId); };
    try {
      const h = headers(f, 0, "legacy_yard_operator");
      const absent = await json(f, `/impound-processes/${f.processWithoutBranch}/issuing-letterhead`, h);
      assert.equal(absent.status, 404);
      assert.equal(absent.body.error.code, "IMPOUND_LETTERHEAD_NOT_FOUND");
      assert.equal(absent.body.error.reason, "letterhead_not_found");
      const afterAbsent = reads;
      const malformed = await json(f, "/impound-processes/not-a-uuid/issuing-letterhead", h);
      assert.equal(malformed.status, 400);
      assert.equal(malformed.body.error.reason, "invalid_uuid");
      assert.equal(reads, afterAbsent, "UUID inválido não alcança o leitor de filial");
    } finally { repo.findYardBranchId = original; }
  });
});

test("T-06: a leitura estreita não abre o cadastro — /branches/:id e /yards/:id seguem 403 para o mesmo ator", async () => {
  await withFixture(async (f) => {
    const h = headers(f, 0, "legacy_yard_operator");
    assert.equal((await json(f, `/impound-processes/${f.processA}/issuing-letterhead`, h)).status, 200);
    for (const path of [`/branches/${f.yardBranchA}`, `/yards/${f.yardA}`]) {
      const denied = await json(f, path, h);
      assert.equal(denied.status, 403, path);
      assert.equal(denied.body.error.reason, "permission_required", path);
    }
  });
});

test("T-07: perfil legado com X-Screen-Path de outra tela continua 200 na rota do timbre", async () => {
  await withFixture(async (f) => {
    const got = await json(f, `/impound-processes/${f.processA}/issuing-letterhead`, headers(f, 0, "legacy_yard_operator", { "x-screen-path": "/outra-tela" }));
    assert.equal(got.status, 200);
  });
});

test("T-08: a filial é a do PÁTIO do processo, não a do setor nem a da UOP lançados no processo", async () => {
  await withFixture(async (f) => {
    const got = await json(f, `/impound-processes/${f.processA}/issuing-letterhead`, headers(f, 0, "legacy_yard_operator"));
    assert.equal(got.status, 200);
    assert.equal(got.body.data.displayName, "Depósito Central");
    assert.notEqual(f.yardBranchA, f.entryBranchA);
    assert.notEqual(f.yardBranchA, f.uopA);
  });
});
