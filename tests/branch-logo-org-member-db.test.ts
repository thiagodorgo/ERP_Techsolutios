import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { AttachmentService } from "../src/modules/attachments/attachment.service.js";
import { RlsPrismaAttachmentRepository } from "../src/modules/attachments/attachment-prisma.repository.js";
import type { AttachmentEntityResolver } from "../src/modules/attachments/attachment-entity-resolver.js";
import { BranchService } from "../src/modules/branches/branch.service.js";
import { RlsPrismaBranchRepository } from "../src/modules/branches/branch-prisma.repository.js";
import { PNG_BYTES, uploadFile } from "./helpers/upload-fixtures.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { FILIAL_COMPLETA } from "./helpers/filial-completa.js";

const url = process.env.DATABASE_URL;
const ORGS = [
  "00000613-0002-4000-8000-000000000001",
  "00000613-0002-4000-8000-000000000002",
  "00000613-0002-4000-8000-000000000003",
] as const;

if (!url) {
  test("F2a logo DB requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;
  let ids: { branches: string[]; yards: string[]; attachments: string[]; users: string[]; bytes: Buffer[] };

  before(async () => {
    // A família deste arquivo é exclusiva; reexecução apaga apenas os seus IDs.
    await admin.attachment.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [...ORGS] } } });
    ids = { branches: [], yards: [], attachments: [], users: [], bytes: [] };
    const branchRepo = new RlsPrismaBranchRepository(admin);
    const descriptor: AttachmentEntityResolver = {
      entityTypes: () => ["branch"],
      descriptorFor: (kind) => kind === "branch" ? {
        permRead: "branches:read", permCreate: "branches:update", permUpdate: "branches:update",
        get: async (actor, id) => branchRepo.findById(actor.tenantId, id),
      } : undefined,
    };
    const attachmentService = new AttachmentService(new RlsPrismaAttachmentRepository(admin), descriptor);
    const branchService = new BranchService(branchRepo, async () => attachmentService);
    for (let index = 0; index < ORGS.length; index += 1) {
      const tenantId = ORGS[index]!;
      await admin.tenant.create({ data: { id: tenantId, name: `Organização fictícia ${index}`, slug: `leg-imp-f2-0002-${"abc"[index]}` } });
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: `Usuário fictício ${index}`, email: `f2a-logo-${index}@example.invalid` } });
      const actor = { tenantId, userId: user.id, roles: ["manager"], permissions: ["branches:update", "branches:read"] } as never;
      const branch = await branchService.create(actor, { ...FILIAL_COMPLETA, name: `Filial fictícia ${index}`, code: `F2A-${index}` });
      const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: `Pátio fictício ${index}`, address: `Rua fictícia ${index}` } });
      const bytes = Buffer.concat([PNG_BYTES, Buffer.from([index])]);
      const uploaded = await branchService.uploadLogo(actor, branch.id, { entityType: "", entityId: "", file: uploadFile(bytes, `logo-${index}.png`, "image/png") } as never);
      ids.branches.push(branch.id); ids.yards.push(yard.id); ids.attachments.push(uploaded.attachment.id); ids.users.push(user.id); ids.bytes.push(bytes);
    }
    role = await createEphemeralRole(admin, url);
  });

  after(async () => {
    try {
      if (role) await role.drop();
      await admin.attachment.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
      await admin.yard.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
      await admin.branch.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
      await admin.user.deleteMany({ where: { tenant_id: { in: [...ORGS] } } });
      await admin.tenant.deleteMany({ where: { id: { in: [...ORGS] } } });
    } finally { await admin.$disconnect(); }
  });

  test("T-db-05a: o papel de leitura é Postgres 16 sem superusuário nem bypass", async () => {
    const rows = await role!.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(rows, [{ rolsuper: false, rolbypassrls: false }]);
    const version = await role!.client.$queryRawUnsafe<Array<{ n: number }>>("SELECT current_setting('server_version_num')::int AS n");
    assert.ok(version[0]!.n >= 160000 && version[0]!.n < 170000);
  });

  test("T-db-05b: papel sem branches:read lê logo próprio e não o de outra organização", async () => {
    const attachmentService = new AttachmentService(new RlsPrismaAttachmentRepository(role!.client), { entityTypes: () => [], descriptorFor: () => undefined });
    const service = new BranchService(new RlsPrismaBranchRepository(role!.client), async () => attachmentService);
    const actorA = { tenantId: ORGS[0], userId: ids.users[0], roles: ["legacy_release_operator"], permissions: [] } as never;
    const actorB = { tenantId: ORGS[1], userId: ids.users[1], roles: ["legacy_release_operator"], permissions: [] } as never;
    const own = await service.getLogoDownload(actorA, ids.branches[0]!);
    assert.deepEqual(await bodyBytes(own.body), ids.bytes[0]);
    const cross = await service.getLogoDownload(actorB, ids.branches[0]!)
      .then(async (download) => ({ status: 200, bytes: await bodyBytes(download.body) }),
        (error: { statusCode: number }) => ({ status: error.statusCode, bytes: Buffer.alloc(0) }));
    assert.equal(cross.bytes.includes(ids.bytes[0]!), false, "bytes do logo A no ator B");
    assert.equal(cross.status, 404);
  });

  test("T-db-07: logo por pátio mantém tenant do ator no leitor e valida UUID", async () => {
    const calls: Array<[string, string]> = [];
    class CountingRepository extends RlsPrismaBranchRepository {
      override findYardBranchId(tenantId: string, yardId: string) {
        calls.push([tenantId, yardId]);
        return super.findYardBranchId(tenantId, yardId);
      }
    }
    const attachmentService = new AttachmentService(new RlsPrismaAttachmentRepository(role!.client), { entityTypes: () => [], descriptorFor: () => undefined });
    const service = new BranchService(new CountingRepository(role!.client), async () => attachmentService);
    const actor = { tenantId: ORGS[0], userId: ids.users[0], roles: ["legacy_release_operator"], permissions: [] } as never;
    const own = await service.getLogoDownloadByYard(actor, ids.yards[0]!);
    assert.deepEqual(calls, [[actor.tenantId, ids.yards[0]]], "o controle positivo passa pelo leitor com o tenant do ator");
    assert.deepEqual(await bodyBytes(own.body), ids.bytes[0]);
    for (const index of [1, 2]) {
      const before = calls.length;
      await assert.rejects(() => service.getLogoDownloadByYard(actor, ids.yards[index]!), (error: unknown) =>
        typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 404);
      assert.deepEqual(calls[before], [ORGS[0], ids.yards[index]]);
    }
    const before = calls.length;
    await assert.rejects(() => service.getLogoDownloadByYard(actor, "abc"), (error: unknown) =>
      typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 400 && "code" in error && error.code === "BRANCH_INVALID" && "reason" in error && error.reason === "invalid_uuid");
    assert.equal(calls.length, before);
    await assert.rejects(() => service.getLogoDownloadByYard({ ...actor, roles: [] }, "abc"), (error: unknown) =>
      typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 403 && "reason" in error && error.reason === "role_required");
  });
}

async function bodyBytes(body: Buffer | NodeJS.ReadableStream): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
