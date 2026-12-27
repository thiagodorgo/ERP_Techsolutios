import assert from "node:assert/strict";
import test from "node:test";
import { toFiscalConfigurationDto } from "../src/modules/fiscal/fiscal.dto.js";

test("listagem marca configurações antigas com códigos ambíguos", () => {
  const common = { tenantId: "tenant", status: "ACTIVE" as const, createdBy: "user", createdAt: new Date("2026-01-01"), effectiveFrom: "2026-01-01" };
  const classification = { ...common, id: "a", serviceCode: "A", description: "Servico", isWithheld: false, isCte: false };
  const rule = { ...common, id: "r1", scopeType: "YARD" as const, yardId: "yard", taxLevel: "MUNICIPAL" as const, taxCode: "ISS", ratePercent: "5", regime: "1", source: "Lei" };
  const dto = toFiscalConfigurationDto({ serviceClassifications: [classification, { ...classification, id: "b" }], taxRules: [rule, { ...rule, id: "r2" }, { ...rule, id: "r3", yardId: "other" }], issuerSettings: [] });
  assert.deepEqual(dto.serviceClassifications.map((item: any) => item.ambiguous), [true, true]);
  assert.deepEqual(dto.taxRules.map((item: any) => item.ambiguous), [true, true, false]);
});
