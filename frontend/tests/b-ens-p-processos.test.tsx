import assert from "node:assert/strict";
import test, { after } from "node:test";

import { fixtureMenuMetadata } from "./helpers/fixture-menu";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// A lista de processos com perfil de pátio: nomes que vêm na própria lista, sem consulta recusada.
process.env.VITE_USE_MOCKS = "false";
process.env.TZ = "America/Sao_Paulo";

const dom = installMiniDom();
Object.assign(globalThis, { requestAnimationFrame: () => 0, cancelAnimationFrame: () => undefined });
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const YARD = "11111111-1111-4111-8111-000000000001";
const TYPE = "22222222-2222-4222-8222-000000000001";
const manual = {
  id: "proc-1", vehiclePlate: "ABC1D23", vehicleBrand: "Fiat", vehicleModel: "Strada", vehicleColor: "Branca", restrictionAlerts: [], vehicleUnidentified: false,
  yardId: YARD, yardName: "Pátio Norte", vehicleTypeId: TYPE, vehicleTypeName: "Caminhonete", profileId: "prof-1", status: "IN_REMOVAL", statusLabel: "Em remoção",
  enteredAt: null, declaredEnteredAt: "2027-01-02T12:30:00.000Z", releasedAt: null, originAuthority: "Departamento de Trânsito", custodySeqHead: 1, createdAt: "2027-01-02T12:30:00.000Z", delivery: null,
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const LIST = "/patios/processos";
const READS = ["impound:read"];

async function onList(permissions: readonly string[], run: (view: { root: MiniDomNode; calls: string[] }) => Promise<void>) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://x").pathname.replace("/api/v1", "");
    calls.push(path);
    if (path === "/navigation/menu") {
      const item = { id: "patios.processes", label: "Processos", path: LIST, icon: "FileStack", group: "patios", order: 1, status: "implemented", requiredPermissions: ["impound:read"], requiredModules: ["patios"] };
      return json(200, { data: [item], metadata: { ...fixtureMenuMetadata(), governedPaths: [] } });
    }
    if (path === "/me/preferences") return json(200, { data: { listColumns: {} } });
    if (path === "/impound-processes") return json(200, { items: [manual], pagination: { limit: 25, offset: 0, total: 1 } });
    if (path === "/impound-processes/entry-options" && permissions.includes("impound:create")) {
      return json(200, { data: { yards: [{ id: YARD, name: "Pátio Norte" }], profiles: [], vehicleTypes: [{ id: TYPE, name: "Caminhonete" }] } });
    }
    return json(403, { error: { code: "FORBIDDEN", reason: "forbidden", message: "recusado" } });
  }) as typeof fetch;
  dom.storage.clear();
  const context = { tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" };
  setStoredAuthSession({ ...mockSession, tenant: { id: context.tenantId, name: context.tenantName }, user: { ...mockSession.user, roles: ["manager"], permissions: [...permissions] }, contexts: [context] } as never);
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify(context));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [LIST] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ProcessosPage)))))));
  await settle();
  try {
    await run({ root: container, calls });
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
}

const row = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && el.hasAttribute("data-row-key"))[0]!;
const choices = (root: MiniDomNode, label: string) => {
  const field = elements(root, (el) => el.localName === "label" && text(el).startsWith(label))[0];
  assert.ok(field, `filtro ${label}`);
  return elements(field, (el) => el.localName === "option").map((el) => text(el));
};
async function open(target: MiniDomElement) {
  await act(async () => (propsOf(target).onClick as (event: unknown) => void)({ button: 0, preventDefault() {}, stopPropagation() {}, target, currentTarget: target }));
  await settle();
}

test("P1: sem ler os cadastros, a linha e os filtros mostram o nome do pátio e do tipo, e nada é pedido à toa", async () => {
  await onList(READS, async ({ root, calls }) => {
    assert.match(text(row(root)), /Pátio Norte/);
    assert.deepEqual(choices(root, "Pátio"), ["Todos os pátios", "Pátio Norte"]);
    assert.deepEqual(choices(root, "Tipo de veículo"), ["Todos os tipos", "Caminhonete"]);
    assert.deepEqual(calls.filter((path) => ["/yards", "/vehicle-types", "/impound-processes/entry-options"].includes(path)), []);
    await open(row(root));
    assert.match(text(root), /Branca · Caminhonete/, "o tipo no detalhe da linha");
  });
});

test("P1: quem abre processo usa as opções da abertura", async () => {
  await onList([...READS, "impound:create"], async ({ root, calls }) => {
assert.ok(calls.includes("/impound-processes/entry-options"));
    assert.ok(!calls.includes("/yards") && !calls.includes("/vehicle-types"));
    assert.deepEqual(choices(root, "Pátio"), ["Todos os pátios", "Pátio Norte"]);
  });
});

test("P6 e P7: o processo aberto à mão mostra a entrada informada e leva a registrar a chegada", async () => {
  await onList([...READS, "impound:transition"], async ({ root }) => {
    assert.match(text(row(root)), /Informada: 02\/01 09:30, confirma na chegada/);
    await open(row(root));
    const arrival = elements(root, (el) => el.localName === "a" && text(el).trim() === "Registrar chegada ao pátio");
    assert.equal(arrival.length, 1);
    assert.equal(arrival[0]!.getAttribute("href"), "/patios/processos/proc-1?acao=receber");
  });
  await onList(READS, async ({ root }) => {
    await open(row(root));
    assert.doesNotMatch(text(root), /Registrar chegada ao pátio/, "sem a permissão, sem o botão");
  });
});
