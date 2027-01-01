import assert from "node:assert/strict";
import test from "node:test";

import { uopFilterOptions } from "../src/modules/patios/processes/pages/ProcessosPage";
import { adaptBranchOptionsResponse } from "../src/modules/patios/processes/processes.adapter";
import { adaptReportScopes } from "../src/modules/process-reports/process-reports.adapter";

test("a abertura recebe as unidades do pátio e o filtro da lista ainda acha a UOP dos processos antigos", () => {
  const options = adaptBranchOptionsResponse({ data: { sectors: [], uops: [{ id: "u1", name: "UOP Norte" }], formerUops: [{ id: "b1", name: "UOP Norte" }], defaultUopId: "u1" } });
  assert.deepEqual([options.uops, options.defaultUopId], [[{ id: "u1", name: "UOP Norte" }], "u1"]);
  assert.deepEqual(uopFilterOptions(options), [{ id: "u1", name: "UOP Norte" }, { id: "b1", name: "UOP Norte (processos antigos)" }]);
});

test("Entradas e saídas lista as UOPs de filial e as unidades dos processos, sem repetir", () => {
  const scopes = adaptReportScopes({ data: {
    branches: [{ id: "s1", label: "Setor", kind: "SETOR" }, { id: "b1", label: "UOP Norte", kind: "UOP" }], yards: [],
    uops: [{ id: "b1", label: "UOP Norte", kind: "UOP" }, { id: "u1", label: "UOP Norte", kind: "UOP" }],
  } });
  assert.deepEqual([scopes.sectors.map((item) => item.id), scopes.uops], [["s1"], [{ id: "b1", name: "UOP Norte (processos antigos)" }, { id: "u1", name: "UOP Norte" }]]);
});
