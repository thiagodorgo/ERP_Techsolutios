import assert from "node:assert/strict";
import test from "node:test";
import { getMemoryProcessReportRepositoryForTests } from "../src/modules/reports/report.process.service.js";
import type { ProcessMovementSeed } from "../src/modules/reports/report.process.repository.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";

const tenantId = "d1050000-0000-4000-8000-000000000001";
const yardId = "d1050000-0000-4000-8000-000000000002";
const uopId = "d1050000-0000-4000-8000-000000000003";
const vehicleTypeId = "d1050000-0000-4000-8000-000000000004";
const userId = "d1050000-0000-4000-8000-000000000005";

const row: ProcessMovementSeed = {
  id: "first", yardId, status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05"),
  releasedAtList: [], settledAtList: [], plate: null, brand: null, model: null,
  drv: null, driverName: null, ownerName: null, yardName: "Pátio A", branchId: null,
  branchName: null, uopId, uopName: "UOP A", profileId: null, profileName: null,
  originAuthority: "PRF", vehicleTypeId, vehicleTypeName: "Automóvel",
};

test("M10-05 T2: opções de remoções visíveis no pátio, sem opções repetidas ou vazias", async () => {
  const records = getMemoryProcessReportRepositoryForTests();
  records.setProcesses(tenantId, [
    row,
    { ...row, id: "duplicate" },
    { ...row, id: "blank", uopId: null, vehicleTypeId: null, originAuthority: "" },
    { ...row, id: "different-yard", yardId: "d1050000-0000-4000-8000-000000000006", originAuthority: "PC" },
  ]);
  const service = new ReportService(new InMemoryReportRepository(), {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }],
  });
  const options = await service.listScopes({
    tenantId, userId, roles: ["manager"], permissions: ["reports:read"], explicitPermissions: true,
  });
  assert.ok("branches" in options);
  assert.deepEqual(options.uops, [{ id: uopId, label: "UOP A", kind: "UOP" }]);
  assert.deepEqual(options.vehicleTypes, [{ id: vehicleTypeId, label: "Automóvel", kind: "TIPO_VEICULO" }]);
  assert.deepEqual(options.origins, [{ id: "PRF", label: "PRF", kind: "ORIGEM" }]);
});

test("M10-05 T2: quem só tem as remoções recebe só as três listas, e só dos pátios dele", async () => {
  getMemoryProcessReportRepositoryForTests().setProcesses(tenantId, [
    row,
    { ...row, id: "different-yard", yardId: "d1050000-0000-4000-8000-000000000006", uopId: "d1050000-0000-4000-8000-000000000007", uopName: "UOP B", vehicleTypeId: "d1050000-0000-4000-8000-000000000008", vehicleTypeName: "Motocicleta", originAuthority: "PC" },
  ]);
  const service = new ReportService(new InMemoryReportRepository(), {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }],
  });
  const actor = { tenantId, userId, roles: ["legacy_consultation"] as const, explicitPermissions: true };
  assert.deepEqual(await service.listScopes({ ...actor, roles: [...actor.roles], permissions: ["reports:yard_removals"] }), {
    uops: [{ id: uopId, label: "UOP A", kind: "UOP" }],
    vehicleTypes: [{ id: vehicleTypeId, label: "Automóvel", kind: "TIPO_VEICULO" }],
    origins: [{ id: "PRF", label: "PRF", kind: "ORIGEM" }],
  });
  const both = await service.listScopes({ ...actor, roles: [...actor.roles], permissions: ["reports:yard_removals", "reports:read"] });
  assert.deepEqual(Object.keys(both).sort(), ["authorities", "branches", "organizationWide", "origins", "uops", "vehicleTypes", "yards"]);
});
