import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-PATIO-ETIQUETA-QR (F2) — "Imprimir QR Code" no detalhe expandido da lista de Processos e na ficha; folha com o QR e a
// placa (ou "S/PL nn"); impressão só por clique, com o QR desenhado; nada de impressão em erro; troca de organização fecha.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const bodyClasses = new Set<string>();
Object.assign(dom.doc.body, { classList: { add: (name: string) => bodyClasses.add(name), remove: (name: string) => bodyClasses.delete(name) } });
Object.assign(dom.win.location, { origin: "https://erp.example" });
const prints: string[] = [];
Object.assign(dom.win, { print: () => prints.push([...bodyClasses].join(" ")) });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { QrLabelPrintAction, QrVehicleLabelSheet, qrLabelUrl } = await import("../src/modules/patios/processes/qr-label/QrLabelPrintAction");
const { formatQrVehicleLabel } = await import("../src/modules/patios/processes/qr-label/format-qr-vehicle-label");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const PROCESS_ID = "b61a9f71-12b1-4109-9e8b-567c897fbe6d";
const CODE = "v1.codigo-opaco.assinatura";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const row = {
  id: PROCESS_ID, vehiclePlate: "abc1d23", vehicleChassis: null, vehicleBrand: "Fiat", vehicleModel: "Strada", vehicleColor: "Branca", vehicleTypeId: null,
  removalDocumentNumber: null, sealNumber: null, restrictionAlerts: [], legalRestrictions: [], vehicleUnidentified: false, yardId: "yard-1", profileId: "prof-1",
  branchId: null, branchName: null, uopId: null, uopName: null, status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: "2026-10-01T12:00:00.000Z",
  releasedAt: null, entryCount: 1, frozenAt: null, originAuthority: "Departamento de Trânsito", originAgentName: null, authorityCaseNumber: null,
  incidentReportNumber: null, legalBasis: null, serviceOrderId: null, custodySeqHead: 4, custodyHashHead: null, financialInstitutionId: null,
  financialInstitutionName: null, createdAt: "2026-10-01T12:00:00.000Z", updatedAt: "2026-10-01T12:00:00.000Z",
};

let labelRequests = 0;
let label: (count: number) => Response | Promise<Response> = () => json(200, { data: { code: CODE } });
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(String(input), "https://erp.example").pathname.replace(/^\/api\/v1/, "");
  if (path === `/impound-processes/${PROCESS_ID}/qr-label`) return label(++labelRequests);
  if (path === "/impound-processes") return json(200, { items: [row], pagination: { limit: 20, offset: 0, total: 1 } });
  if (path === `/impound-processes/${PROCESS_ID}`) return json(200, { data: row });
  if (path === "/yards" || path === "/vehicle-types") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
  return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
}) as typeof fetch;

const contextFor = (tenantId: string, permissions: readonly string[]) =>
  JSON.stringify({ tenantId, tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" });

async function mount(t: { after: (fn: () => Promise<void>) => void }, element: React.ReactElement, path = "/patios/processos", permissions: readonly string[] = ["impound:read"]) {
  dom.storage.clear();
  dom.intervals.length = 0;
  bodyClasses.clear();
  prints.length = 0;
  labelRequests = 0;
  label = () => json(200, { data: { code: CODE } });
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Operacao" as never], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", contextFor("org-a", permissions));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  });
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, element)))));
  });
  await settle();
  return container;
}

const action = (scope: MiniDomNode) => elements(scope, (el) => el.getAttribute("data-acao") === "imprimir-qr");
const printButton = () => elements(dom.doc.body, (el) => el.getAttribute("data-acao") === "imprimir-etiqueta")[0];
const sheets = () => elements(dom.doc.body, (el) => el.getAttribute("class") === "etiqueta-print");
const dialog = () => elements(dom.doc.body, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === "Etiqueta do veículo")[0];
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => {
    (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}
const alone = () => h(QrLabelPrintAction, { processId: PROCESS_ID, plate: null });

test("T-03 · lista: a ação fica no detalhe expandido, nunca na linha recolhida", async (t) => {
  const container = await mount(t, h(ProcessosPage));
  assert.equal(action(container).length, 0, "linha recolhida sem botão");
  await press(elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === PROCESS_ID)[0]);
  const [detail] = elements(container, (el) => el.getAttribute("data-detalhe-de") === PROCESS_ID);
  assert.equal(action(detail).length, 1);
  assert.equal(action(container).length, 1);
  await press(action(detail)[0]);
  assert.ok(dialog());
  assert.match(text(sheets()[0]), /^ABC1D23$/);
});

test("T-03 · ficha: a ação fica nas ações do processo", async (t) => {
  const container = await mount(t, h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })), `/patios/processos/${PROCESS_ID}`);
  const [actions] = elements(container, (el) => el.getAttribute("data-acoes") === "ficha");
  assert.ok(actions, "ações da ficha");
  assert.equal(action(actions).length, 1);
});

test("T-03 · sem impound:read a ação não existe (nem desabilitada)", async (t) => {
  const container = await mount(t, alone(), "/", ["impound:update"]);
  assert.equal(action(container).length, 0);
  assert.equal(labelRequests, 0);
});

test("T-04 · a folha leva só o QR e S/PL nn; imprimir só com o QR desenhado, por clique, e repetível", async (t) => {
  let respond: (response: Response) => void = () => undefined;
  const container = await mount(t, alone(), "/");
  label = () => new Promise<Response>((resolve) => (respond = resolve));
  await press(action(container)[0]);
  assert.match(text(dialog()), /Preparando a etiqueta/);
  assert.equal(printButton().hasAttribute("disabled"), true);
  assert.equal(sheets().length, 0);

  await act(async () => respond(json(200, { data: { code: CODE } })));
  await settle();
  assert.equal(printButton().hasAttribute("disabled"), false);
  assert.equal(prints.length, 0, "nunca imprime sozinha");
  assert.equal(sheets().length, 1, "uma folha");
  assert.equal(text(sheets()[0]), formatQrVehicleLabel(null, CODE));
  assert.doesNotMatch(serialize(dom.doc.body), new RegExp(PROCESS_ID));
  assert.equal(qrLabelUrl(CODE), `https://erp.example/patios/processos/qr/${CODE}`);

  const first = serialize(sheets()[0]);
  await press(printButton());
  assert.deepEqual(prints, ["etiqueta-printing"]);
  await act(async () => void dom.win.dispatchEvent({ type: "afterprint" }));
  assert.equal(bodyClasses.size, 0);
  await press(printButton());
  assert.equal(prints.length, 2);
  assert.equal(serialize(sheets()[0]), first, "mesma folha");
  assert.equal(labelRequests, 1);
});

test("CA-QR-13 · a folha passa ao QR o mesmo conteúdo lido no app de campo", () => {
  const { code, label } = JSON.parse(readFileSync(
    new URL("../../mobile/flutter_app/test/fixtures/field_vehicle_qr_label.json", import.meta.url),
    "utf8",
  )) as { code: string; label: string };
  const sheet = QrVehicleLabelSheet({ code, plate: "ABC1D23" });
  const [qr] = React.Children.toArray(sheet.props.children);
  assert.ok(React.isValidElement<{ value: string }>(qr));
  assert.equal(qr.props.value, label);
});

test("T-04 · erro não imprime: falha tenta de novo; 403 e 404 têm estado próprio", async (t) => {
  const container = await mount(t, alone(), "/");
  label = (count) => (count === 1 ? json(500, {}) : json(200, { data: { code: CODE } }));
  await press(action(container)[0]);
  assert.match(text(dialog()), /Não foi possível preparar a etiqueta/);
  assert.equal(printButton(), undefined);
  assert.equal(sheets().length, 0);
  assert.equal(prints.length, 0);
  await press(elements(dialog(), (el) => el.localName === "button" && text(el).trim() === "Tentar de novo")[0]);
  assert.equal(sheets().length, 1);

  for (const [status, expected] of [[403, /Acesso não permitido/], [404, /Processo não encontrado/]] as const) {
    await press(elements(dialog(), (el) => el.localName === "button" && text(el).trim() === "Fechar")[0]);
    assert.equal(dialog(), undefined);
    label = () => json(status, {});
    await press(action(container)[0]);
    assert.match(text(dialog()), expected);
    assert.equal(printButton(), undefined);
  }
  assert.equal(prints.length, 0);
});

test("T-04 · trocar de organização fecha a janela e descarta a resposta atrasada", async (t) => {
  let respond: (response: Response) => void = () => undefined;
  const container = await mount(t, alone(), "/");
  label = () => new Promise<Response>((resolve) => (respond = resolve));
  await press(action(container)[0]);
  await act(async () => {
    const newValue = contextFor("org-b", ["impound:read"]);
    dom.storage.set("erp-techsolutions.active-context", newValue);
    dom.win.dispatchEvent(Object.assign(new Event("storage"), { key: "erp-techsolutions.active-context", newValue }));
  });
  await settle();
  assert.equal(dialog(), undefined);
  await act(async () => respond(json(200, { data: { code: CODE } })));
  await settle();
  assert.equal(dialog(), undefined);
  assert.equal(sheets().length, 0);
});

test("T-QL-03 · a biblioteca de QR segue com versão fixa", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };
  assert.equal(manifest.dependencies["qrcode.react"], "4.2.0");
});
