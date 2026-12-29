import assert from "node:assert/strict";
import test from "node:test";

import { listQueue } from "../../portals/authority-portal/src/api";
import { toPortalQueuePageDto } from "../../src/modules/authority/authority-portal.dto";
import { PORTAL_QUEUE_METADATA, PORTAL_QUEUE_STATUSES } from "../../src/modules/authority/authority-portal-queue.contract";
import { adaptProcessDetailResponse, getVehicleLabel } from "../src/modules/patios/processes/processes.adapter";

test("M10-08 08c web: console e portal cobrem o que saiu do app", async (t) => {
  const queue = PORTAL_QUEUE_METADATA.find(({ id }) => id === "impound-queue");
  assert.ok(queue);
  const processId = "00000000-0000-4000-8000-000000000001";
  const yardId = "00000000-0000-4000-8000-000000000002";
  const facts = { vehiclePlate: "MTE1S19", vehicleBrand: "Marca", vehicleModel: "Modelo", yardId, yardName: "Pátio 1" };
  for (const status of ["RECEPTION", "ACTIVE_CUSTODY"] as const) {
    assert.ok(PORTAL_QUEUE_STATUSES["impound-queue"].includes(status));
    const enteredAt = new Date("2026-12-28T18:00:00Z");
    const consoleProcess = adaptProcessDetailResponse({ data: { ...facts, id: processId, status, enteredAt: enteredAt.toISOString() } });
    assert.ok(consoleProcess);
    const page = toPortalQueuePageDto({
      total: 1, limit: 20, offset: 0,
      items: [{ ...facts, processId, status, enteredAt }],
    });
    const fetchMock = t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL) => Response.json({ data: page }));
    try {
      const response = await listQueue("sessao-sintetica", queue.endpoint, { limit: 20, offset: 0 });
      assert.equal(response.kind, "ok");
      assert.equal(fetchMock.mock.callCount(), 1);
      assert.equal(fetchMock.mock.calls[0].arguments[0], "/portal/v1/authority/impound-queue?limit=20&offset=0");
      assert.deepEqual(response.value.items.map((item) => [item.processId, item.vehiclePlate, item.status, item.enteredAt]), [
        [consoleProcess.id, getVehicleLabel(consoleProcess), consoleProcess.status, consoleProcess.enteredAt],
      ]);
    } finally {
      fetchMock.mock.restore();
    }
  }
});
