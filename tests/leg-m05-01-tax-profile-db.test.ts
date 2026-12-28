import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const fixtureTransaction = { timeout: 30_000 };
const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, "T-11 exige DATABASE_URL do Postgres de teste.");

test("T-11 — perfil fiscal administrativo do pátio aplica precedência municipal e herança do grupo", async () => {
  const admin = createPrismaClient(databaseUrl);
  const tenantId = randomUUID();
  const sourceTenantId = randomUUID();
  const groupId = randomUUID();
  const yardId = randomUUID();
  const emptyYardId = randomUUID();
  const authorId = randomUUID();
  const now = new Date("2026-12-27T15:00:00Z");
  const createdAt = new Date("2026-12-01T15:00:00Z");
  const tenants = { in: [tenantId, sourceTenantId] };
  const local = { tenant_id: tenantId, scope_type: "YARD", yard_id: yardId, tax_level: "MUNICIPAL" };
  const inherited = { tenant_id: sourceTenantId, scope_type: "GROUP", economic_group_id: groupId };
  const draft = { status: "DRAFT", regime: "1", created_by: authorId, created_at: createdAt };

  try {
    await admin.$transaction([
      admin.tenant.createMany({
        data: [tenantId, sourceTenantId].map((id) => ({ id, name: "Organização sintética", slug: `t11-${id}` })),
      }),
      admin.yard.createMany({
        data: [yardId, emptyYardId].map((id) => ({ id, tenant_id: tenantId, name: "Pátio sintético", address: "Endereço sintético" })),
      }),
      admin.economicGroup.create({ data: { id: groupId, name: `Grupo sintético ${groupId}` } }),
      admin.economicGroupMember.createMany({
        data: [tenantId, sourceTenantId].map((id) => ({
          tenant_id: id, group_id: groupId, valid_from: new Date("2026-01-01"),
          valid_to: new Date("2027-01-01"),
        })),
      }),
      admin.economicGroupFiscalSource.create({ data: { group_id: groupId, source_tenant_id: sourceTenantId } }),
      admin.fiscalTaxRule.createMany({
        data: [
          { ...draft, ...local, tax_code: "ISS", rate_percent: "5.000001", source: "synthetic-yard" },
          { ...draft, ...inherited, tax_level: "MUNICIPAL", tax_code: "ISS", rate_percent: "2.25" },
          { ...draft, ...inherited, tax_level: "MUNICIPAL", tax_code: "MUNICIPAL_OUTRO", rate_percent: "1.2" },
          {
            ...draft, ...inherited, tax_level: "STATE", tax_code: "ICMS", rate_percent: "12.000001",
            effective_from: new Date("2027-02-01"), effective_to: new Date("2027-03-01"),
          },
          { ...draft, ...inherited, tax_level: "FEDERAL", tax_code: "COFINS", rate_percent: "3" },
        ],
      }),
    ], fixtureTransaction);
    const role = await createEphemeralRole(admin, databaseUrl);
    try {
      const repository = new RlsPrismaPayoutRepository(role.client);
      const forYard = await repository.listYardTaxProfile(tenantId, yardId, now);
      assert.ok(forYard);
      assert.deepEqual(forYard.filter((rule) => rule.taxCode === "ISS").map((rule) => ({
        rate: rule.ratePercent, scope: rule.scopeType, yard: rule.yardId, status: rule.status,
        from: rule.effectiveFrom, to: rule.effectiveTo, source: rule.source, author: rule.createdBy, createdAt: rule.createdAt,
      })), [{
        rate: "5.000001", scope: "YARD", yard: yardId, status: "DRAFT",
        from: undefined, to: undefined, source: "synthetic-yard", author: authorId, createdAt,
      }]);
      assert.deepEqual(forYard.filter((rule) => rule.scopeType === "GROUP").map((rule) => [
        rule.taxLevel, rule.taxCode, rule.ratePercent, rule.economicGroupId,
        rule.status, rule.effectiveFrom, rule.effectiveTo,
      ]).sort(), [
        ["FEDERAL", "COFINS", "3", groupId, "DRAFT", undefined, undefined],
        ["MUNICIPAL", "MUNICIPAL_OUTRO", "1.2", groupId, "DRAFT", undefined, undefined],
        ["STATE", "ICMS", "12.000001", groupId, "DRAFT", "2027-02-01", "2027-03-01"],
      ]);

      const forEmptyYard = await repository.listYardTaxProfile(tenantId, emptyYardId, now);
      assert.ok(forEmptyYard);
      assert.deepEqual(forEmptyYard.map((rule) => [rule.scopeType, rule.taxCode, rule.ratePercent]).sort(), [
        ["GROUP", "COFINS", "3"], ["GROUP", "ICMS", "12.000001"], ["GROUP", "ISS", "2.25"],
        ["GROUP", "MUNICIPAL_OUTRO", "1.2"],
      ]);
      const afterMembership = await repository.listYardTaxProfile(tenantId, yardId, new Date("2027-01-01T15:00:00Z"));
      assert.deepEqual(afterMembership?.map((rule) => [rule.scopeType, rule.taxCode]), [["YARD", "ISS"]]);
      assert.equal(await repository.listYardTaxProfile(tenantId, randomUUID(), now), undefined);
    } finally {
      await role.drop();
    }
  } finally {
    try {
      await admin.$transaction([
        admin.fiscalTaxRule.deleteMany({ where: { tenant_id: tenants } }),
        admin.economicGroupFiscalSource.deleteMany({ where: { group_id: groupId } }),
        admin.economicGroupMember.deleteMany({ where: { group_id: groupId } }),
        admin.economicGroup.deleteMany({ where: { id: groupId } }),
        admin.yard.deleteMany({ where: { tenant_id: tenantId, id: { in: [yardId, emptyYardId] } } }),
        admin.tenant.deleteMany({ where: { id: tenants } }),
      ], fixtureTransaction);
    } finally {
      await admin.$disconnect();
    }
  }
});
