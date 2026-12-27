import assert from "node:assert/strict";
import test from "node:test";

import { toIssuerSettingDto } from "../src/modules/fiscal/fiscal.dto.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";
import {
  calculateIssCents,
  FiscalService,
  type FiscalGroupAuthorizer,
  type FiscalYardAuthorizer,
} from "../src/modules/fiscal/fiscal.service.js";
import type { FiscalActor, TenantFiscalSetting } from "../src/modules/fiscal/fiscal.types.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const TENANT_C = "66666666-6666-4666-8666-666666666666";
const TENANT_D = "77777777-7777-4777-8777-777777777777";
const USER = "33333333-3333-4333-8333-333333333333";
const GROUP = "44444444-4444-4444-8444-444444444444";
const YARD = "55555555-5555-4555-8555-555555555555";
const OTHER_YARD = "99999999-9999-4999-8999-999999999999";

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
    scopeType: "GROUP", economicGroupId: GROUP, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "12", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
  });
  assert.deepEqual(checked, [GROUP]);
  await assert.rejects(
    service.createTaxRule(actor(), {
      scopeType: "YARD", yardId: YARD, taxLevel: "FEDERAL", taxCode: "PIS", ratePercent: "1.65", regime: "1",
    }),
    (error: unknown) => hasReason(error, "state_and_federal_are_group_only"),
  );
});

test("A01: manager de Y1 com fiscal_config:manage não cria regra de Y2", async () => {
  const checked: string[] = [];
  const yardAuthorizer: FiscalYardAuthorizer = {
    async assertAccess(_actor, yardId) {
      checked.push(yardId);
      if (yardId !== YARD) throw new Error("yard_scope_forbidden");
    },
  };
  const service = new FiscalService(new InMemoryFiscalRepository(), undefined, yardAuthorizer);

  await service.createTaxRule(actor(), {
    scopeType: "YARD", yardId: YARD, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
  });
  await assert.rejects(
    service.createTaxRule(actor(), {
      scopeType: "YARD", yardId: OTHER_YARD, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
    }),
    /yard_scope_forbidden/,
  );
  assert.deepEqual(checked, [YARD, OTHER_YARD]);
  assert.equal((await service.list(actor())).taxRules.length, 1);
});

test("A02: cadastro rejeita data de calendário impossível sem persistir", async () => {
  const allowYard: FiscalYardAuthorizer = { async assertAccess() {} };
  const service = new FiscalService(new InMemoryFiscalRepository(), undefined, allowYard);

  await assert.rejects(
    service.createTaxRule(actor(), {
      scopeType: "YARD", yardId: YARD, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1",
      effectiveFrom: "2026-02-31",
    }),
    (error: unknown) => hasReason(error, "date_required"),
  );
  assert.equal((await service.list(actor())).taxRules.length, 0);
  assert.throws(
    () => calculateIssCents(10_000n, approvedRule, "2026-02-31"),
    (error: unknown) => hasReason(error, "effective_rule_required"),
  );
});

test("A03: membro herda configuração GROUP sem herdar configuração privada da origem", async () => {
  const repository = new InMemoryFiscalRepository([
    { tenantId: TENANT_A, groupId: GROUP },
    { tenantId: TENANT_B, groupId: GROUP },
  ]);
  const groupAuthorizer: FiscalGroupAuthorizer = { async assertManager() {} };
  const service = new FiscalService(repository, groupAuthorizer);

  await service.createTaxRule(actor(TENANT_A), {
    scopeType: "GROUP", economicGroupId: GROUP, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "12", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
  });
  const groupSetting = await service.createIssuerSetting(actor(TENANT_A), {
    scopeType: "GROUP", economicGroupId: GROUP, issuerDocument: "12345678000190",
    issuerMunicipalityCode: "3550308", credentialSecretRef: "secret://fiscal/group", effectiveFrom: "2026-01-01",
  });
  await service.createIssuerSetting(actor(TENANT_A), {
    scopeType: "TENANT", issuerDocument: "22345678000190", issuerMunicipalityCode: "3550308",
    credentialSecretRef: "secret://fiscal/private-a", effectiveFrom: "2026-01-01",
  });
  await service.createIssuerSetting(actor(TENANT_B), {
    scopeType: "TENANT", issuerDocument: "32345678000190", issuerMunicipalityCode: "3550308",
    credentialSecretRef: "secret://fiscal/private-b", effectiveFrom: "2026-01-01",
  });
  const tenantCSetting = await service.createIssuerSetting(actor(TENANT_C), {
    scopeType: "TENANT", issuerDocument: "42345678000190", issuerMunicipalityCode: "3550308",
    credentialSecretRef: "secret://fiscal/private-c", effectiveFrom: "2026-01-01",
  });

  const tenantB = await service.list(actor(TENANT_B));
  assert.equal(tenantB.taxRules.length, 1);
  assert.deepEqual(tenantB.issuerSettings.map((item) => item.id).sort(), [groupSetting.id, tenantB.issuerSettings.find((item) => item.tenantId === TENANT_B)!.id].sort());
  assert.equal(tenantB.issuerSettings.some((item) => item.credentialSecretRef === "secret://fiscal/private-a"), false);
  assert.equal((await service.list(actor(TENANT_D))).taxRules.length, 0);
  assert.equal((await service.resolveIssuerSetting(actor(TENANT_B))).id, groupSetting.id);
  assert.equal((await service.resolveIssuerSetting(actor(TENANT_C))).id, tenantCSetting.id);
  await assert.rejects(service.resolveIssuerSetting(actor(TENANT_D)), (error: unknown) => hasReason(error, "issuer_setting_required"));
});

test("B-LEG-M07-01: escopo de grupo falha fechado sem prova de gestor ativo", async () => {
  const service = new FiscalService(new InMemoryFiscalRepository());
  await assert.rejects(
    service.createTaxRule(actor(), {
      scopeType: "GROUP", economicGroupId: GROUP, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "12", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
    }),
    (error: unknown) => hasReason(error, "not_group_manager"),
  );
});

test("B-LEG-M07-01: versões são append-only e não cruzam organizações", async () => {
  const repository = new InMemoryFiscalRepository();
  const service = new FiscalService(repository, undefined, { async assertAccess() {} });
  const first = await service.createTaxRule(actor(), {
    scopeType: "YARD", yardId: YARD, taxLevel: "MUNICIPAL", taxCode: "ISS", ratePercent: "5", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
  });
  const second = await service.createTaxRule(actor(), {
    scopeType: "YARD", yardId: YARD, supersedesRuleId: first.id, taxLevel: "MUNICIPAL", taxCode: "ISS-NOVO", ratePercent: "4.5", regime: "1", effectiveFrom: "2026-01-01", source: "Lei",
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
