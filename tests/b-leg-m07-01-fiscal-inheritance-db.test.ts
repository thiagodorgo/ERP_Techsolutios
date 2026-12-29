import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { toFiscalConfigurationDto } from "../src/modules/fiscal/fiscal.dto.js";
import { RlsPrismaFiscalRepository } from "../src/modules/fiscal/fiscal-prisma.repository.js";
import {
  FiscalService,
  PrismaFiscalYardAuthorizer,
  type FiscalGroupAuthorizer,
} from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor } from "../src/modules/fiscal/fiscal.types.js";
import { PrismaGroupManagerMarksReader } from "../src/modules/group-panel/group-panel.prisma.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;
function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(({ prisma }) => prisma as PrismaClient));
}

if (!connectionString) {
  test("B-LEG-M07-01/A01+A03: integração exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("A01: alcance persistido YARD recusa outro pátio sob role sem BYPASSRLS", async () => {
    const admin = await getPrisma();
    const fixture = await seedFiscalFixture(admin);
    const role = await createEphemeralRole(admin, connectionString);
    try {
      const scopes = new RlsUserAccessScopeRepository(role.client);
      const authorizer = new PrismaFiscalYardAuthorizer(role.client, scopes, new PrismaGroupManagerMarksReader(role.client));
      const service = new FiscalService(new RlsPrismaFiscalRepository(role.client), undefined, authorizer);

      await service.createTaxRule(fixture.actorA, yardRule(fixture.yardA));
      await assert.rejects(
        service.createTaxRule(fixture.actorA, yardRule(fixture.yardB)),
        (error: unknown) => hasReason(error, "yard_scope_forbidden"),
      );
      const listed = await service.list(fixture.actorA);
      assert.deepEqual(listed.taxRules.map((rule) => rule.yardId), [fixture.yardA]);
    } finally {
      await role.drop();
    }
  });

  test("A03: grupo usa fonte canônica e herda sem abrir dados privados sob role sem BYPASSRLS", async () => {
    const admin = await getPrisma();
    const fixture = await seedFiscalFixture(admin);
    const role = await createEphemeralRole(admin, connectionString);
    const allowGroup: FiscalGroupAuthorizer = { async assertManager() {} };
    try {
      const service = new FiscalService(new RlsPrismaFiscalRepository(role.client), allowGroup);
      await service.createTaxRule(fixture.actorA, {
        scopeType: "GROUP", economicGroupId: fixture.group, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "12", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
      });
      const groupSetting = await service.createIssuerSetting(fixture.actorA, {
        scopeType: "GROUP", economicGroupId: fixture.group, issuerDocument: "12345678000190",
        issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/group-db", effectiveFrom: "2026-01-01",
      });
      await service.createIssuerSetting(fixture.actorA, {
        scopeType: "TENANT", issuerDocument: "22345678000190", issuerMunicipalityCode: "3550308",
        credentialSecretRef: "secret://fiscal/private-a-db", effectiveFrom: "2026-01-01",
      });
      await service.createIssuerSetting(fixture.actorB, {
        scopeType: "TENANT", issuerDocument: "32345678000190", issuerMunicipalityCode: "3550308",
        credentialSecretRef: "secret://fiscal/private-b-db", effectiveFrom: "2026-01-01",
      });

      const tenantB = await service.list(fixture.actorB);
      assert.equal(tenantB.taxRules.length, 1);
      assert.equal(tenantB.issuerSettings.filter((setting) => setting.scopeType === "GROUP").length, 1);
      assert.equal(tenantB.issuerSettings.some((setting) => setting.credentialSecretRef === "secret://fiscal/private-a-db"), false);
      assert.equal((await service.resolveIssuerSetting(fixture.actorB)).id, groupSetting.id);
      const dtoText = JSON.stringify(toFiscalConfigurationDto(tenantB));
      assert.equal(dtoText.includes("secret://"), false);
      assert.equal(dtoText.includes(fixture.tenantA), false);

      const tenantC = await service.list(fixture.actorC);
      assert.equal(tenantC.taxRules.length, 0);
      assert.equal(tenantC.issuerSettings.length, 0);
    } finally {
      await role.drop();
    }
  });
}

async function seedFiscalFixture(db: PrismaClient) {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantC = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const userC = randomUUID();
  const yardA = randomUUID();
  const yardB = randomUUID();
  const group = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await db.$executeRawUnsafe(
    "INSERT INTO tenants (id,name,slug) VALUES ($1::uuid,$2,$3),($4::uuid,$5,$6),($7::uuid,$8,$9)",
    tenantA, "Organização fiscal sintética A", `fiscal-a-${suffix}`,
    tenantB, "Organização fiscal sintética B", `fiscal-b-${suffix}`,
    tenantC, "Organização fiscal sintética C", `fiscal-c-${suffix}`,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,$3,$4),($5::uuid,$6::uuid,$7,$8),($9::uuid,$10::uuid,$11,$12)",
    userA, tenantA, "Gestor fiscal sintético A", `fiscal-a-${suffix}@example.test`,
    userB, tenantB, "Gestor fiscal sintético B", `fiscal-b-${suffix}@example.test`,
    userC, tenantC, "Gestor fiscal sintético C", `fiscal-c-${suffix}@example.test`,
  );
  const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(db, tenantA);
  await db.$executeRawUnsafe(
    "INSERT INTO yards (id,tenant_id,branch_id,name,address) VALUES ($1::uuid,$2::uuid,$8::uuid,$3,$4),($5::uuid,$2::uuid,$8::uuid,$6,$7)",
    yardA, tenantA, "Pátio sintético A", "Endereço sintético A", yardB, "Pátio sintético B", "Endereço sintético B", branchId,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO user_access_scopes (tenant_id,user_id,scope_type,yard_id,created_by,updated_by) VALUES ($1::uuid,$2::uuid,'YARD',$3::uuid,$2::uuid,$2::uuid)",
    tenantA, userA, yardA,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO economic_groups (id,name) VALUES ($1::uuid,$2)", group, `Grupo fiscal sintético ${suffix}`,
  );
  await db.$executeRawUnsafe(
    "INSERT INTO economic_group_members (tenant_id,group_id,valid_from,created_by) VALUES ($1::uuid,$3::uuid,'2026-01-01',$4::uuid),($2::uuid,$3::uuid,'2026-01-01',$5::uuid)",
    tenantA, tenantB, group, userA, userB,
  );
  return {
    tenantA, tenantB, tenantC, yardA, yardB, group,
    actorA: actor(tenantA, userA, `fiscal-a-${suffix}@example.test`),
    actorB: actor(tenantB, userB, `fiscal-b-${suffix}@example.test`),
    actorC: actor(tenantC, userC, `fiscal-c-${suffix}@example.test`),
  };
}

function actor(tenantId: string, userId: string, email: string): FiscalActor {
  return { tenantId, userId, email, authType: "jwt", roles: ["manager"], permissions: ["fiscal_config:manage"] };
}

function yardRule(yardId: string) {
  return { scopeType: "YARD", yardId, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1", effectiveFrom: "2026-01-01", source: "Lei" };
}

function hasReason(error: unknown, reason: string): boolean {
  return typeof error === "object" && error !== null && "reason" in error && (error as { reason?: unknown }).reason === reason;
}
