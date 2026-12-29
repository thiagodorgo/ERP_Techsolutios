import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import test from "node:test";

import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { ProcessMovementSeed } from "../src/modules/reports/report.process.repository.js";
import { getMemoryProcessReportRepositoryForTests, resetProcessReportRuntimeForTests } from "../src/modules/reports/report.process.service.js";

test("T-M04-06B-034 · Relação de Remoção e Guarda combina período, delegacia e origem na rota existente", async () => {
  resetProcessReportRuntimeForTests();
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização do relatório", modules: ["patios"] });
  const selected: ProcessMovementSeed = {
    id: randomUUID(),
    status: "ACTIVE_CUSTODY",
    enteredAt: new Date("2026-12-01T12:00:00.000Z"),
    releasedAtList: [],
    settledAtList: [],
    plate: "ABC1D23",
    brand: "Fiat",
    model: "Uno",
    drv: "DRV-034",
    driverName: null,
    ownerName: null,
    yardId: randomUUID(),
    yardName: "Pátio Centro",
    branchId: null,
    branchName: null,
    uopId: null,
    uopName: null,
    profileId: randomUUID(),
    profileName: "Delegacia Central",
    originAuthority: "Polícia Civil",
    vehicleTypeId: null,
    vehicleTypeName: null,
  };
  const outsidePeriod = { ...selected, id: randomUUID(), enteredAt: new Date("2026-11-30T12:00:00.000Z") };
  const otherAuthority = { ...selected, id: randomUUID(), profileId: randomUUID(), profileName: "Delegacia Norte" };
  const otherOrigin = { ...selected, id: randomUUID(), originAuthority: "Polícia Rodoviária" };
  getMemoryProcessReportRepositoryForTests().setProcesses(tenant.id, [selected, outsidePeriod, otherAuthority, otherOrigin]);

  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const query = new URLSearchParams({
      date_type: "entry", from: "2026-12-01", to: "2026-12-01",
      profile_id: selected.profileId!,
      origin: selected.originAuthority,
      limit: "1",
    });
    const headers = {
      "x-tenant-id": tenant.id,
      "x-user-id": randomUUID(),
      "x-role": "manager",
      "x-permissions": "reports:read",
    };
    const relation = await fetch(`${base}/api/v1/reports/removals?${query}`, { headers });
    const result = await relation.json() as { data: {
      items: { id: string; plate: string; drv: string; yardName: string }[];
      pagination: { limit: number; offset: number; total: number };
      totalVehicles: number;
      byAuthority: { id: string; label: string; total: number }[];
    } };
    assert.equal(relation.status, 200, JSON.stringify(result));
    assert.deepEqual(result.data.items.map(({ id, plate, drv, yardName }) => ({ id, plate, drv, yardName })), [
      { id: selected.id, plate: selected.plate, drv: selected.drv, yardName: selected.yardName },
    ]);
    assert.deepEqual(result.data.pagination, { limit: 1, offset: 0, total: 1 });
    assert.equal(result.data.totalVehicles, 1);
    assert.deepEqual(result.data.byAuthority, [{ id: selected.profileId, label: selected.profileName, total: 1 }]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetProcessReportRuntimeForTests();
  }
});
