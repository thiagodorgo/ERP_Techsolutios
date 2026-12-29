// B-LEG-IMPRESSOS-F2d (P-F2-1 = A) — regra pura: quem recebe o modelo da PRF na carga do legado.
import assert from "node:assert/strict";
import test from "node:test";

import { planLegacyTermTemplates } from "../src/modules/legacy-import/importers/term-template.js";

const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";

test("T-F2d-06: só a filial da empresa antiga 2 recebe o modelo da PRF; o código é texto aparado", () => {
  assert.deepEqual(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "2": F2 }, patioRows: [] }), {
    prfBranchId: F2, prfYardSourceKeys: [], held: [],
  });
  assert.equal(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, " 2 ": F2 }, patioRows: [] }).prfBranchId, F2);
  assert.equal(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "02": F2 }, patioRows: [] }).prfBranchId, null);
  const { prfYardSourceKeys } = planLegacyTermTemplates({
    sourceOrganizationMap: { "1": F1, "2": F2 },
    patioRows: [{ pa_id: 10, pa_empresa: 2 }, { pa_id: "11", pa_empresa: " 2 " }, { pa_id: 12, pa_empresa: "02" }],
  });
  assert.deepEqual(prfYardSourceKeys, ["10", "11"]);
});

test("T-F2d-07: filial que recebe duas empresas antigas não é marcada e vai para a espera", () => {
  for (const shared of [F1, F1.toUpperCase()]) {
    const plan = planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "2": shared }, patioRows: [] });
    assert.equal(plan.prfBranchId, null);
    assert.deepEqual(plan.held, [{ sourceTable: "empresas", sourceKey: "2", reason: "term_template_branch_shared" }]);
  }
});

test("T-F2d-08: sem o código 2 no de-para nada é marcado; pátio só é candidato pela empresa 2", () => {
  const patioRows = [{ pa_id: 10, pa_empresa: 2 }, { pa_id: 11, pa_empresa: 1 }, { pa_id: null, pa_empresa: 2 }, { pa_id: 10, pa_empresa: 2 }];
  assert.deepEqual(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1 }, patioRows }), {
    prfBranchId: null, prfYardSourceKeys: [],
    held: [{ sourceTable: "empresas", sourceKey: "2", reason: "term_template_company_unmapped" }],
  });
  assert.deepEqual(planLegacyTermTemplates({ sourceOrganizationMap: { "1": F1, "2": F2 }, patioRows }).prfYardSourceKeys, ["10"]);
});
