import assert from "node:assert/strict";
import test from "node:test";

import { InMemoryProcessReportRepository, type ProcessMovementSeed } from "../src/modules/reports/report.process.repository.js";
import { REMOVAL_HEADERS } from "../src/modules/reports/report.process.export.js";
import { ProcessReportService } from "../src/modules/reports/report.process.service.js";
import { parseRemovalsFilters } from "../src/modules/reports/report.process.validators.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { ReportError } from "../src/modules/reports/report.types.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const USER_A = "33333333-3333-4333-8333-333333333333";
const YARD_A = "66666666-6666-4666-8666-666666666666";
const UOP_A = "77777777-7777-4777-8777-777777777777";
const ENTERED = new Date("2026-11-05T12:00:00.000Z");

const actorA: ReportActor = {
  tenantId: TENANT_A,
  userId: USER_A,
  roles: ["manager"],
  permissions: ["reports:read", "reports:export"],
  explicitPermissions: true,
};

function seed(id: string, over: Partial<ProcessMovementSeed> = {}): ProcessMovementSeed {
  return {
    id,
    status: "ACTIVE_CUSTODY",
    enteredAt: ENTERED,
    releasedAtList: [],
    settledAtList: [],
    plate: "ABC1D23",
    unidentified: false,
    brand: "Fiat",
    model: "Uno",
    drv: "DRV-001",
    driverName: "Condutor Responsavel",
    ownerName: "Proprietario Teste",
    yardId: YARD_A,
    yardName: "Patio A",
    branchId: "44444444-4444-4444-8444-444444444444",
    branchName: "Filial A",
    uopId: UOP_A,
    uopName: "UOP A",
    profileId: "88888888-8888-4888-8888-888888888888",
    profileName: "PRF",
    originAuthority: "PRF",
    vehicleTypeId: null,
    vehicleTypeName: null,
    ...over,
  };
}

test("M13-02 T-17: remoções e guarda — colunas, UOP e ausência de filtro de situação (A12)", async () => {
  assert.deepEqual([...REMOVAL_HEADERS], ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Condutor/Responsável", "UOP", "Pátio", "Entrada", "Saída"]);
  const repository = new InMemoryProcessReportRepository();
  repository.setProcesses(TENANT_A, [seed("0d130300-0000-4000-8000-0000000000e1")]);
  const service = new ProcessReportService(repository);
  const personalActor = { ...actorA, permissions: ["reports:read", "reports:export", "parties:read_personal"] } as const;
  const result = await service.queryRemovals(personalActor, { dateType: "auto" }, { limit: 50, offset: 0 });
  assert.equal(result.totalVehicles, 1);
  assert.equal(result.pagination.total, 1);
  assert.equal(result.items[0]?.driverName, "Condutor Responsavel");
  assert.equal(result.items[0]?.uopName, "UOP A");
  try {
    parseRemovalsFilters({ status: "ACTIVE_CUSTODY" });
    assert.fail("status na remoção deveria ser 400");
  } catch (error) {
    assert.ok(error instanceof ReportError);
    assert.equal((error as ReportError).statusCode, 400);
    assert.equal((error as ReportError).reason, "status_invalid");
  }
});

test("M10-05 T3: remoções somam por delegacia com o filtro completo e fora da página", async () => {
  const repository = new InMemoryProcessReportRepository();
  const profileA = "88888888-8888-4888-8888-888888888888";
  const profileB = "99999999-9999-4999-8999-999999999999";
  repository.setProcesses(TENANT_A, [
    seed("a"), seed("b"),
    seed("c", { profileId: profileB, profileName: "PC" }),
    seed("d", { profileId: profileB, profileName: "PC", uopId: null }),
    seed("e", { profileId: profileB, profileName: "PC", enteredAt: new Date("2026-11-06T00:00:00Z") }),
    seed("f", { profileId: null, profileName: null }),
  ]);
  const service = new ProcessReportService(repository);
  const filters = parseRemovalsFilters({ date_type: "entry", from: "2026-11-05", to: "2026-11-05", uop_id: UOP_A });
  const result = await service.queryRemovals(actorA, filters, { limit: 1, offset: 5 });
  assert.deepEqual(result.items, []);
  assert.equal(result.totalVehicles, 4);
  assert.deepEqual(result.byAuthority, [
    { id: profileA, label: "PRF", total: 2 },
    { id: profileB, label: "PC", total: 1 },
    { id: null, label: "Sem delegacia informada", total: 1 },
  ]);
  const single = await service.queryRemovals(actorA, { ...filters, profileId: profileB }, { limit: 1, offset: 0 });
  assert.deepEqual(single.byAuthority, [{ id: profileB, label: "PC", total: 1 }]);

  const yardService = new ProcessReportService(repository, {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: YARD_A }],
  });
  const selectedAtYard = await yardService.queryRemovals(actorA, { ...filters, profileId: profileB }, { limit: 1, offset: 0 });
  assert.deepEqual(selectedAtYard.items.map((item) => item.id), ["c"]);
  assert.deepEqual(selectedAtYard.byAuthority, [{ id: profileB, label: "PC", total: 1 }]);
});
