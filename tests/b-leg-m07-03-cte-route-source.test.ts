import assert from "node:assert/strict";
import test from "node:test";
import {
  confirmCteTransportRoute,
  resolveCteTransportRouteForUse,
  resolveConfirmedCteTransportRoute,
  type CTeTransportRouteRepository,
  type ConfirmedCteTransportRoute,
  type StoredCteTransportRoute,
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

test("T-CV-01 confirma duas versões, classifica por IBGE e recusa a anterior para uso", async () => {
  const stored: StoredCteTransportRoute[] = [];
  const repository: CTeTransportRouteRepository = {
    async lockProcess(scope) {
      assert.equal(scope.tenantId, context.tenantId);
      assert.equal(scope.processId, context.processId);
    },
    async findLatest({ tenantId, processId }) {
      return stored.findLast((row) => row.tenantId === tenantId && row.processId === processId) ?? null;
    },
    async insert(confirmation) {
      stored.push(structuredClone(confirmation));
    },
  };
  const input = {
    tenantId: context.tenantId,
    processId: context.processId,
    confirmedByUserId: "user-1",
    confirmedAt: confirmedRoute.confirmedAt,
    origin: confirmedRoute.origin,
    destination: confirmedRoute.destination,
  };
  await assert.rejects(resolveCteTransportRouteForUse(repository, { ...context, confirmationVersion: "1" }), {
    reason: "cte_route_confirmation_required",
  });

  const first = await confirmCteTransportRoute(repository, input);
  assert.equal(first.route.confirmationVersion, "1");
  assert.equal(first.documentType, "CTE");
  assert.deepEqual(await resolveCteTransportRouteForUse(repository, first.route), first);

  const correction = { ...input, destination: { ...input.origin, city: "BOM JESUS" } };
  const current = await confirmCteTransportRoute(repository, correction);
  assert.equal(current.route.confirmationVersion, "2");
  assert.equal(current.documentType, "NFSE");
  assert.deepEqual(stored, [{ ...input, version: 1 }, { ...correction, version: 2 }]);
  await assert.rejects(resolveCteTransportRouteForUse(repository, first.route), {
    reason: "cte_route_confirmation_mismatch",
  });
  assert.deepEqual(await resolveCteTransportRouteForUse(repository, current.route), current);
});

test("T-CV-prod repetir a confirmação a partir da mesma versão não cria outra e edição antiga é recusada", async () => {
  const stored: StoredCteTransportRoute[] = [];
  const repository: CTeTransportRouteRepository = {
    async lockProcess() {},
    async findLatest() { return stored.at(-1) ?? null; },
    async insert(confirmation) { stored.push(confirmation); },
  };
  const input = {
    ...context, confirmedByUserId: "user-1", confirmedAt: confirmedRoute.confirmedAt,
    origin: confirmedRoute.origin, destination: confirmedRoute.destination,
  };
  const first = await confirmCteTransportRoute(repository, input, 0);
  assert.equal(first.route.confirmationVersion, "1");
  assert.deepEqual(await confirmCteTransportRoute(repository, input, 0), first);
  assert.equal(stored.length, 1);
  const correction = { ...input, destination: { city: "Recife", uf: "PE", ibge: "2611606" } };
  await assert.rejects(confirmCteTransportRoute(repository, correction, 0), { reason: "cte_route_confirmation_changed" });
  const second = await confirmCteTransportRoute(repository, correction, 1);
  assert.equal(second.route.confirmationVersion, "2");
});
