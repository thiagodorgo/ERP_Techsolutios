import assert from "node:assert/strict";
import test from "node:test";
import { FiscalService } from "../src/modules/fiscal/fiscal.service.js";
import { InMemoryFiscalRepository } from "../src/modules/fiscal/fiscal.repository.js";

test("gestor com alcance organizacional lista a configuração que pode manter", async () => {
  const scope = { async assertAccess() {}, async resolveAccessScope() { return { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() }; }, async accessibleYardIds(_actor: unknown, yards: readonly string[]) { return new Set(yards); } };
  const service = new FiscalService(new InMemoryFiscalRepository(), undefined, scope);
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: ["fiscal_config:manage"] };
  await service.createServiceClassification(actor, { serviceCode: "A", description: "Servico", allBranches: true, effectiveFrom: "2026-01-01" });
  await service.createIssuerSetting(actor, { scopeType: "TENANT", issuerDocument: "12345678901234", issuerMunicipalityCode: "1234567", credentialSecretRef: "secret://fiscal", effectiveFrom: "2026-01-01" });
  const listed = await service.listConfigurationForActor(actor);
  assert.equal(listed.serviceClassifications.length, 1);
  assert.equal(listed.issuerSettings.length, 1);
});

test("gestor do grupo lista a regra de grupo que pode manter", async () => {
  const group = "00000000-0000-4000-8000-000000000001";
  const scope = { async assertAccess() {}, async resolveAccessScope() { return { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() }; }, async accessibleYardIds() { return new Set<string>(); } };
  const groupManager = { async assertManager() {} };
  const service = new FiscalService(new InMemoryFiscalRepository([{ tenantId: "tenant", groupId: group }]), groupManager, scope);
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: ["fiscal_config:manage"] };
  await service.createTaxRule(actor, { scopeType: "GROUP", economicGroupId: group, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "5", regime: "1", source: "Lei", effectiveFrom: "2026-01-01" });
  assert.equal((await service.listConfigurationForActor(actor)).taxRules.length, 1);
});

test("sem gestão do grupo sua regra não aparece", async () => {
  const group = "00000000-0000-4000-8000-000000000001";
  const repository = new InMemoryFiscalRepository([{ tenantId: "tenant", groupId: group }]);
  await repository.createTaxRule({ tenantId: "tenant", createdBy: "user", scopeType: "GROUP", economicGroupId: group, taxLevel: "STATE", taxCode: "ICMS", ratePercent: "5", regime: "1", source: "Lei", effectiveFrom: "2026-01-01" });
  const scope = { async assertAccess() {}, async resolveAccessScope() { return { organizationWide: false, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() }; }, async accessibleYardIds() { return new Set<string>(); } };
  const service = new FiscalService(repository, undefined, scope);
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: ["fiscal_config:manage"] };
  assert.deepEqual((await service.listConfigurationForActor(actor)).taxRules, []);
});
