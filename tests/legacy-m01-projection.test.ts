import assert from "node:assert/strict";
import test from "node:test";

import { planM01Projection } from "../src/modules/legacy-import/importers/m01-projection.js";
import type { M01StatusEntry } from "../src/modules/legacy-import/contracts/m01-load-contract.js";

const status = (entry: Partial<M01StatusEntry> & Pick<M01StatusEntry, "code" | "modeA">): M01StatusEntry => ({
  label: entry.code,
  classWithExit: entry.modeA ? "trabalho" : "historico",
  classWithoutExit: entry.modeA ? "trabalho" : "espera",
  holdReason: entry.modeA ? null : "sem_data_saida_fisica",
  physicalPresence: entry.modeA ? "presente" : "encerrado",
  impoundStatus: entry.modeA ? "ACTIVE_CUSTODY" : null,
  dependency: null,
  ...entry,
});

const context = {
  actorTenantId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  statusMap: new Map([
    ["1", status({ code: "1", modeA: true })],
    ["2", status({ code: "2", modeA: false })],
  ]),
  yardMap: new Map([["P1", "11111111-1111-1111-1111-111111111111"]]),
  testYardKeys: new Set<string>(),
  branchMap: new Map([["E1", "22222222-2222-2222-2222-222222222222"]]),
  profileByYardMap: new Map([
    ["P1", "33333333-3333-3333-3333-333333333333"],
    ["P2", "44444444-4444-4444-4444-444444444444"],
  ]),
  originAuthorityMap: new Map([["O1", "Órgão de origem"], ["O2", "Outro órgão"]]),
  cutoverDate: "2026-11-18",
};

test("M14-PROJ-M01 T-02/T-03: trabalho, histórico e de-paras produzem passos fechados", () => {
  const steps = planM01Projection([
    { sourceKey: "W1", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2019-06-10", ve_hora_entrada: "14:30", ve_data_saida: null },
    { sourceKey: "H1", ve_apagado: "N", ve_status: "2", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2018-05-01", ve_data_saida: "2019-01-01" },
    { sourceKey: "NO-AUTH", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "OUTRA", ve_data_entrada: "2019-06-10" },
  ], context);
  assert.deepEqual(steps.map((step) => step.kind), ["process", "process", "hold"]);
  assert.equal(steps[0]!.kind === "process" && steps[0]!.declaredEnteredAt, "2019-06-10T17:30:00.000Z");
  assert.equal(steps[0]!.kind === "process" && steps[0]!.enteredAt, "2019-06-10T17:30:00.000Z");
  assert.equal(steps[0]!.kind === "process" && steps[0]!.profileId, "33333333-3333-3333-3333-333333333333");
  assert.equal(steps[0]!.kind === "process" && steps[0]!.originAuthority, "Órgão de origem");
  assert.equal(steps[1]!.kind === "process" && steps[1]!.status, "CLOSED");
  assert.equal(steps[1]!.kind === "process" && steps[1]!.enteredAt, null);
  assert.equal(steps[2]!.kind === "hold" && steps[2]!.reason, "origem_nao_mapeada");
});

test("M14-PROJ-M01 T-04a/b: corte oficial é determinístico e linha posterior vira hold", () => {
  const records = [
    { sourceKey: "AT", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2026-11-18" },
    { sourceKey: "AFTER", ve_apagado: "N", ve_status: "1", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1", ve_data_entrada: "2026-11-19" },
  ];
  const first = planM01Projection(records, context);
  const second = planM01Projection(records, context);
  assert.equal(first[0]!.kind, "process");
  assert.equal(first[1]!.kind, "hold");
  assert.deepEqual(first, second);
});
