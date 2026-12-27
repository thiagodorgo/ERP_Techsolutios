import assert from "node:assert/strict";
import test from "node:test";
import { toServiceDto, toTaxRuleDto, toIssuerSettingDto } from "../src/modules/fiscal/fiscal.dto.js";

test("configuração antiga sem vigência é sinalizada sem ser rejeitada", () => {
  const common = { id: "id", tenantId: "tenant", status: "ACTIVE" as const, createdBy: "user", createdAt: new Date("2026-01-01") };
  const classification = { ...common, serviceCode: "A", description: "Servico", isWithheld: false, isCte: false };
  const rule = { ...common, scopeType: "YARD" as const, yardId: "yard", taxLevel: "MUNICIPAL" as const, taxCode: "ISS", ratePercent: "5", regime: "1" };
  const issuer = { ...common, scopeType: "TENANT" as const, issuerDocument: "12345678901234", issuerMunicipalityCode: "1234567", credentialSecretRef: "secret://fiscal" };
  assert.equal((toServiceDto(classification) as any).needsCompletion, true);
  assert.equal((toTaxRuleDto(rule) as any).needsCompletion, true);
  assert.equal((toIssuerSettingDto(issuer) as any).needsCompletion, true);
  assert.equal((toServiceDto({ ...classification, effectiveFrom: "2026-01-01" }) as any).needsCompletion, false);
  assert.equal((toTaxRuleDto({ ...rule, effectiveFrom: "2026-01-01", source: "Lei" }) as any).needsCompletion, false);
  assert.equal((toIssuerSettingDto({ ...issuer, effectiveFrom: "2026-01-01" }) as any).needsCompletion, false);
});
