import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { ROLE_PERMISSIONS, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant, User } from "../src/modules/core-saas/types/core-saas.types.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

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
  readonly logoAttachmentIds: readonly string[];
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
  const logoAttachmentIds: string[] = [];
  for (let index = 0; index < tenants.length; index += 1) {
    const tenant = tenants[index]!;
    const actor = { tenantId: tenant.id, userId: users.get(`${tenant.id}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager } as never;
    const branch = await service.create(actor, { ...FILIAL_COMPLETA, name: `Filial ${index}`, code: `F${index}` });
    const bytes = Buffer.concat([PNG_BYTES, Buffer.from([index])]);
    const uploaded = await service.uploadLogo(actor, branch.id, { entityType: "", entityId: "", file: uploadFile(bytes, `logo-${index}.png`, "image/png") } as never);
    const yardId = randomUUID();
    branches.getMemoryBranchRepositoryForTests().registerYardForTests(tenant.id, yardId, branch.id);
    branchIds.push(branch.id);
    yardIds.push(yardId);
    logoBytes.push(bytes);
    logoAttachmentIds.push(uploaded.attachment.id);
  }
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  const address = server.address() as AddressInfo;
  const fixture: Fixture = { baseUrl: `http://127.0.0.1:${address.port}`, tenants, users, branches: branchIds, yards: yardIds, logoBytes, logoAttachmentIds };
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

async function attachmentSession(f: Fixture, tenantIndex: number, role: Role): Promise<Record<string, string>> {
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const tenant = f.tenants[tenantIndex]!;
  const user = f.users.get(`${tenant.id}:${role}`)!;
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: [role] });
  return { authorization: `Bearer ${token}` };
}

async function image(f: Fixture, path: string, h?: Record<string, string>) {
  const response = await fetch(`${f.baseUrl}/api/v1${path}`, { headers: h });
  return { status: response.status, type: response.headers.get("content-type") ?? "", bytes: Buffer.from(await response.arrayBuffer()) };
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("T-logo-01: os 32 papéis leem somente o binário do logo da própria organização", async () => {
  await withFixture(async (f) => {
    const roles = Object.keys(ROLE_PERMISSIONS) as Role[];
    assert.equal(roles.length, 32);
    for (const role of roles) {
      const got = await image(f, `/branches/${f.branches[0]}/logo`, headers(f, 0, role));
      assert.equal(got.status, 200, role);
      assert.deepEqual(got.bytes, f.logoBytes[0], role);
    }
  });
});

test("T-logo-02: outra organização recebe a mesma resposta da filial inexistente", async () => {
  await withFixture(async (f) => {
    for (const role of ["tenant_admin", "legacy_release_operator"] as const) {
      const h = headers(f, 1, role);
      const missing = await image(f, `/branches/${randomUUID()}/logo`, h);
      const got = await image(f, `/branches/${f.branches[0]}/logo`, h);
      assert.equal(got.bytes.includes(f.logoBytes[0]!), false, role);
      assert.equal(got.type.startsWith("image/"), false, role);
      assert.deepEqual(got.bytes, missing.bytes, role);
      assert.equal(got.status, 404, role);
    }
  });
});

test("T-logo-03: abrir a imagem não abre o cadastro nem os anexos genéricos", async () => {
  await withFixture(async (f) => {
    const h = headers(f, 0, "legacy_release_operator");
    const session = await attachmentSession(f, 0, "legacy_release_operator");
    for (const path of ["/branches", `/branches/${f.branches[0]}`, `/attachments?entity_type=branch&entity_id=${f.branches[0]}`, `/attachments/${f.logoAttachmentIds[0]}/download`]) {
      const got = await image(f, path, path.startsWith("/attachments") ? session : h);
      assert.equal(got.status, 403, path);
      assert.equal(got.bytes.includes(f.logoBytes[0]!), false, path);
      assert.equal(got.bytes.toString("utf8").includes(f.logoAttachmentIds[0]!), false, path);
    }
    for (const method of ["POST", "DELETE"]) {
      const response = await fetch(`${f.baseUrl}/api/v1/branches/${f.branches[0]}/logo`, { method, headers: h });
      assert.equal(response.status, 403, method);
    }
  });
});

test("T-logo-04: sem autenticação, sem papel e filial sem logo", async () => {
  await withFixture(async (f) => {
    const unauthenticated = await image(f, `/branches/${f.branches[0]}/logo`);
    const control = await image(f, "/branches");
    assert.equal(unauthenticated.status, control.status);
    const { createMemoryBranchService } = await import("../src/modules/branches/branch.service.js");
    const service = createMemoryBranchService();
    const actor = { tenantId: ORG_A, userId: f.users.get(`${ORG_A}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager } as never;
    const branch = await service.create(actor, { ...FILIAL_COMPLETA, name: "Sem imagem", code: "SEM" });
    const noLogo = await image(f, `/branches/${branch.id}/logo`, headers(f, 0, "manager"));
    assert.equal(noLogo.status, 404);
    assert.equal(JSON.parse(noLogo.bytes.toString("utf8")).error.reason, "logo_not_found");
    const noRole = await image(f, `/branches/${f.branches[0]}/logo`, { "x-tenant-id": ORG_A, "x-user-id": f.users.get(`${ORG_A}:manager`)!.id });
    assert.equal(noRole.status, 403);
    assert.equal(JSON.parse(noRole.bytes.toString("utf8")).error.reason, "role_required");
    await assert.rejects(() => service.getLogoDownload({ ...actor, roles: [] }, branch.id), (error: unknown) =>
      typeof error === "object" && error !== null && "reason" in error && error.reason === "role_required");
  });
});

test("T-logo-05: só o anexo marcado como logo daquela filial entrega bytes", async () => {
  await withFixture(async (f) => {
    const branches = await import("../src/modules/branches/branch.service.js");
    const attachments = await import("../src/modules/attachments/attachment.service.js");
    const actor = { tenantId: ORG_A, userId: f.users.get(`${ORG_A}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager } as never;
    const service = branches.createMemoryBranchService();
    const otherBranch = await service.create(actor, { ...FILIAL_COMPLETA, name: "Outra filial", code: "OUT" });
    const otherBytes = Buffer.concat([PNG_BYTES, Buffer.from([99])]);
    const uploaded = await service.uploadLogo(actor, otherBranch.id, {
      entityType: "", entityId: "", file: uploadFile(otherBytes, "outro.png", "image/png"),
    } as never);
    const repo = branches.getMemoryBranchRepositoryForTests();
    await repo.update({ tenantId: ORG_A, branchId: f.branches[0]!, logoAttachmentId: uploaded.attachment.id });
    const foreignBranchLogo = await image(f, `/branches/${f.branches[0]}/logo`, headers(f, 0, "manager"));
    assert.equal(foreignBranchLogo.bytes.includes(otherBytes), false);
    assert.equal(foreignBranchLogo.status, 404);

    const attachmentRepo = attachments.getMemoryAttachmentRepositoryForTests();
    const wrongType = await attachmentRepo.createAttachment({
      tenantId: ORG_A, entityType: "other", entityId: f.branches[0]!, fileUrl: uploaded.attachment.fileUrl,
      fileName: uploaded.attachment.fileName, extension: uploaded.attachment.extension,
      contentType: uploaded.attachment.contentType, sizeBytes: uploaded.attachment.sizeBytes,
      checksumSha256: uploaded.attachment.checksumSha256, storageProvider: uploaded.attachment.storageProvider,
      storageKey: uploaded.attachment.storageKey, status: "stored", uploadedBy: actor.userId, createdBy: actor.userId,
    });
    assert.ok(wrongType);
    await repo.update({ tenantId: ORG_A, branchId: f.branches[0]!, logoAttachmentId: wrongType.id });
    const wrongEntity = await image(f, `/branches/${f.branches[0]}/logo`, headers(f, 0, "manager"));
    assert.equal(wrongEntity.bytes.includes(otherBytes), false);
    assert.equal(wrongEntity.status, 404);
  });
});

test("T-logo-06: logo pelo pátio da organização para todos os papéis sem permissão cadastral", async () => {
  await withFixture(async (f) => {
    const { getMemoryBranchRepositoryForTests } = await import("../src/modules/branches/branch.service.js");
    const secondYard = randomUUID();
    getMemoryBranchRepositoryForTests().registerYardForTests(ORG_A, secondYard, f.branches[0]);
    for (const role of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      const got = await image(f, `/branches/logo-by-yard/${f.yards[0]}`, headers(f, 0, role));
      assert.equal(got.status, 200, role);
      assert.deepEqual(got.bytes, f.logoBytes[0], role);
    }
    const otherYardSameOrg = await image(f, `/branches/logo-by-yard/${secondYard}`, headers(f, 0, "legacy_yard_operator"));
    assert.equal(otherYardSameOrg.status, 200);
    assert.deepEqual(otherYardSameOrg.bytes, f.logoBytes[0]);
  });
});

test("T-logo-07: pátio de outra organização não entrega imagem nem metadados", async () => {
  await withFixture(async (f) => {
    const { getMemoryBranchRepositoryForTests } = await import("../src/modules/branches/branch.service.js");
    const repo = getMemoryBranchRepositoryForTests();
    const original = repo.findYardBranchId.bind(repo);
    const calls: Array<[string, string]> = [];
    repo.findYardBranchId = async (tenantId, yardId) => { calls.push([tenantId, yardId]); return original(tenantId, yardId); };
    const h = headers(f, 0, "manager");
    try {
      const missing = await image(f, `/branches/logo-by-yard/${randomUUID()}`, h);
      for (const index of [1, 2]) {
        const before = calls.length;
        const got = await image(f, `/branches/logo-by-yard/${f.yards[index]}`, h);
        assert.deepEqual(calls[before], [ORG_A, f.yards[index]], `tenant do leitor ${index}`);
        assert.equal(got.bytes.includes(f.logoBytes[index]!), false);
        assert.deepEqual(got.bytes, missing.bytes);
        assert.equal(got.status, 404);
      }
    } finally { repo.findYardBranchId = original; }
  });
});

test("T-logo-08: yardId inválido é 400 antes do leitor, sem papel é 403", async () => {
  await withFixture(async (f) => {
    const { createMemoryBranchService } = await import("../src/modules/branches/branch.service.js");
    const { getMemoryBranchRepositoryForTests } = await import("../src/modules/branches/branch.service.js");
    const repo = getMemoryBranchRepositoryForTests();
    const original = repo.findYardBranchId.bind(repo);
    let reads = 0;
    repo.findYardBranchId = async (tenantId, yardId) => { reads += 1; return original(tenantId, yardId); };
    const service = createMemoryBranchService();
    const actor = { tenantId: ORG_A, userId: f.users.get(`${ORG_A}:manager`)!.id, roles: [], permissions: ROLE_PERMISSIONS.manager } as never;
    try {
      const malformed = await image(f, "/branches/logo-by-yard/abc", headers(f, 0, "manager"));
      assert.equal(malformed.status, 400);
      const body = JSON.parse(malformed.bytes.toString("utf8"));
      assert.equal(body.error.code, "BRANCH_INVALID");
      assert.equal(body.error.reason, "invalid_uuid");
      assert.equal(reads, 0);
      await assert.rejects(() => service.getLogoDownloadByYard(actor, "abc"), (error: unknown) =>
        typeof error === "object" && error !== null && "reason" in error && error.reason === "role_required");
      assert.equal(reads, 0);
    } finally { repo.findYardBranchId = original; }
  });
});

test("T-logo-09: operador de liberação recebe o SVG guardado após a troca do logo", async () => {
  await withFixture(async (f) => {
    const { createMemoryBranchService } = await import("../src/modules/branches/branch.service.js");
    const { getMemoryAttachmentRepositoryForTests } = await import("../src/modules/attachments/attachment.service.js");
    const { EXIT_DOCUMENT_LOGO_RETENTION } = await import("../src/modules/attachments/attachment.repository.js");
    const service = createMemoryBranchService();
    const branchId = f.branches[0]!;
    const actor = { tenantId: ORG_A, userId: f.users.get(`${ORG_A}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager } as never;
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>');
    const old = await service.uploadLogo(actor, branchId, { entityType: "", entityId: "", file: uploadFile(svg, "antigo.svg", "image/svg+xml") });
    assert.equal(getMemoryAttachmentRepositoryForTests().markRetainedForBranchDocument(ORG_A, branchId, old.attachment.id, EXIT_DOCUMENT_LOGO_RETENTION.DRIVER_TERM), true);
    const current = await service.uploadLogo(actor, branchId, { entityType: "", entityId: "", file: uploadFile(PNG_BYTES, "atual.png", "image/png") });
    const h = headers(f, 0, "legacy_release_operator");
    const path = `/branches/${branchId}/logo`;
    const session = await attachmentSession(f, 0, "legacy_release_operator");
    assert.equal((await image(f, `/attachments/${old.attachment.id}/download`, session)).status, 403);
    const historical = await image(f, `${path}?attachmentId=${old.attachment.id}`, h);
    assert.equal(historical.status, 200);
    assert.match(historical.type, /^image\/svg\+xml(?:;|$)/);
    assert.deepEqual(historical.bytes, svg);
    for (const currentPath of [path, `${path}?attachmentId=${current.attachment.id.toUpperCase()}`]) {
      const logo = await image(f, currentPath, h);
      assert.equal(logo.status, 200);
      assert.deepEqual(logo.bytes, PNG_BYTES);
    }
    await service.removeLogo(actor, branchId);
    assert.equal((await image(f, path, h)).status, 404);
    assert.deepEqual(await image(f, `${path}?attachmentId=${old.attachment.id}`, h), historical);
  });
});

test("T-logo-10: logo por ID exige o vínculo com a organização e a filial, e a retenção do histórico", async () => {
  await withFixture(async (f) => {
    const { createMemoryBranchService, getMemoryBranchRepositoryForTests } = await import("../src/modules/branches/branch.service.js");
    const { getMemoryAttachmentRepositoryForTests } = await import("../src/modules/attachments/attachment.service.js");
    const { EXIT_DOCUMENT_LOGO_RETENTION } = await import("../src/modules/attachments/attachment.repository.js");
    const service = createMemoryBranchService();
    const branchId = f.branches[0]!;
    const retainedLogo = f.logoAttachmentIds[0]!;
    const actor = { tenantId: ORG_A, userId: f.users.get(`${ORG_A}:manager`)!.id, roles: ["manager"], permissions: ROLE_PERMISSIONS.manager } as never;
    const otherBranch = await service.create(actor, { ...FILIAL_COMPLETA, name: "Outra filial", code: "OUT" });
    const { attachment: otherLogo } = await service.uploadLogo(actor, otherBranch.id, {
      entityType: "", entityId: "", file: uploadFile(PNG_BYTES, "outro.png", "image/png"),
    });
    const repo = getMemoryAttachmentRepositoryForTests();
    assert.equal(repo.markRetainedForBranchDocument(ORG_A, otherBranch.id, otherLogo.id, EXIT_DOCUMENT_LOGO_RETENTION.REPAIR_SHOP_TERM), true);
    assert.equal(repo.markRetainedForBranchDocument(ORG_A, branchId, retainedLogo, EXIT_DOCUMENT_LOGO_RETENTION.REPAIR_SHOP_TERM), true);
    assert.equal(repo.markRetainedForBranchDocument(ORG_B, f.branches[1]!, f.logoAttachmentIds[1]!, EXIT_DOCUMENT_LOGO_RETENTION.REPAIR_SHOP_TERM), true);
    // Deixa um anexo da própria filial no storage, sem vínculo atual e sem retenção.
    const { attachment: unretained } = await service.uploadLogo(actor, branchId, {
      entityType: "", entityId: "", file: uploadFile(PNG_BYTES, "sem-retencao.png", "image/png"),
    });
    await getMemoryBranchRepositoryForTests().update({ tenantId: ORG_A, branchId, logoAttachmentId: retainedLogo });
    const h = headers(f, 0, "legacy_release_operator");
    const path = `/branches/${branchId}/logo`;
    const missing = await image(f, `${path}?attachmentId=${randomUUID()}`, h);
    assert.equal(missing.status, 404, "ID inexistente");
    for (const [label, id] of [["outra filial", otherLogo.id], ["outra organização", f.logoAttachmentIds[1]], ["sem retenção", unretained.id]]) {
      const response = await image(f, `${path}?attachmentId=${id}`, h);
      assert.equal(response.status, 404, label);
      assert.deepEqual(response, missing, label);
    }
    for (const query of ["attachmentId=abc", "attachmentId=", `attachmentId=${retainedLogo}&attachmentId=${retainedLogo}`]) {
      const malformed = await image(f, `${path}?${query}`, h);
      assert.equal(malformed.status, 400, query);
      assert.equal(JSON.parse(malformed.bytes.toString("utf8")).error.code, "BRANCH_INVALID");
    }
  });
});
