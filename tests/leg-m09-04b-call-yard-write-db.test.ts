import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaAuthorityRemovalRepository } from "../src/modules/authority/authority-removal.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("04b-1 escrita de pátio exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  // decisoes-dono.md:3034 — o pátio que não serve não recusa o pedido: a linha entra sem ele, e a empresa escolhe.
  test("T-46 pátio de fora, desativado ou inexistente nunca é gravado, e o pedido entra", async () => {
    const { prisma: admin } = await import("../src/database/prisma.js");
    const suffix = randomUUID().slice(0, 8);
    const tenantA = await admin.tenant.create({ data: { name: `M09 A ${suffix}`, slug: `m09-a-${suffix}` } });
    const tenantB = await admin.tenant.create({ data: { name: `M09 B ${suffix}`, slug: `m09-b-${suffix}` } });
    const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA.id);
    const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB.id);
    const seed = await withTenantRls(admin, tenantA.id, async (tx) => {
      // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
      const [unit] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_units (tenant_id,kind,name) VALUES (${tenantA.id}::uuid,'ORGAO',${`Unidade A ${suffix}`}) RETURNING id
      `;
      const [credential] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO authority_credentials (tenant_id,authority_name,username,password_hash,authority_unit_id) VALUES (${tenantA.id}::uuid,'Órgão A',${`a-${suffix}`},'scrypt$1024$8$1$c2FsdA$aGFzaA',${unit!.id}::uuid) RETURNING id
      `;
      const yards = await tx.$queryRaw<Array<{ id: string; active: boolean }>>`
        INSERT INTO yards (tenant_id,branch_id,name,address,active) VALUES
          (${tenantA.id}::uuid,${branchA}::uuid,'Ativo','Rua A',true),(${tenantA.id}::uuid,${branchA}::uuid,'Inativo','Rua I',false)
        RETURNING id,active
      `;
      const [service] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO service_catalog (tenant_id,name) VALUES (${tenantA.id}::uuid,'Remoção') RETURNING id
      `;
      return { serviceId: service.id, credentialId: credential.id, active: yards.find((y) => y.active)!.id, inactive: yards.find((y) => !y.active)!.id };
    });
    const [yardB] = await withTenantRls(admin, tenantB.id, (tx) => tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id,branch_id,name,address,active) VALUES (${tenantB.id}::uuid,${branchB}::uuid,'Outro','Rua B',true) RETURNING id
    `);
    const role = await createEphemeralRole(admin, connectionString, (url) => createPrismaClient(url, { max: 2 }));
    try {
      const repository = new PrismaAuthorityRemovalRepository(role.client);
      const base = { tenantId: tenantA.id, credentialId: seed.credentialId, legalBasis: "Teste", removalServiceCatalogId: seed.serviceId, requestedAt: new Date() };
      for (const [yardId, plate] of [[yardB.id, "BAD1A11"], [seed.inactive, "BAD2A22"], [randomUUID(), "BAD3A33"]] as const) {
        assert.equal((await repository.createRemoval({ ...base, yardId, plate })).created, true);
      }
      assert.equal(await count(admin, tenantA.id), 3);
      const accepted = await repository.createRemoval({ ...base, yardId: seed.active, plate: "OKA1A11" });
      assert.equal(accepted.created, true);
      assert.equal((await repository.createRemoval({ ...base, plate: "OKB2B22" })).created, true);
      assert.equal(await admin.workOrder.count({ where: { tenant_id: tenantA.id } }), 0, "a OS só nasce no aceite");
      const rows = await admin.$queryRawUnsafe<Array<{ plate: string; yard_id: string | null }>>(
        "SELECT plate,yard_id FROM authority_removal_requests WHERE tenant_id=$1::uuid ORDER BY plate", tenantA.id,
      );
      assert.deepEqual(rows, [
        { plate: "BAD1A11", yard_id: null }, { plate: "BAD2A22", yard_id: null }, { plate: "BAD3A33", yard_id: null },
        { plate: "OKA1A11", yard_id: seed.active }, { plate: "OKB2B22", yard_id: null },
      ]);
    } finally {
      await role.drop();
      await cleanTenant(admin, tenantA.id);
      await cleanTenant(admin, tenantB.id);
    }
  });
}

async function count(admin: PrismaClient, tenantId: string): Promise<number> {
  const [row] = await admin.$queryRawUnsafe<Array<{ total: number }>>("SELECT count(*)::int total FROM authority_removal_requests WHERE tenant_id=$1::uuid", tenantId);
  return row.total;
}

async function cleanTenant(admin: PrismaClient, tenantId: string): Promise<void> {
  await withTenantRls(admin, tenantId, async (tx) => {
    await tx.authorityRemovalRequest.deleteMany({ where: { tenant_id: tenantId } });
    await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
    await tx.workOrderEvent.deleteMany({ where: { tenant_id: tenantId } });
    await tx.workOrder.deleteMany({ where: { tenant_id: tenantId } });
    await tx.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
    await tx.authorityCredential.deleteMany({ where: { tenant_id: tenantId } });
    await tx.authorityUnit.deleteMany({ where: { tenant_id: tenantId } });
    await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
    await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
  });
  await admin.tenant.delete({ where: { id: tenantId } });
}
