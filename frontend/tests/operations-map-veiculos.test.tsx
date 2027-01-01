import assert from "node:assert/strict";
import test from "node:test";
import { getLatestFieldLocations } from "../src/modules/operations/map/operations-map.service";

test("T-15 as OS ficam no mapa sem nenhum técnico localizado", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = String(url);
    calls.push(path);
    const data = path.includes("work-orders?") ? { items: [{ id: "wo", code: "OS-1", title: "Atendimento", status: "open", priority: "medium", serviceLatitude: -23, serviceLongitude: -46 }], pagination: { total: 1, limit: 100, offset: 0 } } : { data: [] };
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await getLatestFieldLocations({ token: "test", permissions: ["work_orders:read"] });
    assert.equal(result.workOrderPins?.length, 1);
    assert.ok(calls.some(path => path.includes("work-orders?")));
  } finally { globalThis.fetch = original; }
});
