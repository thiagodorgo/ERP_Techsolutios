// B-FIX-713PC · T-04/T-05 (Postgres 16 real) — alçada do emissor TENANT via fiação de produção
// (createDefaultFiscalService): gestor restrito a pátio (grant YARD) ⇒ 403 org_scope_forbidden sem
// gravar nada; gestor com grant ORGANIZATION ⇒ cadastra a versão DRAFT. O produto real é exercitado:
// serviço default + repositório RLS + autorizador de organização; seed por SQL na técnica do teste
// mergeado tests/b-leg-m07-01-fiscal-inheritance-db.test.ts. Roda no job backend-postgres.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-FIX-713PC T-04/T-05: integração exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL ??= "silent";

  const { prisma } = await import("../src/database/prisma.js");
  const { createDefaultFiscalService, resetFiscalRuntimeForTests } = await import("../src/modules/fiscal/fiscal.service.js");

  type Fixture = {
    tenantId: string;
    yardManager: FiscalActor;
    orgManager: FiscalActor;
  };

  async function seedFixture(): Promise<Fixture> {
    const tenantId = randomUUID();
    const yardManagerId = randomUUID();
    const orgManagerId = randomUUID();
    const yardId = randomUUID();
    const suffix = randomUUID().slice(0, 8);
    const yardEmail = `gestor-patio-713pc-${suffix}@example.test`;
    const orgEmail = `gestor-org-713pc-${suffix}@example.test`;
    await prisma.$executeRawUnsafe(
      "INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3)",
      tenantId, "Organização sintética de alçada 713PC", `alcada-713pc-${suffix}`,
    );
    await prisma.$executeRawUnsafe(
      "INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4),($5::uuid,$2::uuid,$6,$7)",
      yardManagerId, tenantId, "Gestor de pátio sintético", yardEmail,
      orgManagerId, "Gestor de organização sintético", orgEmail,
    );
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(prisma, tenantId);
    await prisma.$executeRawUnsafe(
      "INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5)",
      yardId, tenantId, branchId, "Pátio sintético 713PC", "Endereço sintético",
    );
    await prisma.$executeRawUnsafe(
      "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)",
      tenantId, yardManagerId, yardId,
    );
    await prisma.$executeRawUnsafe(
      "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'ORGANIZATION',$2::uuid,$2::uuid)",
      tenantId, orgManagerId,
    );
    return {
      tenantId,
      yardManager: managerActor(tenantId, yardManagerId, yardEmail),
      orgManager: managerActor(tenantId, orgManagerId, orgEmail),
    };
  }

  function managerActor(tenantId: string, userId: string, email: string): FiscalActor {
    return { tenantId, userId, email, authType: "jwt", roles: ["manager"], permissions: ["fiscal_config:manage"] };
  }

  function tenantIssuerBody() {
    return {
      scopeType: "TENANT",
      issuerDocument: "12345678000190",
      issuerMunicipalityCode: "3550308",
      credentialSecretRef: `secret://fiscal/${randomUUID()}`,
      effectiveFrom: "2026-01-01",
    };
  }

  test("B-FIX-713PC T-04: gestor restrito a pátio não cadastra emissor TENANT", async () => {
    const fixture = await seedFixture();
    resetFiscalRuntimeForTests();
    const service = await createDefaultFiscalService();

    const outcome = await service.createIssuerSetting(fixture.yardManager, tenantIssuerBody()).then(
      (created) => ({ rejected: false as const, created }),
      (thrown: unknown) => ({ rejected: true as const, error: thrown as { statusCode?: number; code?: string; reason?: string } }),
    );
    if (!outcome.rejected) {
      assert.fail(`esperado 403 org_scope_forbidden; criação TENANT sucedeu (id=${outcome.created.id}, status=${outcome.created.status})`);
    }
    assert.equal(outcome.error.reason, "org_scope_forbidden");
    assert.equal(outcome.error.statusCode, 403);
    assert.equal(outcome.error.code, "FORBIDDEN");

    // Nada foi gravado: a organização não ganha emissor vindo de gestor restrito a pátio.
    const configuration = await service.list(fixture.yardManager);
    assert.equal(configuration.issuerSettings.length, 0);
  });

  test("B-FIX-713PC T-05: gestor com escopo ORGANIZATION cadastra emissor TENANT (controle)", async () => {
    const fixture = await seedFixture();
    resetFiscalRuntimeForTests();
    const service = await createDefaultFiscalService();

    const created = await service.createIssuerSetting(fixture.orgManager, tenantIssuerBody());
    assert.equal(created.status, "DRAFT");
    assert.equal(created.scopeType, "TENANT");
    assert.equal(created.tenantId, fixture.tenantId);

    const configuration = await service.list(fixture.orgManager);
    assert.equal(configuration.issuerSettings.some((setting) => setting.id === created.id), true);
  });

  after(async () => {
    await prisma.$disconnect();
  });
}
