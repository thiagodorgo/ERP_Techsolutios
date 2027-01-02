import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { reconcileTenantRemovals } from "../src/modules/impound/impound.reconcile.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { ImpoundError } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const connection = process.env.DATABASE_URL;
assert.ok(connection, "DATABASE_URL do PostgreSQL descartável é obrigatório");

async function fixture(run: (ctx: {
  tenantId: string;
  branchId: string;
  yardId: string;
  profileId: string;
  workOrderId: string;
  repo: RlsPrismaImpoundRepository;
  roleClient: Awaited<ReturnType<typeof createEphemeralRole>>["client"];
}) => Promise<void>) {
  const admin = createPrismaClient(connection!);
  let tenantId: string | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  try {
    role = await createEphemeralRole(admin, connection!);
    const [posture] = await role.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    const tag = randomUUID().slice(0, 8);
    const tenant = await admin.tenant.create({ data: { name: `Varredura ${tag}`, slug: `sweep-patio-${tag}` } });
    tenantId = tenant.id;
    const branch = await admin.branch.create({ data: { tenant_id: tenant.id, name: `Filial ${tag}`, code: `FIL-${tag}` } });
    const yard = await admin.yard.create({ data: { tenant_id: tenant.id, branch_id: branch.id, name: `Pátio ${tag}`, address: "Rua Exemplo, 1" } });
    const profile = await admin.jurisdictionProfile.create({ data: { tenant_id: tenant.id, name: `Perfil ${tag}`, scope: "PUBLIC_AGREEMENT" } });
    const catalog = await admin.serviceCatalog.create({ data: { tenant_id: tenant.id, name: `Remoção ${tag}`, custody_profile_id: profile.id } });
    const workOrder = await admin.workOrder.create({ data: {
      tenant_id: tenant.id,
      code: `WO-${tag}`,
      title: "Remoção",
      status: "completed",
      completed_at: new Date("2026-01-01T12:00:00Z"),
      service_catalog_id: catalog.id,
      yard_id: yard.id,
    } });
    const repo = new RlsPrismaImpoundRepository(role.client);
    await run({ tenantId: tenant.id, branchId: branch.id, yardId: yard.id, profileId: profile.id, workOrderId: workOrder.id, repo, roleClient: role.client });
  } finally {
    try {
      if (tenantId) {
        await admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx as never, tenantId!, []);
        }, { timeout: 60_000 });
      }
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  }
}

test("T-03a: varredura idempotente grava o pátio da OS e a filial do pátio", { timeout: 180_000 }, async () => {
  await fixture(async ({ tenantId, branchId, yardId, workOrderId, repo, roleClient }) => {
    const service = new ImpoundService(repo);
    const scan = () => reconcileTenantRemovals(roleClient, tenantId, service, new Date("2026-01-02T00:00:00Z"));
    assert.equal(await scan(), 1);
    assert.equal(await scan(), 0);
    const processes = await withTenantRls(roleClient, tenantId, (tx) => tx.impoundProcess.findMany({
      where: { tenant_id: tenantId, service_order_id: workOrderId },
      select: { yard_id: true, branch_id: true },
    }));
    assert.deepEqual(processes, [{ yard_id: yardId, branch_id: branchId }]);
  });
});

test("T-03b: abertura direta sem pátio recusa antes de gravar identidade, processo ou evento", { timeout: 180_000 }, async () => {
  await fixture(async ({ tenantId, profileId, workOrderId, repo, roleClient }) => {
    const counts = () => withTenantRls(roleClient, tenantId, async (tx) => ({
      identities: await tx.thirdPartyVehicleIdentity.count({ where: { tenant_id: tenantId } }),
      processes: await tx.impoundProcess.count({ where: { tenant_id: tenantId } }),
      events: await tx.custodyEvent.count({ where: { tenant_id: tenantId } }),
    }));
    const before = await counts();
    let failure: unknown;
    try {
      await repo.openFromRemovalAtomic({
        tenantId,
        serviceOrderId: workOrderId,
        profileId,
        originAuthority: "Autoridade sintética",
        unidentifiedReason: "Aguardando vistoria",
        completedAt: new Date("2026-01-01T12:00:00Z"),
        vehiclePlate: "ABC1D23",
      });
    } catch (error) {
      failure = error;
    }
    const after = await counts();
    assert.deepEqual({
      status: failure instanceof ImpoundError ? failure.statusCode : undefined,
      reason: failure instanceof ImpoundError ? failure.reason : undefined,
      counts: after,
    }, { status: 422, reason: "removal_yard_required", counts: before });
    assert.ok(failure instanceof ImpoundError);
  });
});
