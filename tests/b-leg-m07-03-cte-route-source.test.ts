import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveConfirmedCteTransportRoute,
  type ConfirmedCteTransportRoute,
} from "../src/modules/fiscal/cte-transport-route.js";

const context = { tenantId: "tenant-1", processId: "process-1", confirmationVersion: "v2" };
const confirmedRoute: ConfirmedCteTransportRoute = {
  ...context,
  confirmedAt: new Date("2026-12-28T09:00:00Z"),
  origin: { city: "Bom Jesus", uf: "PI", ibge: "2201908" },
  destination: { city: "Bom Jesus", uf: "RS", ibge: "4302502" },
};

test("T-03b classifica cidades homônimas da versão confirmada como CT-e", () => {
  assert.deepEqual(resolveConfirmedCteTransportRoute(context, confirmedRoute), {
    route: confirmedRoute,
    documentType: "CTE",
  });
});

test("T-03b classifica IBGE igual como NFS-e mesmo com rótulos diferentes", () => {
  const route = {
    ...confirmedRoute,
    destination: { ...confirmedRoute.origin, city: "BOM JESUS" },
  };
  assert.deepEqual(resolveConfirmedCteTransportRoute(context, route), { route, documentType: "NFSE" });
});

test("T-03b recusa fonte ou versão de confirmação ausente", () => {
  assert.throws(() => resolveConfirmedCteTransportRoute(context, null), { reason: "cte_route_confirmation_required" });
  assert.throws(() => resolveConfirmedCteTransportRoute(context, { ...confirmedRoute, confirmationVersion: "" }), {
    reason: "cte_route_confirmation_required",
  });
  assert.throws(() => resolveConfirmedCteTransportRoute(
    { ...context, confirmationVersion: "" },
    { ...confirmedRoute, confirmationVersion: "" },
  ), { reason: "cte_route_confirmation_required" });
  assert.throws(() => resolveConfirmedCteTransportRoute(context, { ...confirmedRoute, confirmedAt: new Date(NaN) }), {
    reason: "cte_route_confirmation_required",
  });
});

test("T-03b recusa versão antiga e contexto de processo ou organização conflitante", () => {
  for (const change of [{ confirmationVersion: "v1" }, { processId: "process-2" }, { tenantId: "tenant-2" }]) {
    assert.throws(() => resolveConfirmedCteTransportRoute(context, { ...confirmedRoute, ...change }), {
      reason: "cte_route_confirmation_mismatch",
    }, JSON.stringify(change));
  }
});

test("T-03b recusa IBGE7 ausente ou inválido em qualquer extremo", () => {
  for (const endpoint of ["origin", "destination"] as const) {
    const { city, uf } = confirmedRoute[endpoint];
    const withoutIbge = { city, uf } as ConfirmedCteTransportRoute[typeof endpoint];
    for (const municipality of [withoutIbge, { city, uf, ibge: "220190" }, { city, uf, ibge: "220190X" }]) {
      assert.throws(() => resolveConfirmedCteTransportRoute(context, { ...confirmedRoute, [endpoint]: municipality }), {
        reason: "cte_route_municipality_invalid",
      }, JSON.stringify({ endpoint, municipality }));
    }
  }
});
