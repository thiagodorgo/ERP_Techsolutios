import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-APP-PONTA-A-PONTA FP-5b — a fila "Chegou, aguardando recebimento" na lista de Processos REAL, com a rede dublada que
// fala o contrato da FP-5a (`queue=awaiting_receipt` e `delivery`). A hora da entrega nunca vira entrada nem diária.
process.env.VITE_USE_MOCKS = "false";
process.env.TZ = "America/Sao_Paulo";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
const { receiptSection } = await import("../src/modules/patios/processes/processes.list");
const { adaptProcessesResponse } = await import("../src/modules/patios/processes/processes.adapter");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const LABEL = "Chegou, aguardando recebimento";
const DRIVER_ID = "7d0f6f0e-1111-4111-8111-000000000001";
const row = (over: Record<string, unknown>) => ({
  vehicleBrand: "Fiat", vehicleModel: "Strada", vehicleColor: "Branca", restrictionAlerts: [], vehicleUnidentified: false, yardId: "yard-1",
  profileId: "prof-1", status: "IN_REMOVAL", statusLabel: "Em remoção", enteredAt: null, releasedAt: null, originAuthority: "Departamento de Trânsito",
  custodySeqHead: 1, createdAt: "2026-12-20T12:00:00.000Z", delivery: null, ...over,
});
// Hora da entrega em UTC de propósito: 23:30 do dia 26 em São Paulo é 02:30 do dia 27 em UTC.
const NAMED = row({ id: "proc-1", vehiclePlate: "ABC1D23", delivery: { deliveredAt: "2026-12-27T02:30:00.000Z", deliveredBy: DRIVER_ID, deliveredByName: "Guincheiro de Teste" } });
const UNNAMED = row({ id: "proc-2", vehiclePlate: "XYZ9K87", status: "RECEPTION", statusLabel: "Recepção", enteredAt: "2026-12-25T15:00:00.000Z", delivery: { deliveredAt: "2026-12-24T15:00:00.000Z", deliveredBy: DRIVER_ID, deliveredByName: null } });
const OTHER = row({ id: "proc-3", vehiclePlate: "JUD4A11", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: "2026-10-01T12:00:00.000Z" });

type Mode = "ok" | "empty" | "error" | "denied" | "pending";
let mode: Mode = "ok";
let queueRows: readonly unknown[] = [NAMED, UNNAMED];
const calls: URLSearchParams[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
  if (url.pathname === "/impound-processes") {
    const params = url.searchParams;
    calls.push(params);
    const inQueue = params.get("queue") === "awaiting_receipt";
    if (params.get("limit") === "1") return json(200, { items: [], pagination: { limit: 1, offset: 0, total: inQueue ? (mode === "empty" ? 0 : 2) : 9 } });
    if (inQueue && mode === "error") return json(503, { error: { code: "X", reason: "x", message: "x" } });
    if (inQueue && mode === "denied") return json(403, { error: { code: "X", reason: "x", message: "x" } });
    if (inQueue && mode === "pending") return new Promise<Response>(() => undefined);
    const rows = inQueue ? (mode === "empty" ? [] : queueRows) : [NAMED, UNNAMED, OTHER];
    return json(200, { items: rows, pagination: { limit: 25, offset: 0, total: rows.length } });
  }
  if (url.pathname === "/yards") return json(200, { items: [{ id: "yard-1", name: "Pátio Central", active: true, createdAt: "2026-01-01T00:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } });
  return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
}) as typeof fetch;

async function mount(permissions: readonly string[]) {
  dom.storage.clear();
  calls.length = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Operador Logistico"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/processos"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ProcessosPage)))))));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const byLabel = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const lines = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && el.hasAttribute("data-row-key"));
const headers = (root: MiniDomNode) => elements(root, (el) => el.localName === "th").map((el) => text(el).trim());
const links = (root: MiniDomNode) => elements(root, (el) => el.localName === "a").map((el) => [text(el).trim(), el.getAttribute("href")]);
const lastList = () => calls.filter((params) => params.get("limit") !== "1").at(-1)!;
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  await act(async () => (propsOf(el).onClick as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el }));
  await settle();
}
// Registrar a chegada usa `impound:transition`; continuar o recebimento usa `impound:receive`, como no servidor.
const ALL = ["impound:read", "impound:transition", "impound:receive", "impound:update"];

test("o cartão conta a fila do servidor, filtra a lista e o filtro sai com um clique", async () => {
  mode = "ok";
  const { container, unmount } = await mount(ALL);
  try {
    const card = byLabel(container, LABEL);
    assert.ok(card, "cartão da fila");
    const value = elements(card, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi__value"))[0]!;
    assert.equal(text(value).trim(), "2", "o número é o total da mesma consulta");
    assert.ok(!headers(container).includes("Entregue em"), "fora da fila a lista não muda");
    await press(card);
    assert.equal(lastList().get("queue"), "awaiting_receipt");
    assert.equal(byLabel(container, LABEL)!.getAttribute("aria-pressed"), "true");
    assert.match(text(container), /Filtro: Chegou, aguardando recebimento/);
    assert.deepEqual(lines(container).map((el) => el.getAttribute("data-row-key")), ["proc-1", "proc-2"]);
    await press(byLabel(container, "Limpar o filtro"));
    assert.equal(lastList().get("queue"), null);
    assert.equal(lines(container).length, 3);
  } finally {
    await unmount();
  }
});

test("a linha diz quando e quem entregou, sem identificador técnico, e a entrega nunca aparece como entrada", async () => {
  mode = "ok";
  const { container, unmount } = await mount(ALL);
  try {
    const before = headers(container);
    const entryAt = before.indexOf("Entrada");
    const daysAt = before.indexOf("Dias");
    const cells = elements(lines(container)[0]!, (el) => el.localName === "td").map((el) => text(el).trim());
    assert.equal(cells[entryAt], "—", "entregue e sem chegada registrada: sem data de entrada");
    assert.equal(cells[daysAt], "—", "entregue e sem chegada registrada: nenhum dia contado");
    await press(byLabel(container, LABEL));
    const now = headers(container);
    assert.ok(now.includes("Entregue em") && now.includes("Entregue por"));
    assert.ok(!now.includes("Entrada") && !now.includes("Dias"), "a data da entrega não divide a linha com a da entrada");
    const [first, second] = lines(container).map((line) => text(line));
    assert.match(first!, /26\/12\/2026,? 23:30/, "hora local, não a do servidor");
    assert.match(first!, /Guincheiro de Teste/);
    assert.match(second!, /não registrado/i);
    assert.ok(!text(container).includes(DRIVER_ID), "o identificador do usuário nunca aparece");
  } finally {
    await unmount();
  }
});

test("o detalhe leva ao ato de receber que já existe na ficha, só para quem pode", async () => {
  mode = "ok";
  const allowed = await mount(ALL);
  try {
    await press(byLabel(allowed.container, LABEL));
    await press(lines(allowed.container)[0]);
    const detail = elements(allowed.container, (el) => el.getAttribute("data-detalhe-de") === "proc-1")[0]!;
    assert.ok(links(detail).some(([label, href]) => label === "Registrar chegada ao pátio" && href === "/patios/processos/proc-1?acao=receber"));
    assert.match(text(detail), /Entregue por[^]*Guincheiro de Teste/);
    assert.match(text(detail), /Entrada[^]*?Não informada/);
    assert.match(text(detail), /só começam quando o pátio registra a chegada/);
    await press(lines(allowed.container)[1]);
    const second = elements(allowed.container, (el) => el.getAttribute("data-detalhe-de") === "proc-2")[0]!;
    assert.ok(links(second).some(([label]) => label === "Continuar o recebimento"));
    assert.doesNotMatch(text(second), /só começam quando/);
  } finally {
    await allowed.unmount();
  }
  // Cada ato pede a chave dele: com uma só, o atalho do outro não aparece.
  for (const [permission, arrival, reception] of [["impound:transition", true, false], ["impound:receive", false, true]] as const) {
    const partial = await mount(["impound:read", permission]);
    try {
      await press(byLabel(partial.container, LABEL));
      for (const [index, label, expected] of [[0, "Registrar chegada ao pátio", arrival], [1, "Continuar o recebimento", reception]] as const) {
        await press(lines(partial.container)[index]);
        assert.equal(links(partial.container).some(([text]) => text === label), expected, `${permission}: ${label}`);
      }
    } finally {
      await partial.unmount();
    }
  }
  const reader = await mount(["impound:read"]);
  try {
    await press(byLabel(reader.container, LABEL));
    await press(lines(reader.container)[0]);
    assert.ok(!links(reader.container).some(([, href]) => href?.includes("acao=receber")), "sem a permissão, o atalho não aparece");
  } finally {
    await reader.unmount();
  }
});

test("a pendência registrada aparece no detalhe da fila, sem inventar nome nem criar ação", async () => {
  mode = "ok";
  const pending = (reason: string, actorName: string | null) => ({ reason, actorName, recordedAt: "2026-12-27T02:45:00.000Z" });
  queueRows = [
    { ...NAMED, receptionPending: pending("Falta a chave do veículo", "Recebedora de Teste") },
    { ...UNNAMED, receptionPending: pending("Documento de remoção ilegível", null) },
    row({ id: "proc-4", vehiclePlate: "SEM0P00", delivery: NAMED.delivery, receptionPending: null }),
    row({ id: "proc-5", vehiclePlate: "AUS0E11", delivery: NAMED.delivery }),
  ];
  const { container, unmount } = await mount(ALL);
  try {
    await press(byLabel(container, LABEL));
    const open = async (index: number, id: string) => {
      await press(lines(container)[index]);
      return elements(container, (el) => el.getAttribute("data-detalhe-de") === id)[0]!;
    };
    const named = await open(0, "proc-1");
    assert.match(text(named), /Pendência[^]*?Falta a chave do veículo/);
    assert.match(text(named), /Registrada por[^]*?Recebedora de Teste/);
    assert.match(text(named), /Registrada em[^]*?26\/12\/2026,? 23:45/);
    assert.ok(links(named).some(([label]) => label === "Registrar chegada ao pátio"), "a pendência não bloqueia o recebimento");
    const unnamed = await open(1, "proc-2");
    assert.match(text(unnamed), /Pendência[^]*?Documento de remoção ilegível/);
    assert.match(text(unnamed), /Registrada em[^]*?26\/12\/2026,? 23:45/);
    assert.doesNotMatch(text(unnamed), /Registrada por/);
    assert.ok(links(unnamed).some(([label]) => label === "Continuar o recebimento"));
    // O único botão do detalhe é o da etiqueta do veículo (B-PATIO-ETIQUETA-QR); a pendência não cria nenhum.
    assert.deepEqual(elements(unnamed, (el) => el.localName === "button").map((el) => text(el).trim()), ["Imprimir QR Code"], "nenhum botão novo");
    for (const [index, id] of [[2, "proc-4"], [3, "proc-5"]] as const) {
      assert.doesNotMatch(text(await open(index, id)), /Pendência|Registrada (por|em)/, id);
    }
  } finally {
    queueRows = [NAMED, UNNAMED];
    await unmount();
  }
});

test("estados da fila: carregando, vazia, erro e sem acesso", async () => {
  for (const [state, expected] of [
    ["empty", /Nenhum veículo aguardando recebimento/],
    ["error", /Não foi possível carregar os processos/],
    ["denied", /Acesso não permitido/],
  ] as const) {
    mode = state;
    const { container, unmount } = await mount(ALL);
    try {
      await press(byLabel(container, LABEL));
      assert.match(text(container), expected, state);
      assert.equal(lines(container).length, 0, `${state}: nenhuma linha inventada`);
    } finally {
      await unmount();
    }
  }
  mode = "pending";
  const { container, unmount } = await mount(ALL);
  try {
    await press(byLabel(container, LABEL));
    assert.equal(lines(container).length, 0, "carregando: as linhas de fora da fila não ficam sob o filtro novo");
    assert.doesNotMatch(text(container), /Nenhum veículo aguardando recebimento/, "carregando não é vazio");
  } finally {
    await unmount();
    mode = "ok";
  }
});

test("ficha: o atalho abre a seção certa", () => {
  assert.equal(receiptSection("IN_REMOVAL"), "custodia");
  assert.equal(receiptSection("RECEPTION"), "vistoria");
  assert.equal(receiptSection("ACTIVE_CUSTODY"), null);
});
