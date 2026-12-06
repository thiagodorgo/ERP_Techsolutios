import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const ORG_A = "00000000-0000-4000-8000-000000000001";
const ORG_B = "00000000-0000-4000-8000-000000000002";
const ORG_C = "00000000-0000-4000-8000-000000000003";

type Fixture = {
  readonly baseUrl: string;
  readonly tenants: readonly Tenant[];
  readonly users: ReadonlyMap<string, User>;
  readonly branches: readonly string[];
  readonly yards: readonly string[];
  readonly logoBytes: readonly Buffer[];
};

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, branches, attachments] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/branches/branch.service.js"),
    import("../src/modules/attachments/attachment.service.js"),
  ]);
  branches.resetBranchRuntimeForTests();
  attachments.resetAttachmentRuntimeForTests();
  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenants = [ORG_A, ORG_B, ORG_C].map((id, index) => store.saveTenant({
    id, name: `Organização fictícia ${index}`, status: "active", modules: ["dashboard", "patios"], createdAt: new Date("2026-01-01T00:00:00.000Z"),
  }));
  const users = new Map<string, User>();
  const roles = Object.keys(ROLE_PERMISSIONS) as Role[];
  for (const tenant of tenants) {
    for (const role of roles) {
      const input = { tenantId: tenant.id, name: `Teste ${role}`, email: `${role}-${tenant.id.slice(-1)}@example.test`, roles: [role] as Role[] };
      const user = role === "super_admin" || role === "platform_admin"
        ? store.saveUser({ id: randomUUID(), ...input, branchIds: [], teams: [], status: "active", createdAt: new Date("2026-01-01T00:00:00.000Z") })
        : core.createUser(input);
      users.set(`${tenant.id}:${role}`, user);
    }
  }
  const service = branches.createMemoryBranchService();
  const branchIds: string[] = [];
  const yardIds: string[] = [];
  const logoBytes: Buffer[] = [];
  for (let index = 0; index < tenants.length; index += 1) {
    const tenant = tenants[index]!;
    const actor = { tenantId: tenant.id, userId: users.get(`${tenant.id}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager } as never;
    const branch = await service.create(actor, { name: `Filial ${index}`, code: `F${index}` });
    const bytes = Buffer.concat([PNG_BYTES, Buffer.from([index])]);
    await service.uploadLogo(actor, branch.id, { entityType: "", entityId: "", file: uploadFile(bytes, `logo-${index}.png`, "image/png") } as never);
    const yardId = randomUUID();
    branches.getMemoryBranchRepositoryForTests().registerYardForTests(tenant.id, yardId, branch.id);
    branchIds.push(branch.id);
    yardIds.push(yardId);
    logoBytes.push(bytes);
  }
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const address = server.address() as AddressInfo;
  const fixture: Fixture = { baseUrl: `http://127.0.0.1:${address.port}`, tenants, users, branches: branchIds, yards: yardIds, logoBytes };
  try { await run(fixture); } finally {
    await close(server);
    branches.resetBranchRuntimeForTests();
    attachments.resetAttachmentRuntimeForTests();
  }
}

function headers(f: Fixture, tenantIndex: number, role: Role): Record<string, string> {
  const tenant = f.tenants[tenantIndex]!;
  return { "x-tenant-id": tenant.id, "x-user-id": f.users.get(`${tenant.id}:${role}`)!.id, "x-role": role };
}

async function image(f: Fixture, path: string, h?: Record<string, string>) {
  const response = await fetch(`${f.baseUrl}/api/v1${path}`, { headers: h });
  return { status: response.status, type: response.headers.get("content-type") ?? "", bytes: Buffer.from(await response.arrayBuffer()) };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("T-logo-01: os 31 papéis leem somente o binário do logo da própria organização", async () => {
  await withFixture(async (f) => {
    const roles = Object.keys(ROLE_PERMISSIONS) as Role[];
    assert.equal(roles.length, 31);
    for (const role of roles) {
      const got = await image(f, `/branches/${f.branches[0]}/logo`, headers(f, 0, role));
      assert.equal(got.status, 200, role);
      assert.deepEqual(got.bytes, f.logoBytes[0], role);
    }
  });
});

test("T-logo-06: logo pelo pátio da organização para todos os papéis sem permissão cadastral", async () => {
  await withFixture(async (f) => {
    for (const role of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      const got = await image(f, `/branches/logo-by-yard/${f.yards[0]}`, headers(f, 0, role));
      assert.equal(got.status, 200, role);
      assert.deepEqual(got.bytes, f.logoBytes[0], role);
    }
  });
});

test("T-logo-07: pátio de outra organização não entrega imagem nem metadados", async () => {
  await withFixture(async (f) => {
    const h = headers(f, 0, "manager");
    const missing = await image(f, `/branches/logo-by-yard/${randomUUID()}`, h);
    for (const index of [1, 2]) {
      const got = await image(f, `/branches/logo-by-yard/${f.yards[index]}`, h);
      assert.equal(got.bytes.includes(f.logoBytes[index]!), false);
      assert.deepEqual(got.bytes, missing.bytes);
      assert.equal(got.status, 404);
    }
  });
});

test("T-logo-08: yardId inválido é 400 antes do leitor, sem papel é 403", async () => {
  await withFixture(async (f) => {
    const malformed = await image(f, "/branches/logo-by-yard/abc", headers(f, 0, "manager"));
    assert.equal(malformed.status, 400);
    const body = JSON.parse(malformed.bytes.toString("utf8"));
    assert.equal(body.error.code, "BRANCH_INVALID");
    assert.equal(body.error.reason, "invalid_uuid");
  });
});
