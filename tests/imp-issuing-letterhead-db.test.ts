import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaBranchRepository } from "../src/modules/branches/branch-prisma.repository.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-09: sob Postgres e RLS o timbre exige DATABASE_URL e banco migrado", {
    skip: "Executado localmente com Postgres próprio e no backend-postgres do CI.",
  });
} else {
  const admin = createPrismaClient(connectionString);
  const tenantIds: string[] = [];
  let role: EphemeralRole | undefined;

  after(async () => {
    try {
      if (role) await role.drop();
      for (const tenantId of tenantIds) await teardown(admin, tenantId);
    } finally {
      await admin.$disconnect();
    }
  });

  test("T-09: sob Postgres e RLS o timbre vem da filial do pátio do processo da organização do ator; a organização vizinha recebe 404 idêntico", async () => {
    const a = await seedTenant(admin, "A");
    const b = await seedTenant(admin, "B");
    tenantIds.push(a.tenantId, b.tenantId);
    role = await createEphemeralRole(admin, connectionString);
    const posture = await admin.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}
    `;
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const service = new ImpoundService(
      new RlsPrismaImpoundRepository(role.client),
      undefined,
      undefined,
      undefined,
      undefined,
      new RlsPrismaBranchRepository(role.client),
    );
    const actor = { tenantId: a.tenantId, userId: randomUUID(), roles: ["legacy_yard_operator"], permissions: ["impound:read"] } as never;
    const own = await service.getIssuingLetterhead(actor, a.processId);
    assert.equal(own.displayName, "Depósito DB A");
    assert.equal(own.address.city, "Cidade A");

    const capture = async (id: string) => service.getIssuingLetterhead(actor, id).then(() => null, (error: any) => ({ status: error.statusCode, code: error.code, reason: error.reason, message: error.message }));
    assert.deepEqual(await capture(b.processId), await capture(randomUUID()));
  });
}

async function seedTenant(client: PrismaClient, suffix: string): Promise<{ tenantId: string; processId: string }> {
  const token = `${Date.now()}-${suffix}-${Math.random().toString(16).slice(2)}`;
  const tenant = await client.tenant.create({ data: { name: `Letterhead DB ${suffix}`, slug: `letterhead-db-${token}` } });
  return withTenantRls(client, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const [branch] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches
        (tenant_id, name, trade_name, code, kind, status, cnpj, phone, company_email,
         postal_code, street, number, district, city, state)
      VALUES
        (${tenant.id}::uuid, ${`Filial ${suffix}`}, ${`Depósito DB ${suffix}`}, ${`DB-${suffix}-${randomUUID().slice(0, 6)}`},
         'FILIAL', 'active', '00000000000191', '1133334444', 'db@example.test',
         '01001000', 'Rua DB', '100', 'Centro', ${`Cidade ${suffix}`}, 'SP') RETURNING id
    `;
    const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address)
      VALUES (${tenant.id}::uuid, ${branch.id}::uuid, ${`Pátio ${suffix}`}, 'Rua DB, 100') RETURNING id
    `;
    const [process] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, vehicle_unidentified,
         status, entered_at, custody_seq_head)
      VALUES
        (${tenant.id}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Autoridade DB', ${`DB${suffix}1A23`}, false,
         'ACTIVE_CUSTODY', now(), 0) RETURNING id
    `;
    return { tenantId: tenant.id, processId: process.id };
  });
}

async function teardown(client: PrismaClient, tenantId: string): Promise<void> {
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM yards WHERE tenant_id = ${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM branches WHERE tenant_id = ${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM tenants WHERE id = ${tenantId}::uuid`;
  });
}
