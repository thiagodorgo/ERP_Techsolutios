import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileM01StatusMap, decideM01VehicleRow, M01_STATUS_CSV_HEADER, parseM01Delimited } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { planM01Projection } from "../src/modules/legacy-import/importers/m01-projection.js";

const statusMap = compileM01StatusMap(parseM01Delimited(readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER));
const context = {
  actorTenantId: "tenant-a",
  statusMap,
  yardMap: new Map([["P1", "yard-a"]]),
  testYardKeys: new Set<string>(),
  branchMap: new Map([["E1", "branch-a"]]),
  profileByYardMap: new Map([["P1", "profile-a"]]),
  originAuthorityMap: new Map([["O1", "Autoridade fictícia"]]),
  ceiling: "2026-11-18",
  cutoverDate: "2026-11-18",
};

test("M01-12b: situação 8 permanece bloqueada pela dependência M06", () => {
  const decision = decideM01VehicleRow({ sourceKey: "8", deletionMark: "N", status: "8", confirmed: "S", entryDate: "2026-03-10", yardKey: "P1", companyKey: "E1" }, context);
  assert.equal(decision.kind, "work");
  if (decision.kind !== "work") return;
  assert.equal(decision.dependency, "M06");
  assert.equal(decision.materialization, "blocked_dependency");
  const steps = planM01Projection([{ sourceKey: "8", ve_apagado: "N", ve_status: "8", ve_confirmado: "S", ve_data_entrada: "2026-03-10", ve_patio: "P1", ve_empresa: "E1", ve_origem: "O1" }], context);
  assert.equal(steps[0]?.kind, "hold");
  assert.equal(steps[0]?.kind === "hold" && steps[0].reason, "dependencia_bloqueada:M06");
});

test("M01-12b: pátio ausente do mapa gera espera", () => {
  const decision = decideM01VehicleRow({ sourceKey: "foreign-yard", deletionMark: "N", status: "5", confirmed: "S", entryDate: "2026-03-10", yardKey: "P-B", companyKey: "E1" }, context);
  assert.equal(decision.kind, "hold");
  assert.equal(decision.kind === "hold" && decision.reason, "patio_nao_mapeado");
});

test("M01-12b: fixture distingue processo, histórico e as duas esperas", async () => {
  const { vehicles, inspections, additional, patios, sentinels } = await import("./fixtures/legacy-m01/rows.js");
  const steps = planM01Projection(vehicles.map((row) => ({ ...row, sourceKey: row.ve_id })), {
    ...context,
    yardMap: new Map([["P1", "yard-a"], ["P2", "yard-y"]]),
    profileByYardMap: new Map([["P1", "profile-a"], ["P2", "profile-y"]]),
  });
  assert.deepEqual(steps.map((step) => step.kind === "process" ? step.status : step.kind === "hold" ? step.reason : step.kind),
    ["ACTIVE_CUSTODY", "CLOSED", "dependencia_bloqueada:M06", "patio_nao_mapeado"]);
  assert.equal(additional[0].vea_id_veic, vehicles[2].ve_id);
  assert.equal(additional[0].vea_bloqueio, "S");
  assert.deepEqual([patios[0].pa_s2p_token, patios[0].pa_s2p_secretkey], sentinels);
  assert.deepEqual(inspections.map((row) => row.vev_id_veiculo), ["5", "6"]);
});
