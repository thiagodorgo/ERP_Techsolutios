import assert from "node:assert/strict";
import test from "node:test";

import { toIssuerSettingDto } from "../src/modules/fiscal/fiscal.dto.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import { calculateIssCents, FiscalService, type FiscalGroupAuthorizer } from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor, TenantFiscalSetting } from "../src/modules/fiscal/fiscal.types.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const GROUP = "44444444-4444-4444-8444-444444444444";
const YARD = "55555555-5555-4555-8555-555555555555";

function actor(tenantId = TENANT_A): FiscalActor {
  return { tenantId, userId: USER, roles: ["manager"], permissions: ["fiscal_config:manage"] };
}

const approvedRule = {
  status: "ACTIVE" as const,
  approvedBy: USER,
  approvedAt: new Date("2026-12-01T12:00:00Z"),
  regime: "1",
  ratePercent: "5.000000",
  effectiveFrom: "2026-12-01",
  effectiveTo: "2027-01-01",
};

test("B-LEG-M07-01: ISS usa centavos exatos; regime 3 zera", () => {
  assert.equal(calculateIssCents(12_345n, approvedRule, "2026-12-03"), 617n);
  assert.equal(calculateIssCents(12_345n, { ...approvedRule, regime: "3" }, "2026-12-03"), 0n);
});

test("B-LEG-M07-01: cálculo recusa regra sem aprovação ou fora da vigência", () => {
  assert.throws(
    () => calculateIssCents(10_000n, { ...approvedRule, status: "DRAFT", approvedBy: undefined, approvedAt: undefined }, "2026-12-03"),
    (error: unknown) => hasReason(error, "approved_rule_required"),
  );
  assert.throws(
    () => calculateIssCents(10_000n, approvedRule, "2027-01-01"),
    (error: unknown) => hasReason(error, "effective_rule_required"),
  );
});

test("B-LEG-M07-01: imposto estadual/federal é exclusivo do grupo e exige gestor ativo", async () => {
  const checked: string[] = [];
  const authorizer: FiscalGroupAuthorizer = { async assertManager(_actor, groupId) { checked.push(groupId); } };
  const service = new FiscalService(new InMemoryFiscalRepository(), authorizer);
  await service.createTaxRule(actor(), {
    scopeType: "GROUP", economicGroupId: GROUP, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "12", regime: "1",
  });
  assert.deepEqual(checked, [GROUP]);
  await assert.rejects(
    service.createTaxRule(actor(), {
      scopeType: "YARD", yardId: YARD, taxLevel: "FEDERAL", taxCode: "PIS", ratePercent: "1.65", regime: "1",
    }),
    (error: unknown) => hasReason(error, "state_and_federal_are_group_only"),
  );
});

test("B-LEG-M07-01: escopo de grupo falha fechado sem prova de gestor ativo", async () => {
  const service = new FiscalService(new InMemoryFiscalRepository());
  await assert.rejects(
    service.createTaxRule(actor(), {
      scopeType: "GROUP", economicGroupId: GROUP, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "12", regime: "1",
    }),
    (error: unknown) => hasReason(error, "not_group_manager"),
  );
});

test("B-LEG-M07-01: versões são append-only e não cruzam organizações", async () => {
  const repository = new InMemoryFiscalRepository();
  const service = new FiscalService(repository);
  const first = await service.createTaxRule(actor(), {
    scopeType: "YARD", yardId: YARD, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1",
  });
  const second = await service.createTaxRule(actor(), {
    scopeType: "YARD", yardId: YARD, supersedesRuleId: first.id, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "4.5", regime: "1",
  });
  const tenantA = await service.list(actor());
  const tenantB = await service.list(actor(TENANT_B));
  assert.equal(tenantA.taxRules.length, 2);
  assert.equal(second.supersedesRuleId, first.id);
  assert.equal(tenantA.taxRules[0]?.ratePercent, "5");
  assert.equal(tenantB.taxRules.length, 0);
});

test("B-LEG-M07-01: DTO da identidade do emissor nunca expõe referência do cofre", () => {
  const setting: TenantFiscalSetting = {
    id: GROUP, tenantId: TENANT_A, scopeType: "TENANT", issuerDocument: "12345678000190",
    issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/test", status: "DRAFT",
    createdBy: USER, createdAt: new Date("2026-12-03T12:00:00Z"),
  };
  const dto = toIssuerSettingDto(setting);
  assert.equal(JSON.stringify(dto).includes("secret://"), false);
  assert.equal("credentialSecretRef" in dto, false);
  assert.equal(dto.credentialConfigured, true);
});

function hasReason(error: unknown, reason: string): boolean {
  return typeof error === "object" && error !== null && "reason" in error && (error as { reason?: unknown }).reason === reason;
}
