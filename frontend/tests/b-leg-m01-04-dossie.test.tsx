import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { abrirTodas } from "./helpers/abrir-todas";
import { fixtureMenuResponse } from "./helpers/fixture-menu";

// B-LEG-M01-04 (fatia 04b) — a Ficha do processo REAL (contêiner + vistas A/B/C) com a rede dublada no contrato do
// servidor (`legalRestrictions`, `operationalProfile`, `requiredSets`/`complete` da vistoria, `checks` da liberação).
// Prova T-14, T-34 e a parte da Ficha do T-33 (plano `plano-B-LEG-M01-04.md`, checklist da 04b e EMENDA 04b-M).
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-ficha";
const PROCESS_ID = "proc-ficha-1";
const PERMISSIONS = ["impound:read", "impound:update", "impound:allocate", "yard:read"];
const CASE_NUMBER = "0001234-56.2026.8.26.0100";

const restriction = (over: Record<string, unknown>) => ({
  id: "lr-1",
  processId: PROCESS_ID,
  type: "RENAJUD",
  typeLabel: "Renajud",
  reason: "Restrição judicial de transferência",
  origin: "MANUAL",
  originLabel: "Registro manual",
  validFrom: "2026-10-02T12:00:00.000Z",
  validTo: null,
  caseNumber: CASE_NUMBER,
  legacyBlockCode: null,
  closureReason: null,
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-10-02T12:00:00.000Z",
  updatedAt: "2026-10-02T12:00:00.000Z",
  ...over,
});

const RESTRICTIONS = [
  restriction({}),
  restriction({ id: "lr-2", type: "FINANCING", typeLabel: "Financiamento", reason: "Contrato quitado", origin: "OFFICIAL_DOCUMENT", originLabel: "Documento oficial", validTo: "2026-11-01T12:00:00.000Z", caseNumber: null }),
];

function detail(over: Record<string, unknown> = {}) {
  return {
    id: PROCESS_ID,
    vehiclePlate: "ABC1D23",
    vehicleChassis: "9BWZZZ377VT004251",
    vehicleRenavam: null,
    vehicleBrand: "Fiat",
    vehicleModel: "Strada",
    vehicleColor: "Branca",
    vehicleYear: 2022,
    vehicleTypeId: null,
    removalDocumentNumber: "RD-2026-0042",
    sealNumber: "LAC-0042",
    restrictionAlerts: [],
    vehicleUnidentified: false,
    unidentifiedReason: null,
    yardId: null,
    profileId: "prof-1",
    branchId: null,
    branchName: null,
    uopId: null,
    uopName: null,
    status: "ACTIVE_CUSTODY",
    statusLabel: "Custódia ativa",
    enteredAt: "2026-10-01T12:00:00.000Z",
    frozenAt: null,
    originAuthority: "Departamento de Trânsito",
    originAgentName: null,
    authorityCaseNumber: null,
    incidentReportNumber: null,
    legalBasis: null,
    serviceOrderId: null,
    custodySeqHead: 7,
    custodyHashHead: null,
    financialInstitutionId: null,
    financialInstitutionName: null,
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-01T12:00:00.000Z",
    legalRestrictions: RESTRICTIONS,
    operationalProfile: { removalKm: "18.400", removalPlatformType: "Plataforma leve", declaredVehicleValue: null, updatedAt: "2026-10-01T12:00:00.000Z" },
    ...over,
  };
}

const INSPECTION = {
  inspection: { id: "insp-1", processId: PROCESS_ID, inspectedAt: "2026-10-01T13:00:00.000Z", signatureStatus: "SIGNED" },
  photos: [],
  requiredSets: ["FRENTE", "TRASEIRA", "LATERAL_ESQUERDA", "LATERAL_DIREITA"],
  complete: false,
  stages: [],
  positions: [],
};

const RELEASE = {
  data: { id: "rel-1", processId: PROCESS_ID, kind: "OWNER", status: "IN_PROGRESS" },
  checks: [
    { id: "chk-1", code: "DOC_VEHICLE", label: "Documento do veículo conferido", required: true, satisfied: false },
    { id: "chk-2", code: "DEBTS_PAID", label: "Débitos quitados", required: true, satisfied: true },
  ],
};

type Net = {
  detailStatus: number;
  detailBody: () => unknown;
  release: "open" | "missing";
  documents: number;
  inspectionMissing?: boolean;
  occupancyStatus?: number;
  /** Segura a resposta do detalhe até ser solta (para ver o estado de carregamento). */
  gate: Promise<void> | null;
};
const net: Net = { detailStatus: 200, detailBody: () => detail(), release: "missing", documents: 2, gate: null };
const calls: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = () => json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const navigation = fixtureMenuResponse(input);
    if (navigation) return navigation;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push(url);
    const path = new URL(`http://x${url}`).pathname;
    const base = `/impound-processes/${PROCESS_ID}`;
    if (path === base) {
      if (net.gate) await net.gate;
      if (net.detailStatus !== 200) return json(net.detailStatus, { error: { code: "X", reason: net.detailStatus === 403 ? "forbidden" : "internal_error", message: "x" } });
      return json(200, { data: net.detailBody() });
    }
    if (path === `${base}/events`) return json(200, { items: [] });
    if (path === `${base}/verify`) return json(200, { data: { processId: PROCESS_ID, valid: true, eventCount: 7, headHash: "a".repeat(64), brokenAt: null, checkedAt: "2026-10-01T12:00:00.000Z" } });
    if (path === `${base}/inspection`) return net.inspectionMissing ? notFound() : json(200, { data: INSPECTION });
    if (path === `${base}/received-documents`) {
      return json(200, { items: Array.from({ length: net.documents }, (_, index) => ({ id: `doc-${index}`, processId: PROCESS_ID, description: `Ofício ${index + 1}`, receivedOn: "2026-10-05", responseState: "NONE", createdAt: "2026-10-05T12:00:00.000Z", voided: false })) });
    }
    if (path === `${base}/release`) return net.release === "open" ? json(200, RELEASE) : json(404, { error: { code: "NOT_FOUND", reason: "release_not_found", message: "x" } });
    if (path === `${base}/custody-history`) return json(200, { items: [] });
    if (path === `${base}/checklist-runs`) return json(200, { items: [] });
    if (path === `${base}/charge-comments`) return json(200, { items: [] });
    if (path === `${base}/notifications`) return json(200, { items: [] });
    if (path === "/yards/patio-1/occupancy") return net.occupancyStatus === 503
      ? json(503, { error: { reason: "unavailable" } })
      : json(200, { data: { summary: {}, items: [{ id: "vaga-1", areaId: "area-1", code: "A01", status: "OCCUPIED", currentProcessId: PROCESS_ID }] } });
    if (path === "/vehicle-types" || path === "/yards") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    return notFound();
  }) as typeof fetch;
}

function seed(permissions: readonly string[] = PERMISSIONS, backendRole?: string) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, ...(backendRole ? { tenant: { id: TENANT_ID, name: "Organização de Teste" } } : {}), user: { ...mockSession.user, permissions: [...permissions], ...(backendRole ? { backendRoles: [backendRole], roles: ["Financeiro" as const] } : {}) } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

async function mount(options: { readonly permissions?: readonly string[]; readonly backendRole?: string; readonly settleAfter?: boolean; readonly closed?: boolean; readonly entry?: { pathname: string; hash: string; state: unknown } } = {}) {
  seed(options.permissions, options.backendRole);
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [options.entry ?? `/patios/processos/${PROCESS_ID}`] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })))))),
    );
  });
  if (options.settleAfter !== false) await settle();
  if (options.settleAfter !== false && !options.closed && (await abrirTodas(container, act))) await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

test("T-47-UI: os dois perfis Financeiro leem a ficha sem botões de alteração do processo", async () => {
  const { resolvePermissionsForRoles } = await import("../../src/modules/core-saas/permissions/catalog");
  for (const role of ["finance", "legacy_finance"] as const) {
    resetNet();
    const view = await mount({ permissions: resolvePermissionsForRoles([role]), backendRole: role });
    try {
      assert.match(text(view.container), /ABC1D23/, `${role} abre a ficha real`);
      const buttons = elements(view.container, (el) => el.localName === "button").map((el) => text(el).trim());
      for (const forbidden of ["Corrigir dados", "Mover vaga", "Alocar vaga", "Liberar vaga", "Registrar encargo", "Registrar pessoa", "Receber veículo", "Anular processo", "Quitar", "Registrar saída"]) {
        assert.equal(buttons.some((label) => label.includes(forbidden)), false, `${role}: ${forbidden}`);
      }
    } finally {
      await view.unmount();
    }
  }
  resetNet();
});

const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const byData = (container: MiniDomNode, name: string, value: string) => elements(container, (el) => el.getAttribute(name) === value)[0];
const kpi = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const kpiValue = (el: MiniDomElement | undefined) => (el ? text(elements(el, (node) => (node.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi__value"))[0] ?? el).trim() : "");

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}


function resetNet() {
  net.detailStatus = 200;
  net.detailBody = () => detail();
  net.release = "missing";
  net.documents = 2;
  net.gate = null;
  net.inspectionMissing = false;
  net.occupancyStatus = 200;
}

test("T-14 Ficha: restrições com fonte/data, caseNumber só autorizado, estados loading/empty/error/403/stale", async () => {
  resetNet();
  // loading: antes de a resposta chegar, o esqueleto (nenhum dado inventado). A resposta do detalhe fica segura.
  let release: () => void = () => undefined;
  net.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const loading = await mount({ settleAfter: false });
  try {
    assert.ok(elements(loading.container, (el) => el.getAttribute("aria-busy") === "true" || (el.getAttribute("class") ?? "").includes("skeleton")).length > 0, "loading");
    assert.doesNotMatch(text(loading.container), /Renajud/);
  } finally {
    release();
    net.gate = null;
    await settle();
    await loading.unmount();
  }

  const { container, unmount } = await mount();
  try {
    const card = byData(container, "data-secao", "restricoes");
    assert.ok(card, "cartão de restrições legais");
    const body = text(card!);
    assert.match(body, /Restrições legais/);
    assert.match(body, /1 ativa/, "conta só a restrição com fim nulo");
    assert.match(body, /Renajud/);
    assert.match(body, /Restrição judicial de transferência/);
    assert.match(body, /Registro manual/, "fonte (origem) da restrição");
    assert.match(body, /02\/10\/2026/, "data de início");
    assert.match(body, /Em aberto/, "sem fim = em aberto");
    assert.equal(occurrences(text(container), CASE_NUMBER), 1, "o número do processo judicial aparece uma vez, no cartão da ficha");
    assert.match(body, /Ver 1 encerrada/);
    assert.doesNotMatch(body, /Contrato quitado/, "a encerrada fica recolhida");
    // Perfil operacional: valor ausente é "Não informado", nunca zero.
    const perfil = text(byData(container, "data-secao", "perfil")!);
    assert.match(perfil, /Plataforma leve/);
    assert.match(perfil, /Valor declarado do veículo[^]*?Não informado/);
  } finally {
    await unmount();
  }

  // empty: nenhuma restrição registrada → texto neutro, nunca "sem restrição".
  net.detailBody = () => detail({ legalRestrictions: [] });
  const empty = await mount();
  try {
    const body = text(byData(empty.container, "data-secao", "restricoes")!);
    assert.match(body, /Nenhuma restrição registrada para este veículo\. Isso não quer dizer que ele esteja livre de restrição/);
    assert.doesNotMatch(text(empty.container), /Sem restrição/i);
  } finally {
    await empty.unmount();
  }

  // error: 500 → mensagem e "Tentar novamente".
  resetNet();
  net.detailStatus = 500;
  const error = await mount();
  try {
    assert.match(text(error.container), /Não foi possível carregar a ficha do processo/);
    assert.ok(elements(error.container, (el) => el.localName === "button" && text(el).includes("Tentar novamente")).length > 0);
  } finally {
    await error.unmount();
  }

  // 403 → acesso não permitido (estado próprio, não erro genérico).
  net.detailStatus = 403;
  const denied = await mount();
  try {
    assert.match(text(denied.container), /Acesso não permitido/);
    assert.doesNotMatch(text(denied.container), /Não foi possível carregar a ficha/);
  } finally {
    await denied.unmount();
  }

  // stale: carregou, depois a atualização em segundo plano falha → o dado fica e a faixa avisa.
  resetNet();
  const stale = await mount();
  try {
    net.detailStatus = 500;
    await act(async () => {
      for (const interval of dom.intervals) interval.fn?.();
    });
    await settle();
    assert.match(text(stale.container), /Dados desatualizados/);
    assert.match(text(byData(stale.container, "data-secao", "restricoes")!), /Renajud/, "o dado carregado continua à vista");
  } finally {
    await stale.unmount();
  }
  resetNet();
});

test("G-3: valor declarado ausente por permissão não vira \"Não informado\" nem zero na ficha", async () => {
  resetNet();
  net.detailBody = () => detail({ operationalProfile: { removalKm: "18.400", removalPlatformType: "Plataforma leve", updatedAt: "2026-10-01T12:00:00.000Z" } });
  const view = await mount();
  try {
    const perfil = text(byData(view.container, "data-secao", "perfil")!);
    assert.match(perfil, /Valor declarado do veículo[^]*?Valor não disponível para o seu perfil/);
    assert.doesNotMatch(perfil, /R\$\s*0,00/);
  } finally {
    await view.unmount();
  }
  resetNet();
  net.detailBody = () => detail({ operationalProfile: { removalKm: "18.400", removalPlatformType: "Plataforma leve", declaredVehicleValue: "0.00", updatedAt: "2026-10-01T12:00:00.000Z" } });
  const zero = await mount();
  try {
    assert.match(text(byData(zero.container, "data-secao", "perfil")!), /Valor declarado do veículo[^]*?R\$\s*0,00/);
  } finally {
    await zero.unmount();
  }
});

test("T-34 o que falta para liberar vem dos checks do servidor (quadro ao lado das seções)", async () => {
  resetNet();
  net.release = "missing";
  const c404 = await mount();
  try {
    const box = byData(c404.container, "data-secao", "falta-liberar");
    assert.ok(box, "C: quadro O que falta para liberar");
    assert.match(text(box!), /A liberação ainda não foi aberta/);
    assert.equal(elements(box!, (el) => el.localName === "li").length, 0, "nenhuma lista montada a partir das seções");
  } finally {
    await c404.unmount();
  }

  net.release = "open";
  const c = await mount();
  try {
    const box = byData(c.container, "data-secao", "falta-liberar");
    const items = elements(box!, (el) => el.localName === "li").map((el) => text(el));
    assert.equal(items.length, 2, "os dois checks do servidor");
    assert.match(items[0]!, /Documento do veículo conferido[^]*?Pendente/);
    assert.match(items[1]!, /Débitos quitados[^]*?Atendido/);
  } finally {
    await c.unmount();
  }

  resetNet();
});

test("T-33 os agregados sem servidor mostram \"Sem dado do servidor\" (X de Y das fotos)", async () => {
  resetNet();
  const view = await mount();
  try {
    const fotos = kpi(view.container, "Fotos obrigatórias");
    assert.ok(fotos, "bloco Fotos obrigatórias");
    assert.match(text(fotos!), /Incompleta/, "a situação vem do complete do servidor");
    assert.doesNotMatch(text(fotos!), /\d+\s+de\s+\d+/, "a contagem X de Y não é calculada na tela");
    // Os outros blocos vêm da mesma resposta: 1 restrição ativa, 7 eventos encadeados, 2 ofícios.
    assert.equal(kpiValue(kpi(view.container, "Restrições ativas")), "1");
    assert.equal(kpiValue(kpi(view.container, "Eventos encadeados")), "7");
    assert.equal(kpiValue(kpi(view.container, "Documentos recebidos")), "2");
    assert.ok(kpi(view.container, "Dias no pátio"), "o bloco da aparência B veio para a tela");
    // A seção de vistoria lista os conjuntos exigidos e diz que a contagem não vem do servidor.
    assert.match(text(view.container), /Conjuntos exigidos/);
    assert.match(text(view.container), /Sem dado do servidor/);
  } finally {
    await view.unmount();
  }
  resetNet();
});

test("D1: uma seção por vez; trocar de seção mantém montado o que já foi aberto (o digitado não se perde)", async () => {
  resetNet();
  const view = await mount({ closed: true });
  try {
    const row = (id: string) => elements(view.container, (el) => el.localName === "button" && el.getAttribute("data-row-key") === id)[0];
    const details = () => elements(view.container, (el) => el.localName === "div" && (el.getAttribute("class") ?? "").split(" ").includes("dossie-secoes__detalhe"));
    assert.equal(details().length, 1, "começa só com as restrições");
    await press(row("ident"));
    assert.deepEqual(details().map((el) => el.hasAttribute("hidden")), [true, false], "restrições escondida mas montada; identificação à vista");
    await press(row("restricoes"));
    assert.deepEqual(details().map((el) => el.hasAttribute("hidden")), [false, true]);
  } finally {
    await view.unmount();
  }
});

test("T-FDOSSIE-LEITURAS: a abertura da ficha lê a vistoria uma vez, inclusive quando não existe", async () => {
  resetNet();
  net.inspectionMissing = true;
  const mounted = await mount({ closed: true });
  try {
    const inspectionReads = calls.filter((call) => call === `/impound-processes/${PROCESS_ID}/inspection`);
    console.log(`FDOSSIE abertura: ${calls.length} requisições, ${inspectionReads.length} de vistoria`);
    assert.equal(inspectionReads.length, 1);
  } finally {
    await mounted.unmount();
  }
});

test("T-FDOSSIE-FOTOS: duas visualizações das mesmas onze fotos fazem onze downloads", async () => {
  const { useInspectionPhoto } = await import("../src/modules/patios/processes/useInspectionPhoto");
  const original = globalThis.fetch;
  const paths = Array.from({ length: 11 }, (_, i) => `/api/v1/impound-processes/${PROCESS_ID}/inspection/photos/foto-${i}/download`);
  const context = { tenantId: TENANT_ID };
  const requested: string[] = [];
  globalThis.fetch = async (input) => {
    requested.push(String(input));
    return new Response(new Blob(["foto de teste"], { type: "image/png" }));
  };
  function Photo({ path }: { path: string }) {
    const { state } = useInspectionPhoto(path, context);
    return h("span", null, state.status);
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(h("div", null, ...[...paths, ...paths].map((path, index) => h(Photo, { key: index, path })))));
    await settle();
    console.log(`FDOSSIE fotos: ${requested.length} downloads de ${new Set(requested).size} fotos`);
    assert.equal(requested.length, 11);
    assert.equal(occurrences(text(container), "ready"), 22);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = original;
  }
});

test("T-FDOSSIE-AVISO: o aviso da criação acompanha o mesmo processo ao abrir as fotos", async () => {
  resetNet();
  const state = { creationNotice: { processId: PROCESS_ID, warnings: [{ code: "NO_CURRENT_TARIFF", message: "Sem tarifa vigente." }] } };
  const mounted = await mount({ closed: true, entry: { pathname: `/patios/processos/${PROCESS_ID}`, hash: "#vistoria-fotos", state } });
  try {
    assert.match(text(mounted.container), /A diária não será calculada/);
    await press(elements(mounted.container, (el) => el.localName === "button" && text(el) === "Fechar aviso")[0]);
    assert.doesNotMatch(text(mounted.container), /A diária não será calculada/);
  } finally {
    await mounted.unmount();
  }
});

test("T-FDOSSIE-VIRADA: a fila relê situação e totais à meia-noite pelo relógio informado pelo servidor", async () => {
  const { usePresentations } = await import("../src/modules/patios/presentations/usePresentations");
  const oldFetch = globalThis.fetch;
  const oldTimer = globalThis.setTimeout;
  const oldClear = globalThis.clearTimeout;
  seed();
  let turn: (() => void) | undefined;
  let afterMidnight = false;
  const presentation = { id: "apresentacao-1", processId: PROCESS_ID, dueAt: "2026-12-30T02:59:59.999Z", vehicle: { plate: "ABC1D23" } };
  globalThis.fetch = async (input) => {
    const params = new URL(String(input), "http://localhost").searchParams;
    const state = afterMidnight ? "OVERDUE" : "OPEN";
    const filter = params.get("state");
    const total = !filter || filter === state ? 1 : 0;
    return new Response(JSON.stringify({ data: { items: [{ ...presentation, state }], total } }), {
      headers: { "content-type": "application/json", date: afterMidnight ? "Wed, 30 Dec 2026 03:00:00 GMT" : "Wed, 30 Dec 2026 02:59:59 GMT" },
    });
  };
  globalThis.setTimeout = ((callback: () => void, ms?: number) => {
    if (ms === 1000 || ms === 86_400_000) {
      if (ms === 1000) turn = callback;
      return 321;
    }
    return oldTimer(callback, ms);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => { if (Number(id) !== 321) oldClear(id); }) as typeof clearTimeout;
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as unknown as Element);
  function Queue() {
    const { list, counts } = usePresentations(null, 1, 25);
    return h("output", null, `${list.items[0]?.state}/${counts.vencidas}`);
  }
  try {
    await act(async () => root.render(h(AuthProvider, null, h(TenantProvider, null, h(Queue)))));
    await settle();
    assert.match(text(host), /OPEN\/0/);
    assert.ok(turn, "nenhuma leitura foi agendada para a meia-noite");
    afterMidnight = true;
    await act(async () => turn!());
    await settle();
    assert.match(text(host), /OVERDUE\/1/);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(host);
    globalThis.fetch = oldFetch;
    globalThis.setTimeout = oldTimer;
    globalThis.clearTimeout = oldClear;
  }
});

test("T-FDOSSIE-ESTORNO: POST confirmado e atualização da guia durante a renovação da sessão", async () => {
  const { useStatement } = await import("../src/modules/patios/charges/useStatement");
  const { reverseSettlement } = await import("../src/modules/patios/release/release.service");
  const permissions = [...PERMISSIONS, "charging:read", "screen:impound_charges", "charging:reverse_settlement", "screen:impound_settlement"];
  seed();
  setStoredAuthSession({ ...mockSession, tenant: { id: TENANT_ID, name: "Organização de teste" }, user: { ...mockSession.user, permissions } });
  const key = "erp-techsolutions.active-context";
  dom.storage.set(key, JSON.stringify({ ...JSON.parse(dom.storage.get(key)!), permissions }));
  const oldFetch = globalThis.fetch;
  const receiptId = "recibo-1";
  let reversals = 0;
  let expiredReads = 0;
  let refreshedReads = 0;
  let renewals = 0;
  let reverseInFicha: () => Promise<void> = async () => undefined;
  globalThis.fetch = async (input, init) => {
    const navigation = fixtureMenuResponse(input, init?.method);
    if (navigation) return navigation;
    const path = new URL(String(input), "http://localhost").pathname;
    if (path.endsWith("/auth/refresh")) {
      renewals++;
      return json(200, { data: { access_token: "sessao-renovada-de-teste", token_type: "Bearer", expires_in: 3600 } });
    }
    if (path.endsWith("/reverse")) {
      reversals++;
      return json(201, { data: { id: "estorno-1", settlementId: receiptId, reversedAt: "2026-12-30T12:00:00Z", amount: "50.00", currency: "BRL", reopenedChargeCount: 1 } });
    }
    if (path.endsWith("/statement")) {
      if (reversals && new Headers(init?.headers).get("Authorization") !== "Bearer sessao-renovada-de-teste") {
        expiredReads++;
        return json(401, { error: { reason: "invalid_token" } });
      }
      if (reversals) refreshedReads++;
      return json(200, { data: { processId: PROCESS_ID, currency: "BRL", total: "50.00", paidTotal: reversals ? "0.00" : "50.00", balance: reversals ? "50.00" : "0.00", lines: [] } });
    }
    return notFound();
  };
  const host = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(host as unknown as Element);
  function Statement() {
    const { statement, reload } = useStatement(PROCESS_ID);
    reverseInFicha = async () => {
      await reverseSettlement({ tenantId: TENANT_ID }, PROCESS_ID, receiptId, { reason: "Estorno de teste", client_action_id: "1a407248-f027-4a28-8ff3-c5aaa1f850a8" });
      await reload();
    };
    return h("output", null, statement ? `${statement.paidTotal}/${statement.balance}` : "Sem leitura");
  }
  try {
    await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Statement)))))));
    await settle();
    assert.equal(text(host), "50.00/0.00");
    await act(async () => reverseInFicha());
    await settle();
    console.log(`FDOSSIE estorno: POST ${reversals}, GET 401 ${expiredReads}, renovação ${renewals}, GET renovado ${refreshedReads}, guia ${text(host)}`);
    assert.equal(reversals, 1);
    assert.equal(expiredReads, 1);
    assert.equal(renewals, 1);
    assert.ok(refreshedReads >= 1);
    assert.equal(text(host), "0.00/50.00");
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(host);
    globalThis.fetch = oldFetch;
  }
});

test("T-FDOSSIE-VAGA: uma liberação de vaga aberta perde validade quando a conferência falha", async () => {
  resetNet();
  net.detailBody = () => detail({ yardId: "patio-1" });
  const view = await mount({ closed: true });
  const hasDialog = () => elements(dom.doc.body, (el) => el.getAttribute("role") === "dialog" && /vaga/i.test(text(el))).length > 0;
  const tick = async () => {
    await act(async () => { for (const refresh of dom.intervals) refresh.fn?.(); });
    await settle();
  };
  try {
    await press(elements(view.container, (el) => el.localName === "button" && text(el) === "Liberar vaga")[0]);
    assert.equal(hasDialog(), true);
    net.occupancyStatus = 503;
    await tick();
    assert.equal(hasDialog(), false);
    net.occupancyStatus = 200;
    await tick();
    assert.equal(hasDialog(), false, "a tentativa antiga não reabre depois de recuperar a leitura");
    assert.ok(elements(view.container, (el) => el.localName === "button" && text(el) === "Liberar vaga")[0]);
  } finally {
    await view.unmount();
  }
});
