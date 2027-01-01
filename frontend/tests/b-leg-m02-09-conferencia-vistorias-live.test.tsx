import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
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
const { ConferenciaVistoriasPage } = await import("../src/modules/patios/inspection-review/pages/ConferenciaVistoriasPage");
const { FILTER_LABEL } = await import("../src/modules/patios/inspection-review/inspection-review.logic");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  await act(async () => {});
};

const SETS = [
  ["FRONT", "Frente"],
  ["REAR", "Traseira"],
  ["LEFT", "Lateral esquerda"],
  ["RIGHT", "Lateral direita"],
  ["ROOF", "Teto"],
  ["DASH_PANEL", "Painel"],
  ["ENGINE", "Motor"],
  ["CHASSIS_ID", "Chassi"],
  ["ODOMETER", "Hodômetro"],
  ["INNER_OBJECTS", "Objetos internos"],
  ["DAMAGES", "Avarias"],
].map(([code, label]) => ({ code, label }));

const YARD_NORTH = "00000000-0000-4000-8000-0000000000a1";
const YARD_SOUTH = "00000000-0000-4000-8000-0000000000a2";

// `entry`: "none" = nenhuma foto de entrada (é o que o indicador V1 conta: servidor `entryPhotos.stored === 0`,
// src/modules/impound/impound.inspection-review.ts); "rear" = 10 de 11 (falta a traseira: conta em Vistoria incompleta,
// NÃO no indicador V1); "full" = 11 de 11.
function row(index: number, yardId: string, yardName: string, entry: "none" | "rear" | "full") {
  const missing = entry === "none" ? SETS : entry === "rear" ? [SETS[1]] : [];
  const present = SETS.filter((set) => !missing.includes(set));
  const missingRear = entry !== "full";
  return {
    id: `00000000-0000-4000-8000-${String(1000 + index).padStart(12, "0")}`,
    vehiclePlate: `TST${index}A${10 + index}`,
    vehicleUnidentified: false,
    vehicleBrand: "Marca Teste",
    vehicleModel: "Modelo Teste",
    vehicleColor: "Cinza",
    vehicleTypeName: "Automóvel",
    yardId,
    yardName,
    status: "ACTIVE_CUSTODY",
    statusLabel: "Em custódia",
    enteredAt: "2026-11-30T12:00:00.000Z",
    removalDocumentNumber: `TRV-${1000 + index}`,
    hasRemovalDocument: true,
    entryPhotos: { stored: entry === "none" ? 0 : present.length, required: SETS.length, present: present.length, missingSets: missing, presentSets: present },
    exitPhotos: { stored: 0 },
    inspectionState: missingRear ? "pending" : "complete",
    inspectionStateLabel: missingRear ? "Vistoria incompleta" : "Vistoria completa",
    intakeComplete: !missingRear,
    complete: !missingRear,
  };
}

const RESPONSE = {
  items: [
    row(0, YARD_NORTH, "Pátio Norte", "none"),
    row(1, YARD_NORTH, "Pátio Norte", "rear"),
    row(2, YARD_NORTH, "Pátio Norte", "full"),
    row(3, YARD_SOUTH, "Pátio Sul", "full"),
  ],
  pagination: { limit: 25, offset: 0, total: 4 },
  filter: "all",
  summary: { total: 4, withoutEntryPhotos: 1, inspectionIncomplete: 2, withoutRemovalDocument: 0, complete: 2 },
  byYard: [
    { yardId: YARD_NORTH, yardName: "Pátio Norte", total: 3, complete: 1 },
    { yardId: YARD_SOUTH, yardName: "Pátio Sul", total: 1, complete: 1 },
  ],
  truncated: false,
  generatedAt: "2026-12-04T12:00:00.000Z",
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let reviewReply: () => Response = () => json(200, RESPONSE);

globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/impound-inspection-review")) return reviewReply();
  return json(599, { error: { code: "SEM_ROTA", reason: "sem_rota", message: url } });
}) as typeof fetch;

const PERMISSIONS = ["impound:read", "impound:inspect"];
const CONTEXT = {
  tenantId: "org-conferencia-live",
  tenantName: "Organização Sintética",
  tenantStatus: "active",
  branchId: "fil-01",
  branchName: "Matriz",
  role: "Gestor Operacional",
  permissions: PERMISSIONS,
  enabledModules: ["patios"],
  scope: "tenant",
};

async function mountPage(reply: () => Response = () => json(200, RESPONSE)) {
  reviewReply = reply;
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, PERMISSIONS);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(CONTEXT));
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/patios/conferencia-vistorias"] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ConferenciaVistoriasPage)))) as never) as never,
    );
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const kpiByLabel = (root: MiniDomElement, label: string) =>
  elements(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const headerCells = (root: MiniDomElement) => elements(root, (el) => el.localName === "th").map((el) => text(el));
const searchInput = (root: MiniDomElement) => elements(root, (el) => el.localName === "input")[0];

test("V1: o indicador diz o que conta — veículos com NENHUMA foto de entrada (o incompleto fica em Vistoria incompleta)", async () => {
  const { container, unmount } = await mountPage();
  const card = kpiByLabel(container, "Nenhuma foto de entrada");
  assert.ok(card, "o indicador clicável se chama Nenhuma foto de entrada");
  assert.match(text(card), /^1Nenhuma foto de entradade 4 veículos em pátio$/, "valor, rótulo e subtítulo do indicador");
  assert.doesNotMatch(text(container), /Faltam fotos de entrada|falta foto em conjunto obrigatório/, "o rótulo não descreve o conjunto incompleto, que o número não conta");
  assert.doesNotMatch(text(container), /Sem foto de entrada/, "o rótulo antigo saiu");
  assert.equal(FILTER_LABEL.without_entry_photos, "Nenhuma foto de entrada", "o chip do filtro usa o mesmo rótulo");
  await act(async () => {
    (propsOf(card).onClick as (event?: unknown) => void)({ target: card });
  });
  await settle();
  assert.match(text(container), /Filtro: Nenhuma foto de entrada/);
  await unmount();
});

test("V3: Documento por extenso, busca só na barra lateral e resultado abre o detalhe", async () => {
  const { container, unmount } = await mountPage();
  try {
    const headers = headerCells(container);
    assert.ok(headers.includes("Documento"), `cabeçalho por extenso entre ${JSON.stringify(headers)}`);
    assert.ok(!headers.some((header) => /\bDoc(to)?\./.test(header)), "nenhuma abreviação no cabeçalho");
    assert.equal(searchInput(container), undefined, "a busca fica só na barra lateral");
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const found = await findPaletteItems("ABC");
    assert.ok(found.length > 0, "a busca lateral consulta os veículos");
    await act(async () => { found[0]!.open(); });
    await settle();
    assert.ok(elements(container, (el) => (el.getAttribute("class") ?? "").includes("pat-ab-detail-row")).length > 0, "o resultado abre o detalhe");
  } finally { await unmount(); }
});

test("V2: o valor por pátio usa a fonte do sistema com algarismos tabulares, não a monoespaçada", async () => {
  const { container, unmount } = await mountPage();
  const screen = elements(container, (el) => el.getAttribute("data-screen") === "conferencia-vistorias")[0];
  assert.ok(screen, "a tela marca o data-screen que o CSS usa para o recorte");
  const values = elements(screen, (el) => el.localName === "span" && (el.getAttribute("class") ?? "").includes("ui-proportion-bars__value"));
  assert.deepEqual(values.map((el) => text(el)), ["1 de 3 (33%)", "1 de 1 (100%)"]);
  await unmount();

  const css = readFileSync(fileURLToPath(new URL("../src/styles/app.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const applicable = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({ selector: selector.trim(), body }))
    .filter((rule) => rule.selector.includes(".ui-proportion-bars__value") && !rule.selector.includes("--list"))
    .filter((rule) => !rule.selector.includes("[data-screen=") || rule.selector.includes('[data-screen="conferencia-vistorias"]'));
  const withFont = applicable.filter((rule) => /font-family\s*:/.test(rule.body));
  const winner = withFont[withFont.length - 1];
  assert.ok(winner, "há regra de fonte para o valor do cartão");
  assert.match(winner.body, /font-family\s*:\s*var\(--font-sans\)/, "a fonte do sistema vence a monoespaçada nesta tela");
  assert.ok(winner.selector.includes('[data-screen="conferencia-vistorias"]'), "o recorte é desta tela: as outras telas seguem como estavam");
  assert.ok(applicable.some((rule) => /font-variant-numeric\s*:\s*tabular-nums/.test(rule.body)), "algarismos tabulares no valor");
});

const statePanels = (root: MiniDomElement, state: string) => elements(root, (el) => el.getAttribute("data-state") === state);
const retryButton = (root: MiniDomElement) => elements(root, (el) => el.localName === "button" && text(el) === "Tentar novamente")[0];
const failure = (status: number) => json(status, { error: { code: "INSPECTION_UNAVAILABLE", reason: "inspection_unavailable", message: "Resposta sintética" } });

test("P-734-E1: resposta vazia renderiza o estado vazio sem tabela ou veículos inventados", async () => {
  const { container, unmount } = await mountPage(() => json(200, {
    ...RESPONSE, items: [], byYard: [], pagination: { ...RESPONSE.pagination, total: 0 },
    summary: { total: 0, withoutEntryPhotos: 0, inspectionIncomplete: 0, withoutRemovalDocument: 0, complete: 0 },
  }));
  try {
    assert.equal(statePanels(container, "empty").length, 1);
    assert.match(text(statePanels(container, "empty")[0]), /Nenhum veículo em pátio/);
    assert.equal(elements(container, (el) => el.localName === "table").length, 0);
    assert.doesNotMatch(text(container), /TST0A10/);
  } finally { await unmount(); }
});

test("P-734-E2: erro inicial renderiza erro e tentar novamente recupera a lista real", async () => {
  const { container, unmount } = await mountPage(() => failure(500));
  try {
    assert.equal(statePanels(container, "error").length, 1);
    assert.match(text(container), /Não foi possível carregar a conferência/);
    assert.equal(elements(container, (el) => el.localName === "table").length, 0);
    const retry = retryButton(container);
    assert.ok(retry);
    reviewReply = () => json(200, RESPONSE);
    await act(async () => { (propsOf(retry).onClick as () => void)(); });
    await settle();
    assert.equal(statePanels(container, "error").length, 0);
    assert.match(text(container), /TST0A10/);
  } finally { await unmount(); }
});

test("P-734-E3: 403 renderiza acesso não permitido sem exibir a tabela", async () => {
  const { container, unmount } = await mountPage(() => failure(403));
  try {
    assert.equal(statePanels(container, "forbidden").length, 1);
    assert.match(text(container), /Acesso não permitido/);
    assert.equal(elements(container, (el) => el.localName === "table").length, 0);
    assert.doesNotMatch(text(container), /TST0A10/);
  } finally { await unmount(); }
});

test("P-734-E4: falha no segundo plano mantém veículos e avisa desatualização até recuperar", async () => {
  const { container, unmount } = await mountPage();
  try {
    assert.match(text(container), /TST0A10/);
    const tick = dom.intervals.find((interval) => interval.ms === 30_000 && interval.fn)?.fn;
    assert.ok(tick, "a atualização automática foi registrada");
    reviewReply = () => failure(500);
    await act(async () => { tick(); });
    await settle();
    assert.equal(statePanels(container, "stale").length, 1);
    assert.match(text(container), /Dados desatualizados/);
    assert.match(text(container), /TST0A10/);
    assert.equal(statePanels(container, "error").length, 0);
    const retry = retryButton(container);
    assert.ok(retry);
    reviewReply = () => json(200, RESPONSE);
    await act(async () => { (propsOf(retry).onClick as () => void)(); });
    await settle();
    assert.equal(statePanels(container, "stale").length, 0);
    assert.match(text(container), /TST0A10/);
  } finally { await unmount(); }
});
