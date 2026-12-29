import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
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
  const branchId = randomUUID();
  const yardId = randomUUID();
  const emptyYardId = randomUUID();
  const authorId = randomUUID();
  const editorId = randomUUID();
  const users = [authorId, editorId];
  const now = new Date("2026-12-27T15:00:00Z");
  const createdAt = new Date("2026-12-01T15:00:00Z");
  const tenants = { in: [tenantId, sourceTenantId] };
  const inherited = { tenant_id: sourceTenantId, scope_type: "GROUP", economic_group_id: groupId };
  const draft = { status: "DRAFT", regime: "1", created_by: authorId, created_at: createdAt };

  try {
    await admin.$transaction([
      admin.tenant.createMany({
        data: [tenantId, sourceTenantId].map((id) => ({ id, name: "Organização sintética", slug: `t11-${id}` })),
      }),
      admin.branch.create({ data: { id: branchId, tenant_id: tenantId, name: "Filial fiscal", code: "FISCAL", kind: "FILIAL" } }),
      admin.yard.createMany({
        data: [yardId, emptyYardId].map((id) => ({ id, tenant_id: tenantId, branch_id: branchId, name: "Pátio sintético", address: "Endereço sintético" })),
      }),
      admin.user.createMany({
        data: users.map((id) => ({ id, tenant_id: tenantId, name: "Autor sintético", email: `${id}@example.test` })),
      }),
      admin.userAccessScope.createMany({
        data: users.map((id) => ({
          tenant_id: tenantId, user_id: id, scope_type: "YARD", yard_id: yardId, created_by: id, updated_by: id,
        })),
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
      const scopes = new RlsUserAccessScopeRepository(role.client);
      const service = new PayoutService(repository, () => createdAt, scopes);
      const author = { tenantId, userId: authorId, roles: ["finance"], permissions: ["payouts:manage_rules"] };
      const input = {
        scopeType: "YARD", yardId, taxLevel: "MUNICIPAL", taxCode: "ISS", regime: "1",
        ratePercent: "5.000001", source: "synthetic-yard",
      } as const;
      const untrusted = {
        ...input, createdBy: editorId, tenantId: sourceTenantId, status: "ACTIVE", effectiveFrom: "2026-12-01",
      };
      const first = await service.createTaxProfileDraft(author, untrusted);
      const stored = await admin.fiscalTaxRule.findFirstOrThrow({ where: { tenant_id: tenantId, id: first.id } });
      assert.equal(stored.rate_percent.toString(), "5.000001");
      assert.equal(stored.status, "DRAFT");
      assert.equal(stored.effective_from, null);
      assert.equal(stored.effective_to, null);
      assert.equal(stored.approved_by, null);
      assert.equal(stored.approved_at, null);
      assert.equal(stored.created_by, authorId);
      assert.deepEqual(stored.created_at, createdAt);
      assert.equal(stored.yard_id, yardId);
      assert.equal(stored.economic_group_id, null);
      assert.equal(stored.supersedes_rule_id, null);
      await assert.rejects(service.createTaxProfileDraft(author, { ...input, yardId: emptyYardId }), { statusCode: 404 });
      await assert.rejects(service.createTaxProfileDraft(author, input), { reason: "fiscal_tax_rule_ambiguous" });
      await assert.rejects(service.createTaxProfileDraft({
        ...author, roles: ["tenant_admin"], permissions: ["payouts:manage_rules", "fiscal_config:manage"],
        authType: "jwt", email: `${authorId}@example.test`,
      }, {
        scopeType: "GROUP", economicGroupId: groupId, taxLevel: "STATE", taxCode: "IPVA",
        regime: "1", ratePercent: "1.5", source: "synthetic-group",
      }), { reason: "not_group_manager" });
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

      const editor = { ...author, userId: editorId };
      const revision = { ...input, ratePercent: "5.25", supersedesRuleId: first.id };
      const updated = new PayoutService(repository, () => now, scopes);
      await assert.rejects(updated.createTaxProfileDraft(editor, { ...revision, taxCode: "OUTRO" }), {
        reason: "tax_profile_version_conflict",
      });
      const second = await updated.createTaxProfileDraft(editor, revision);
      assert.notEqual(second.id, first.id);
      await assert.rejects(updated.createTaxProfileDraft(editor, revision), { reason: "tax_profile_version_conflict" });
      const history = await admin.fiscalTaxRule.findMany({
        where: { tenant_id: tenantId, yard_id: yardId, tax_code: "ISS" }, orderBy: { created_at: "asc" },
      });
      assert.deepEqual(history.map((row) => ({
        id: row.id, status: row.status, rate: row.rate_percent.toString(), author: row.created_by,
        at: row.created_at, previous: row.supersedes_rule_id, from: row.effective_from,
      })), [
        { id: first.id, status: "RETIRED", rate: "5.000001", author: authorId, at: createdAt, previous: null, from: null },
        { id: second.id, status: "DRAFT", rate: "5.25", author: editorId, at: now, previous: first.id, from: null },
      ]);
      assert.equal(history[0].approved_by, editorId);
      assert.deepEqual(history[0].approved_at, now);
      assert.equal(history[1].approved_by, null);
      assert.equal(history[1].approved_at, null);
      const latest = await repository.listYardTaxProfile(tenantId, yardId, now);
      assert.deepEqual(latest?.filter((rule) => rule.taxCode === "ISS"), [second]);
      const inheritedAgain = await repository.listYardTaxProfile(tenantId, emptyYardId, now);
      assert.deepEqual(inheritedAgain, forEmptyYard);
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
        admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId, user_id: { in: users } } }),
        admin.user.deleteMany({ where: { tenant_id: tenantId, id: { in: users } } }),
        admin.yard.deleteMany({ where: { tenant_id: tenantId, id: { in: [yardId, emptyYardId] } } }),
        admin.branch.deleteMany({ where: { id: branchId, tenant_id: tenantId } }),
      admin.tenant.deleteMany({ where: { id: tenants } }),
      ], fixtureTransaction);
    } finally {
      await admin.$disconnect();
    }
  }
});
