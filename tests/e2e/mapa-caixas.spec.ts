import { expect, test, type Page } from "@playwright/test";

import { authSessionStorageKey } from "../../frontend/src/modules/auth/auth.storage.js";
import { mockSession } from "../../frontend/src/mocks/auth/context.js";
import { getMockNavigationMenu } from "../../frontend/src/modules/navigation/navigation.mock.js";
import { MAP_VIEW_MEMORY_KEY_PREFIX } from "../../frontend/src/modules/operations/map/hooks/useMapViewMemory.js";

// B-MAPA-DESPACHO (T-27 e T-28) — as cinco caixas do mapa com a API simulada. Sem chave de mapa na CI: o mapa é o
// esquemático, então a imobilidade conferida é a do palco, não a dos blocos do mapa.
const SHOTS = process.env.MAPA_SHOTS;
const permissions = [
  "field_location:read", "work_orders:read", "work_orders:create", "work_orders:update", "work_orders:assign",
  "field_dispatch:read", "field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign",
  "authority_removals:read", "screen:patios.authorityRemovals", "screen:operations.map", "screen:operations.dispatches",
  "screen:operations.workOrders",
];
const now = () => new Date().toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const page100 = (items: readonly unknown[]) => ({ items, pagination: { limit: 100, offset: 0, total: items.length } });
const technicians = [
  ["tec-1", "Técnico Um", "available", -23.432, -51.935],
  ["tec-2", "Técnico Dois", "on_route", -23.418, -51.921],
  ["tec-3", "Técnico Três", "on_site", -23.446, -51.951],
] as const;
const workOrder = (id: string, code: string, status: string, priority: string, customer: string, lat: number, lng: number, extra: Record<string, unknown> = {}) => ({
  id, code, title: "Guincho", status, priority, customerName: customer, serviceAddress: "Av. das Flores, 100",
  serviceLatitude: lat, serviceLongitude: lng, createdAt: ago(35), updatedAt: ago(5), ...extra,
});
const orders = [
  workOrder("wo-1", "OS-00014", "open", "urgent", "Seguradora Alfa", -23.425, -51.94, { slaDueAt: new Date(Date.now() + 18 * 60_000).toISOString() }),
  workOrder("wo-2", "OS-00015", "open", "medium", "Transportes Beta", -23.44, -51.91),
  workOrder("wo-3", "OS-00012", "assigned", "high", "Auto Socorro Gama", -23.41, -51.93),
];
const dispatch = {
  id: "d-3", workOrderId: "wo-3", workOrderCode: "OS-00012", operatorUserId: "tec-2", operatorName: "Técnico Dois", status: "on_route",
  priority: "high", createdAt: ago(25), updatedAt: ago(4), acceptedAt: ago(20), towVehicleId: "car-2",
  towVehicle: { id: "car-2", plate: "BBB2B22", model: "Asa delta" },
};
const events = [
  { id: "e1", dispatchId: "d-3", workOrderId: "wo-3", eventType: "assigned", toStatus: "assigned", message: "Despacho atribuído", createdAt: ago(25) },
  { id: "e2", dispatchId: "d-3", workOrderId: "wo-3", eventType: "status", fromStatus: "assigned", toStatus: "accepted", message: "Despacho aceito", createdAt: ago(20) },
  { id: "e3", dispatchId: "d-3", workOrderId: "wo-3", eventType: "status", fromStatus: "accepted", toStatus: "on_route", message: "Em deslocamento", createdAt: ago(12) },
];
const vehicles = [
  { id: "car-1", plate: "AAA1A11", model: "Plataforma", type: null, holder: { operatorUserId: "tec-1", name: "Técnico Um" } },
  { id: "car-2", plate: "BBB2B22", model: "Asa delta", type: null, holder: { operatorUserId: "tec-2", name: "Técnico Dois" } },
  { id: "car-3", plate: "CCC3C33", model: "Plataforma", type: null, holder: null },
];

// Estilo de ruas dublado: sem chave de verdade nem serviço externo. Só é pedido quando há chave de mapa no build
// (capturas locais); na CI o mapa segue o esquemático.
const road = (coordinates: number[][]) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } });
const streets = Array.from({ length: 25 }, (_, i) => (i - 12) * 0.004).flatMap((step) => [
  road([[-52.0, -23.43 + step], [-51.87, -23.43 + step]]),
  road([[-51.93 + step, -23.49], [-51.93 + step, -23.37]]),
]);
const area = (kind: string, [w, s, e, n]: number[]) =>
  ({ type: "Feature", properties: { kind }, geometry: { type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } });
const stubStyle = {
  version: 8,
  sources: {
    areas: { type: "geojson", data: { type: "FeatureCollection", features: [
      area("park", [-51.958, -23.432, -51.944, -23.42]), area("park", [-51.918, -23.458, -51.902, -23.449]),
      area("water", [-52.0, -23.468, -51.87, -23.462]),
    ] } },
    ruas: { type: "geojson", data: { type: "FeatureCollection", features: streets } },
    avenidas: { type: "geojson", data: { type: "FeatureCollection", features: [
      road([[-52.0, -23.47], [-51.95, -23.44], [-51.93, -23.425], [-51.87, -23.39]]),
      road([[-52.0, -23.414], [-51.87, -23.436]]),
    ] } },
  },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#000000" } },
    { id: "park", type: "fill", source: "areas", filter: ["==", ["get", "kind"], "park"], paint: { "fill-color": "#000000" } },
    { id: "water", type: "fill", source: "areas", filter: ["==", ["get", "kind"], "water"], paint: { "fill-color": "#000000" } },
    { id: "road-casing", type: "line", source: "ruas", paint: { "line-color": "#d9d3c4", "line-width": 4 } },
    { id: "road-street", type: "line", source: "ruas", paint: { "line-color": "#000000", "line-width": 2 } },
    { id: "road-primary", type: "line", source: "avenidas", paint: { "line-color": "#000000", "line-width": 6 } },
  ],
};

async function prepareMap(page: Page) {
  await page.route("https://maps.geo.*.amazonaws.com/**", (route) =>
    route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: stubStyle }));
  const context = {
    tenantId: "org-e2e", tenantName: "Organização de teste", tenantStatus: "active", branchId: "filial-e2e", branchName: "Matriz",
    role: "manager", permissions, enabledModules: ["operations", "patios"], scope: "tenant",
  };
  const session = {
    ...mockSession,
    tenant: { id: context.tenantId, name: context.tenantName },
    user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions },
    contexts: [context],
  };
  await page.addInitScript(({ sessionKey, viewKey, session, context }) => {
    localStorage.setItem(sessionKey, JSON.stringify(session));
    localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(context));
    // A visão salva do mapa já na cidade dos dados (sem ela o mapa abre no país inteiro).
    localStorage.setItem(`${viewKey}.${context.tenantId}`, JSON.stringify({ lat: -23.43, lng: -51.93, z: 13 }));
  }, { sessionKey: authSessionStorageKey, viewKey: MAP_VIEW_MEMORY_KEY_PREFIX, session, context });
  const writes: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const headers = {
      "access-control-allow-origin": request.headers().origin ?? "*",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET, OPTIONS",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.method() !== "GET") {
      if (!pathname.endsWith("/operations/map/routes")) writes.push(`${request.method()} ${pathname}`);
      return route.fulfill({ status: 405, headers });
    }
    const json = (body: unknown) => route.fulfill({ headers, json: body });
    const path = pathname.replace("/api/v1", "");
    if (path === "/navigation/menu") {
      return json({ data: getMockNavigationMenu().data, metadata: {
        governedPaths: [], effectivePermissions: permissions, allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")),
      } });
    }
    if (path === "/field-locations/latest") {
      return json({ data: technicians.map(([userId, displayName, status, latitude, longitude]) => ({
        id: `loc-${userId}`, operatorUserId: userId, userId, displayName, status, latitude, longitude, capturedAt: now(),
      })) });
    }
    if (path === "/work-orders") return json(page100(orders));
    if (path === "/operations/dispatches") return json(page100([dispatch]));
    if (path === "/operations/dispatches/d-3") return json({ data: { ...dispatch, timeline: events } });
    if (path === "/operations/vehicle-assignments") return json({ items: vehicles });
    if (path.endsWith("/history")) return json({ items: [] });
    if (path === "/operations/vehicle-positions") return json({ enabled: false, items: [] });
    if (path.startsWith("/users")) return json({ items: technicians.map(([id, name]) => ({ id, name })), data: technicians.map(([id, name]) => ({ id, name })) });
    if (path === "/authority-removals") return json(page100([]));
    return route.fulfill({ status: 404, headers, json: { error: { code: "NOT_FOUND", reason: "not_found" } } });
  });
  return writes;
}

const box = (page: Page, id: string) => page.locator(`[data-box="${id}"]`);
async function shot(page: Page, name: string) {
  const viewport = page.viewportSize()!;
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${viewport.width}x${viewport.height}.png` });
}
async function dragBox(page: Page, id: string, dx: number, dy: number) {
  const head = (await box(page, id).locator(".opmap-box__head h2").boundingBox())!;
  await page.mouse.move(head.x + 4, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + 4 + dx, head.y + head.height / 2 + dy, { steps: 8 });
  await page.mouse.up();
}
function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

// Cada caixa de lista mostra tudo o que o contador diz: nenhuma linha fica escondida quando sobra altura.
async function expectCountedRowsReachable(page: Page) {
  for (const id of ["recebidas", "atendimento", "tecnicos", "veiculos"]) {
    const count = Number(await box(page, id).locator(".opmap-box__head .opmap-cnt").innerText());
    const rows = box(page, id).locator(".opmap-box__body li");
    await expect(rows).toHaveCount(count);
    const body = box(page, id).locator(".opmap-box__body");
    for (let index = 0; index < count; index += 1) await expect(rows.nth(index)).toBeInViewport({ ratio: 0.9 });
    expect(await body.evaluate((element) => element.scrollHeight - element.clientHeight), id).toBeLessThanOrEqual(1);
  }
}

// O aviso de chamado novo não cobre botão de caixa, da janela Despacho nem o zoom, e não encosta no selo da visão.
async function expectToastsClear(page: Page) {
  const toasts = page.locator(".operations-map-toast");
  await expect(toasts.first()).toBeVisible();
  const covered = await page.evaluate(() => {
    const rects = [...document.querySelectorAll(".operations-map-toast")].map((element) => element.getBoundingClientRect());
    return [...document.querySelectorAll('[data-box] button, .opmap-zoom button, .opmap-savenote')].filter((button) => {
      const b = button.getBoundingClientRect();
      return b.width > 0 && rects.some((a) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom);
    }).map((button) => button.getAttribute("aria-label") ?? button.textContent);
  });
  expect(covered).toEqual([]);
}

test("caixas do mapa: arrastar, recarregar e mapa parado", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const writes = await prepareMap(page);
  await page.goto("/operations/map");
  await expect(box(page, "recebidas").getByRole("button", { name: /OS-00014/ })).toBeVisible({ timeout: 25_000 });
  await expect(box(page, "tecnicos").getByText("Técnico Um")).toBeVisible();
  await expect(page.getByText("Carregando mapa operacional…")).toBeHidden({ timeout: 15_000 });
  await page.waitForTimeout(SHOTS ? 1_000 : 0);
  await shot(page, "01-mapa");

  const stage = page.locator(".opmap-stage__map");
  const stageBefore = await stage.boundingBox();
  const before = (await box(page, "recebidas").boundingBox())!;
  await dragBox(page, "recebidas", 260, 90);
  const moved = (await box(page, "recebidas").boundingBox())!;
  expect(moved.x - before.x).toBeGreaterThan(200);
  expect(await stage.boundingBox()).toEqual(stageBefore);
  await page.reload();
  await expect(box(page, "recebidas")).toBeVisible();
  const reloaded = (await box(page, "recebidas").boundingBox())!;
  expect(Math.abs(reloaded.x - moved.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(reloaded.y - moved.y)).toBeLessThanOrEqual(2);

  // Uma caixa jogada no canto inferior direito não cobre o zoom nem o centralizar.
  await dragBox(page, "recebidas", 2000, 2000);
  const zoom = page.locator(".opmap-zoom");
  await expect(zoom).toBeVisible();
  const zoomRect = (await zoom.boundingBox())!;
  expect(overlaps((await box(page, "recebidas").boundingBox())!, zoomRect)).toBe(false);
  expect(zoomRect.x + zoomRect.width).toBeGreaterThan(1440 - 80);
  await zoom.getByRole("button").first().click({ trial: true });
  await shot(page, "02-caixa-no-canto");
  await page.getByRole("button", { name: "Restaurar posições" }).click();
  expect(writes).toEqual([]);
});

test("janelas do mapa em paisagem, 1366×768 e 1440×900", async ({ page }) => {
  const writes = await prepareMap(page);
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/operations/map");

    await expect(box(page, "veiculos").getByRole("button", { name: /CCC3C33/ })).toBeVisible({ timeout: 25_000 });
    await expectCountedRowsReachable(page);
    await box(page, "recebidas").getByRole("button", { name: /OS-00014/ }).click();
    await expect(box(page, "despacho").getByRole("button", { name: /^Despachar$/ })).toBeVisible();
    await expectToastsClear(page);
    await shot(page, "03-despacho");

    const landscape = async (name: string) => {
      const dialog = page.locator('[role="dialog"]:not(.opmap-detail)').last();
      await expect(dialog).toBeVisible();
      const rect = (await dialog.boundingBox())!;
      expect(rect.width).toBeGreaterThan(rect.height);
      expect(rect.y + rect.height).toBeLessThanOrEqual(viewport.height);
      // Nenhuma caixa fica por cima da janela.
      expect(await dialog.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return [[0.1, 0.1], [0.9, 0.1], [0.5, 0.5], [0.1, 0.9], [0.9, 0.9]]
          .every(([fx, fy]) => element.contains(document.elementFromPoint(box.left + box.width * fx!, box.top + box.height * fy!)));
      })).toBe(true);
      await shot(page, name);
      await page.keyboard.press("Escape");
      // O detalhe de passagem do técnico volta com o foco; a conferência é da janela.
      await expect(page.locator('[role="dialog"]:not(.opmap-detail)')).toHaveCount(0);
    };
    await box(page, "despacho").getByRole("button", { name: /^Despachar$/ }).click();
    await landscape("04-confirmar");

    await box(page, "atendimento").getByRole("button", { name: /OS-00012/ }).click();
    await expect(box(page, "despacho").getByRole("button", { name: "Trocar técnico" })).toBeVisible();
    await shot(page, "05-acompanhamento");
    for (const [label, name] of [["Mudar situação", "06-situacao"], ["Trocar técnico", "07-trocar-tecnico"], ["Trocar viatura", "08-trocar-viatura"], ["Cancelar despacho", "09-cancelar"]] as const) {
      await box(page, "despacho").getByRole("button", { name: label }).click();
      await landscape(name);
    }

    await box(page, "tecnicos").getByRole("button", { name: "Abrir detalhes de Técnico Um" }).click();
    await landscape("10-ficha-tecnico");
    // O Despacho recolhe as caixas em que encosta; a barra ou o próprio cabeçalho reabre.
    await box(page, "veiculos").getByRole("button", { name: "Expandir Veículos" }).click();
    await box(page, "veiculos").getByRole("button", { name: /CCC3C33/ }).click();
    await landscape("11-ficha-veiculo");
  }
  expect(writes).toEqual([]);
});
