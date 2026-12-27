import test from "node:test";
import assert from "node:assert/strict";
import { parseServiceClassification, parseTaxRule, parseIssuerSetting } from "../src/modules/fiscal/fiscal.validators.js";

const classification = { service_code: "A", description: "Servico", all_branches: true, effective_from: "2026-01-01" };
const rule = { scope_type: "YARD", yard_id: "00000000-0000-4000-8000-000000000001", tax_level: "MUNICIPAL", tax_code: "ISS", rate_percent: "2", regime: "1", source: "lei", effective_from: "2026-01-01" };
const issuer = { scope_type: "TENANT", issuer_document: "12345678901234", issuer_municipality_code: "1234567", credential_secret_ref: "secret://fiscal", effective_from: "2026-01-01" };
const reason = (expected: string) => (error: any) => error.statusCode === 422 && error.reason === expected;

test("classificação exige vigência", () => {
  assert.throws(() => parseServiceClassification({ ...classification, effective_from: undefined }), reason("fiscal_vigency_required"));
});
test("classificação exige alcance explícito", () => {
  assert.throws(() => parseServiceClassification({ ...classification, all_branches: undefined }), reason("fiscal_scope_required"));
});
test("regra exige vigência e fonte", () => {
  assert.throws(() => parseTaxRule({ ...rule, effective_from: undefined }), reason("fiscal_vigency_required"));
  assert.throws(() => parseTaxRule({ ...rule, source: undefined }), reason("fiscal_source_required"));
});
test("emissor exige vigência", () => {
  assert.throws(() => parseIssuerSetting({ ...issuer, effective_from: undefined }), reason("fiscal_vigency_required"));
});
test("configuração completa é aceita", () => {
  assert.doesNotThrow(() => parseServiceClassification(classification));
  assert.doesNotThrow(() => parseTaxRule(rule));
  assert.doesNotThrow(() => parseIssuerSetting(issuer));
});

test("classificação duplicada é recusada por organização", async () => {
  const { FiscalService } = await import("../src/modules/fiscal/fiscal.service.js");
  const { InMemoryFiscalRepository } = await import("../src/modules/fiscal/fiscal.repository.js");
  const service = new FiscalService(new InMemoryFiscalRepository());
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
  await service.createServiceClassification(actor, classification);
  await assert.rejects(service.createServiceClassification(actor, classification), (error: any) => error.statusCode === 409 && error.reason === "fiscal_service_code_exists");
  assert.equal((await service.list(actor)).serviceClassifications.length, 1);
});

test("regra duplicada no mesmo escopo é recusada", async () => {
  const { FiscalService } = await import("../src/modules/fiscal/fiscal.service.js");
  const { InMemoryFiscalRepository } = await import("../src/modules/fiscal/fiscal.repository.js");
  const yardAuthorizer = { async assertAccess() {}, async resolveAccessScope() { return { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() }; } };
  const service = new FiscalService(new InMemoryFiscalRepository(), undefined, yardAuthorizer);
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
  await service.createTaxRule(actor, rule);
  await assert.rejects(service.createTaxRule(actor, rule), (error: any) => error.statusCode === 409 && error.reason === "fiscal_tax_rule_ambiguous");
  assert.equal((await service.list(actor)).taxRules.length, 1);
});

test("classificação de filial fora do alcance recebe a recusa uniforme da F03", async () => {
  const { FiscalService } = await import("../src/modules/fiscal/fiscal.service.js");
  const { InMemoryFiscalRepository } = await import("../src/modules/fiscal/fiscal.repository.js");
  const reader = { async listByUserForTenant() { return []; } };
  const yards = { async listYardBranches() { return []; } };
  const service = new FiscalService(new InMemoryFiscalRepository(), undefined, undefined, undefined, reader, yards);
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
  await assert.rejects(
    service.createServiceClassification(actor, { ...classification, all_branches: false, branch_id: "00000000-0000-4000-8000-000000000001" }),
    { statusCode: 403, reason: "branch_scope_forbidden" },
  );
  assert.equal((await service.list(actor)).serviceClassifications.length, 0);
});

test("resposta informa quando classificação alcança todas as filiais", async () => {
  const { toServiceDto } = await import("../src/modules/fiscal/fiscal.dto.js");
  const { FiscalService } = await import("../src/modules/fiscal/fiscal.service.js");
  const { InMemoryFiscalRepository } = await import("../src/modules/fiscal/fiscal.repository.js");
  const service = new FiscalService(new InMemoryFiscalRepository());
  const actor = { tenantId: "tenant", userId: "user", roles: [], permissions: [] };
  assert.equal((toServiceDto(await service.createServiceClassification(actor, classification)) as any).allBranches, true);
});
