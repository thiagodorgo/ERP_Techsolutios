import assert from "node:assert/strict";
import test from "node:test";

process.env.VITE_USE_MOCKS = "false";
const context = { tenantId: "synthetic-org", token: "synthetic-token" };
const { fetchCommissionCalculations, fetchMyCommissionCalculations } = await import("../src/modules/finance/commissions/commissions.service");
const { getProfessionalStatement } = await import("../src/modules/fleet/statement/statement.service");
const { readAllApiPages } = await import("../src/services/api/read-all-api-pages");
const { listCheques } = await import("../src/modules/finance/cheques/cheques.service");
const { listStatementEntries } = await import("../src/modules/finance/entries/financial-entries.service");

for (const name of ["cheques pendentes", "extrato do dia"] as const) {
  for (const fail of [false, true]) {
    test(`${name}: ${fail ? "erro posterior invalida o conjunto" : "131 registros completos"}`, async () => {
      const old = globalThis.fetch;
      const offsets: number[] = [];
      globalThis.fetch = (async (input) => {
        const url = new URL(String(input), "http://localhost");
        const offset = Number(url.searchParams.get("offset") ?? 0);
        offsets.push(offset);
        if (offset && fail) return new Response("{}", { status: 503 });
        const items = Array.from({ length: Math.min(100, 131 - offset) }, (_, i) => ({
          id: `entry-${offset + i}`, accountId: "account", direction: name === "cheques pendentes" ? "received" : "in",
          status: "registered", amount: 100, occurredAt: "2026-12-01T12:00:00Z", active: true,
        }));
        return Response.json({ items, pagination: { limit: 100, offset, total: 131 } });
      }) as typeof fetch;
      try {
        const result = name === "cheques pendentes"
          ? await listCheques(context, { status: "registered", accountId: "account" }, true)
          : await listStatementEntries(context, { accountId: "account", from: "2026-12-01", to: "2026-12-01" }, null);
        assert.equal(result.source, fail ? "fallback" : "api");
        assert.equal(result.items.length, fail ? 0 : 131);
        assert.equal(result.items.reduce((sum, item) => sum + item.amount, 0), fail ? 0 : 13100);
        assert.deepEqual(offsets, [0, 100]);
      } finally { globalThis.fetch = old; }
    });
  }
}

const listCases = [
  ["OS", (await import("../src/modules/work-orders/work-orders.service")).listWorkOrdersFromApi],
  ["danos", (await import("../src/modules/fleet/damages/damages.service")).listDamagesFromApi],
  ["multas", (await import("../src/modules/fleet/fines/fines.service")).listFinesFromApi],
  ["abastecimentos", (await import("../src/modules/fleet/fuel/fuel-logs.service")).listFuelLogsFromApi],
  ["manutenções", (await import("../src/modules/fleet/maintenance/maintenance-orders.service")).listMaintenanceOrdersFromApi],
  ["movimentos", (await import("../src/modules/inventory/inventory.service")).listStockMovementsFromApi],
  ["contagens", (await import("../src/modules/inventory/cycle-counts.service")).listCycleCountsFromApi],
  ["cidades", (await import("../src/modules/registry/cities/cities.service")).listCitiesFromApi],
  ["orçamentos", (await import("../src/modules/registry/service-quotes/service-quotes.service")).listServiceQuotesFromApi],
] as const;

for (const [name, read] of listCases) {
  test(`${name}: falha na segunda página chega como erro, sem lista curta`, async () => {
    const old = globalThis.fetch;
    const offsets: number[] = [];
    globalThis.fetch = (async (input) => {
      const offset = Number(new URL(String(input), "http://localhost").searchParams.get("offset") ?? 0);
      offsets.push(offset);
      if (offset) return new Response("{}", { status: 503 });
      return Response.json({ items: Array.from({ length: 100 }, (_, i) => ({ id: `id-${i}` })), pagination: { total: 131, limit: 100, offset } });
    }) as typeof fetch;
    try {
      const result = await read(context, {}, { allPages: true });
      assert.equal(result.source, "fallback");
      assert.deepEqual(result.items, []);
      assert.deepEqual(offsets, [0, 100]);
    } finally { globalThis.fetch = old; }
  });
}

const completeLists = [
  ["pedidos de compra", (await import("../src/modules/fleet/purchasing/purchase-orders.service")).listPurchaseOrders, "items", true],
  ["cotações de compra", (await import("../src/modules/fleet/purchasing/purchase-quotes.service")).listPurchaseQuotes, "items", true],
  ["FAQ", (await import("../src/modules/account/account.service")).listAccountFaq, "items", true],
  ["agendamentos", (await import("../src/modules/notifications/scheduled-notification.service")).listScheduledNotifications, "data", false],
  ["central de agendamentos", (await import("../src/modules/notifications/scheduled-notification.service")).listCentralScheduledNotifications, "data", false],
  ["fechamentos", (context: Parameters<typeof listCheques>[0]) => import("../src/modules/finance/period-closes/period-closes.service").then((service) => service.listPeriods(context, { limit: 100 }, { allPages: true })), "items", false],
  ["despachos completos", (await import("../src/modules/operations/dispatches/dispatches.service")).listDispatchesFromApi, "items", false],
  ["caixa de notificações", (await import("../src/modules/notifications/notification.service")).listInboxNotifications, "data", true],
] as const;

for (const [name, read, shape, returnsArray] of completeLists) {
  for (const fail of [false, true]) {
    test(`${name}: ${fail ? "recusa erro posterior" : "alcança o 131º item"}`, async () => {
      const old = globalThis.fetch;
      const offsets: number[] = [];
      globalThis.fetch = (async (input) => {
        const url = new URL(String(input), "http://localhost");
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? (name === "caixa de notificações" ? 50 : 20));
        offsets.push(offset);
        if (offset && fail) return new Response("{}", { status: 503 });
        const items = Array.from({ length: Math.min(limit, 131 - offset) }, (_, i) => ({
          id: `row-${offset + i}`, workOrderId: `wo-${offset + i}`, operatorUserId: "operator",
          period: `${2000 + Math.floor((offset + i) / 12)}-${String((offset + i) % 12 + 1).padStart(2, "0")}`,
          status: name === "fechamentos" ? "closed" : name === "caixa de notificações" ? "unread" : name === "despachos completos" ? "assigned" : "pending", subject: "Exemplo", answer: "Resposta",
          type: "checklist_run.completed", title: "Exemplo", message: "Exemplo", severity: "info", metadata: {},
        }));
        return Response.json({ [shape]: items, pagination: { total: 131, limit, offset } });
      }) as typeof fetch;
      try {
        const pending = read(context);
        if (fail && returnsArray) await assert.rejects(pending);
        else {
          const response = await pending;
          const items = Array.isArray(response) ? response : response.items;
          assert.equal(items.length, fail ? 0 : 131);
          if (!Array.isArray(response)) assert.equal(response.source, fail ? "fallback" : "api");
        }
        assert.deepEqual(offsets, [0, 100]);
      } finally { globalThis.fetch = old; }
    });
  }
}

test("busca pontual conserva o limite explícito e não percorre páginas", async () => {
  const old = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = String(input);
    calls.push(url);
    assert.equal(new URL(url, "http://localhost").searchParams.get("limit"), "8");
    return Response.json({ items: [], pagination: { total: 131, limit: 8, offset: 0 } });
  }) as typeof fetch;
  try {
    await listCases[0][1](context, { limit: 8 });
    await listCases[2][1](context, { limit: 8 });
    await listCases[3][1](context, { limit: 8 });
    assert.equal(calls.length, 3);
  } finally { globalThis.fetch = old; }
});

for (const view of ["mapa", "console"] as const) {
  test(`${view}: OS e despachos além de 100 participam da mesma leitura`, async () => {
    const old = globalThis.fetch;
    const calls = new Map<string, number[]>();
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname.endsWith("/field-locations/latest")) return Response.json({ data: Array.from({ length: 131 }, (_, i) => ({ id: `location-${i}`, latitude: -10, longitude: -50, userId: `operator-${i}` })) });
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const route = url.pathname.endsWith("/work-orders") ? "OS" : "despachos";
      calls.set(route, [...(calls.get(route) ?? []), offset]);
      const items = Array.from({ length: Math.min(100, 131 - offset) }, (_, i) => ({
        id: route === "OS" ? `wo-${offset + i}` : `dispatch-${offset + i}`, workOrderId: `wo-${offset + i}`, operatorUserId: `operator-${offset + i}`,
        assignedOperatorId: `operator-${offset + i}`, status: route === "OS" ? "open" : "assigned",
        title: "Exemplo", priority: "medium", code: `OS-${offset + i}`, serviceLatitude: -10, serviceLongitude: -50,
      }));
      return Response.json({ items, pagination: { total: 131, limit: 100, offset } });
    }) as typeof fetch;
    try {
      const permissions = ["work_orders:read", "field_dispatch:read", "field_location:read"];
      if (view === "mapa") {
        const { getLatestFieldLocations } = await import("../src/modules/operations/map/operations-map.service");
        const data = await getLatestFieldLocations({ ...context, permissions });
        assert.equal(data.workOrderPins?.length, 131);
        assert.equal(data.workOrdersTruncated, false);
        assert.equal(data.locations.find((item) => item.id === "location-130")?.currentDispatch?.id, "dispatch-130");
        assert.equal(data.locations.find((item) => item.id === "location-130")?.currentWorkOrder?.id, "wo-130");
      } else {
        const { loadDispatchConsole } = await import("../src/modules/dispatch/dispatch-console.service");
        const data = await loadDispatchConsole({ ...context, permissions }, (permission) => permissions.includes(permission));
        assert.equal(data.workOrders.kind, "ok");
        if (data.workOrders.kind === "ok") assert.equal(data.workOrders.data.items.length, 131);
        assert.equal(data.locations.kind, "ok");
        if (data.locations.kind === "ok") assert.equal(data.locations.data.find((item) => item.id === "location-130")?.currentDispatch?.id, "dispatch-130");
      }
      assert.deepEqual(calls.get("OS"), [0, 100]);
      assert.deepEqual(calls.get("despachos"), [0, 100]);
    } finally { globalThis.fetch = old; }
  });
}

test("despacho paginado recebe o detalhe da OS 131 sem ampliar sua própria página", async () => {
  const old = globalThis.fetch;
  const orderOffsets: number[] = [];
  let dispatchCalls = 0;
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input), "http://localhost");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (url.pathname.endsWith("/operations/dispatches")) {
      dispatchCalls++;
      assert.equal(url.searchParams.get("limit"), "20");
      return Response.json({ items: [{ id: "dispatch", workOrderId: "wo-130", operatorUserId: "operator", status: "assigned" }], pagination: { limit: 20, offset: 0, total: 1 } });
    }
    orderOffsets.push(offset);
    return Response.json({ items: Array.from({ length: Math.min(100, 131 - offset) }, (_, i) => ({ id: `wo-${offset + i}`, code: `OS-${offset + i}`, title: "Atendimento", status: "open", priority: "medium" })), pagination: { limit: 100, offset, total: 131 } });
  }) as typeof fetch;
  try {
    const { listDispatchesFromApi } = await import("../src/modules/operations/dispatches/dispatches.service");
    const data = await listDispatchesFromApi({ ...context, permissions: ["work_orders:read"] }, {}, { pagination: { limit: 20, offset: 0 } });
    assert.equal(data.items[0]?.workOrderCode, "OS-130");
    assert.equal(data.items[0]?.workOrderTitle, "Atendimento");
    assert.deepEqual(orderOffsets, [0, 100]);
    assert.equal(dispatchCalls, 1);
  } finally { globalThis.fetch = old; }
});

for (const fail of [false, true]) {
  test(`nomes da configuração fiscal: ${fail ? "não aceita filiais pela metade" : "inclui a 131ª filial"}`, async () => {
    const old = globalThis.fetch;
    const offsets: number[] = [];
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input), "http://localhost");
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const total = url.pathname.endsWith("/branches") ? 131 : 1;
      if (total === 131) offsets.push(offset);
      if (offset && fail) return new Response("{}", { status: 503 });
      return Response.json({ items: Array.from({ length: Math.min(100, total - offset) }, (_, i) => ({ id: `row-${offset + i}`, name: "Filial", kind: "FILIAL" })), pagination: { total, limit: 100, offset } });
    }) as typeof fetch;
    try {
      const { readFiscalReferenceLists } = await import("../src/modules/finance/fiscal-configuration/useFiscalConfiguration");
      const [branches, yards] = await readFiscalReferenceLists(context);
      assert.equal(branches.source, fail ? "fallback" : "api");
      assert.equal(branches.items.length, fail ? 0 : 131);
      assert.equal(yards.items.length, 1);
      assert.deepEqual(offsets, [0, 100]);
    } finally { globalThis.fetch = old; }
  });
}

function pages(fail = false) {
  const offsets: number[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = (async (input) => {
    const url = new URL(String(input), "http://localhost");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    offsets.push(offset);
    assert.equal(url.searchParams.get("from"), "2026-12-01");
    if (offset > 0 && fail) return new Response("{}", { status: 503 });
    const items = Array.from({ length: Math.min(100, 131 - offset) }, (_, i) => ({
      id: `row-${offset + i}`, operatorProfileId: "professional", amount: 125, status: "pending", direction: "credit", entryType: "commission",
      sourceType: "work_order", sourceId: `wo-${offset + i}`, description: "Exemplo", createdAt: "2026-12-01T12:00:00Z",
    }));
    return Response.json({ data: { items, summary: { currentBalance: 16375 }, pagination: { limit: 100, offset, total: 131 } } });
  }) as typeof fetch;
  return { offsets, restore: () => { globalThis.fetch = previous; } };
}

for (const [name, read] of [
  ["remunerações gerais", () => fetchCommissionCalculations(context, { from: "2026-12-01", limit: 100 })],
  ["remunerações próprias", () => fetchMyCommissionCalculations(context, { from: "2026-12-01", limit: 100 })],
  ["extrato profissional", () => getProfessionalStatement(context, "professional", { from: "2026-12-01", limit: 100 })],
] as const) {
  test(`${name}: alcança o 131º registro e conserva os filtros`, async () => {
    const mock = pages();
    try {
      const data = await read();
      assert.equal(data.items.length, 131);
      assert.equal(data.items.at(-1)?.id, "row-130");
      assert.equal(data.items.reduce((sum, item) => sum + item.amount, 0), 16375);
      assert.deepEqual(mock.offsets, [0, 100]);
    } finally { mock.restore(); }
  });
  test(`${name}: erro posterior não publica soma parcial`, async () => {
    const mock = pages(true);
    try {
      const data = await read();
      assert.equal(data.source, "fallback");
      assert.deepEqual(data.items, []);
      assert.deepEqual(mock.offsets, [0, 100]);
    } finally { mock.restore(); }
  });
}

for (const shape of ["items", "data", "nested"] as const) {
  test(`leitor HTTP: ${shape}, teto menor do servidor e total ausente`, async () => {
    const old = globalThis.fetch;
    const offsets: number[] = [];
    globalThis.fetch = (async (input) => {
      const offset = Number(new URL(String(input), "http://localhost").searchParams.get("offset"));
      offsets.push(offset);
      const items = Array.from({ length: Math.min(20, 43 - offset) }, (_, i) => ({ id: String(offset + i) }));
      const payload = { items, pagination: { limit: 20 }, summary: { balance: 999 } };
      return Response.json(shape === "nested" ? { data: payload } : shape === "data" ? { data: items, pagination: payload.pagination } : payload);
    }) as typeof fetch;
    try {
      const response = await readAllApiPages<any>("/example?status=pending");
      const items = shape === "data" ? response.data : shape === "nested" ? response.data.items : response.items;
      assert.equal(items.length, 43);
      assert.deepEqual(offsets, [0, 20, 40]);
      if (shape !== "data") assert.equal((shape === "nested" ? response.data : response).summary.balance, 999);
    } finally { globalThis.fetch = old; }
  });
}

for (const kind of ["repeat", "empty", "invalid"] as const) {
  test(`leitor HTTP recusa resposta ${kind} sem devolver lista parcial`, async () => {
    const old = globalThis.fetch;
    globalThis.fetch = (async (input) => {
      const offset = Number(new URL(String(input), "http://localhost").searchParams.get("offset"));
      return Response.json(kind === "invalid" ? {} : { items: offset && kind === "empty" ? [] : [{ id: "same" }], pagination: { total: 2, limit: 1 } });
    }) as typeof fetch;
    try { await assert.rejects(readAllApiPages("/example")); }
    finally { globalThis.fetch = old; }
  });
}
