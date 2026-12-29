// B-LEG-M01-05 (fatia 05c) — CA-14C: o processo anulado (`CANCELLED`, devolvido pelo servidor como "Anulado") aparece
// "Anulado", com o tom de auditoria, nunca "Em remoção" nem "Processo", e a transição de estado não oferece ação.
// Contêiner real (`ProcessoDossiePage`) com a rede dublada no contrato do servidor.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { ProcessoDossiePage } = await import("../src/modules/patios/processes/pages/ProcessoDossiePage");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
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
  for (let i = 0; i < 12; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const TENANT_ID = "org-atos";
const PROCESS_ID = "proc-atos-1";
const NEW_PROCESS_ID = "proc-atos-2";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    custodySeqHead: 3,
    custodyHashHead: null,
    financialInstitutionId: null,
    financialInstitutionName: null,
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-01T12:00:00.000Z",
    legalRestrictions: [],
    operationalProfile: null,
    ...over,
  };
}

function event(seq: number, payload: Record<string, unknown> | null, occurredAt = `2026-10-0${Math.min(seq, 9)}T12:00:00.000Z`) {
  return { id: `ev-${seq}`, seq, type: "STATUS_CHANGE", typeLabel: "Mudança de estado", payload, occurredAt, actorId: null, prevHash: null, hash: null, createdAt: occurredAt };
}

const INSPECTION = { inspection: null, photos: [], requiredSets: [], complete: true, stages: [], positions: [] };

type Reply = { readonly status: number; readonly reason?: string; readonly body?: unknown };
type Net = {
  status: string;
  statusLabel: string | null;
  events: unknown[];
  replies: Record<string, Reply>;
  posts: { readonly path: string; readonly body: Record<string, unknown> }[];
};
const net: Net = { status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", events: [], replies: {}, posts: [] };
const calls: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "X", reason, message: "mensagem interna do servidor" } });

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const path = new URL(`http://x${url}`).pathname;
    calls.push(`${method} ${path}`);
    const base = `/impound-processes/${PROCESS_ID}`;
    if (method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      net.posts.push({ path, body });
      const reply = net.replies[path];
      if (!reply) return apiError(405, "metodo_nao_previsto");
      if (reply.status >= 400) return apiError(reply.status, reply.reason ?? "erro");
      return json(reply.status, reply.body ?? { data: {} });
    }
    if (path === base) return json(200, { data: detail({ status: net.status, statusLabel: net.statusLabel }) });
    if (path === `/impound-processes/${NEW_PROCESS_ID}`) return json(200, { data: detail({ id: NEW_PROCESS_ID, status: "RECEPTION", statusLabel: "Recepção" }) });
    if (path.endsWith("/events")) return json(200, { items: path === `${base}/events` ? net.events : [] });
    if (path.endsWith("/verify")) return json(200, { data: { processId: PROCESS_ID, valid: true, eventCount: 3, headHash: "a".repeat(64), brokenAt: null, checkedAt: "2026-10-01T12:00:00.000Z" } });
    if (path.endsWith("/inspection")) return json(200, { data: INSPECTION });
    if (path.endsWith("/release")) return apiError(404, "release_not_found");
    if (path.endsWith("/received-documents") || path.endsWith("/custody-history") || path.endsWith("/checklist-runs") || path.endsWith("/charge-comments") || path.endsWith("/notifications")) return json(200, { items: [] });
    if (path === "/vehicle-types" || path === "/yards") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

function seed(permissions: readonly string[], roles: readonly string[] = ["Operador Logistico"]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: [...roles] as never, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: roles[0], permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

let currentPath = "";
function PathProbe() {
  const location = useLocation();
  currentPath = location.pathname;
  return null;
}

async function mount(options: { readonly appearance?: "A" | "B" | "C" } = {}) {
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [`/patios/processos/${PROCESS_ID}`] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null,
              h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })),
              h(PathProbe),
              h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) })))))),
    );
  });
  await settle();
  // A aparência é guardada em memória entre montagens: escolhe sempre, inclusive a A.
  await choose(container, options.appearance ?? "A");
  if (options.appearance === "B") await press(elements(container, (el) => el.getAttribute("role") === "tab" && text(el).includes("Custódia e vaga"))[0]);
  if (options.appearance === "C") await press(elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === "custodia")[0]);
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const LABELS = { A: "A · Página padrão, seções empilhadas", B: "B · Indicadores no topo e abas", C: "C · Resumo em blocos e seções que abrem" } as const;
const pageRoot = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const byAria = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === label)[0];
const byId = (root: MiniDomNode, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];
const isDisabled = (el: MiniDomElement | undefined) => Boolean(el && propsOf(el).disabled);

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function typeInto(el: MiniDomElement | undefined, value: string) {
  assert.ok(el, "campo ausente");
  await act(async () => {
    (propsOf(el).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } });
  });
}

async function choose(container: MiniDomNode, letter: "A" | "B" | "C") {
  const item = elements(container, (el) => el.getAttribute("role") === "group" && el.getAttribute("aria-labelledby") === "aparencia-processo-dossie")
    .flatMap((group) => elements(group, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(LABELS[letter])))[0];
  assert.ok(item, `opção ${LABELS[letter]} no menu de aparência`);
  await press(item);
  assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), letter);
}

function resetNet(over: Partial<Net> = {}) {
  net.status = "ACTIVE_CUSTODY";
  net.statusLabel = "Custódia ativa";
  net.events = [];
  net.replies = {};
  net.posts = [];
  Object.assign(net, over);
}

const atosPanel = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-painel") === "atos-do-processo")[0];

const { adaptProcessesResponse, getStatusLabel, getStatusTone } = await import("../src/modules/patios/processes/processes.adapter");

const chip = (root: MiniDomNode) => elements(root, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("ui-chip"))[0];

test("B-LEG-M01-05c: processo anulado aparece Anulado, tom audit, sem ação da FSM", async () => {
  // Vocabulário do adaptador: o estado do servidor é reconhecido, com rótulo e tom próprios.
  assert.equal(getStatusLabel("CANCELLED"), "Anulado");
  assert.equal(getStatusTone("CANCELLED"), "audit");
  const list = adaptProcessesResponse({ items: [{ ...detail({ status: "CANCELLED" }), statusLabel: undefined }], pagination: { limit: 20, offset: 0, total: 1 } });
  assert.equal(list.items[0]?.status, "CANCELLED", "a lista não troca o anulado por outro estado");
  assert.equal(list.items[0]?.statusLabel, "Anulado", "sem rótulo do servidor, o rótulo de reserva é Anulado");

  for (const serverLabel of ["Anulado", null] as const) {
    for (const appearance of ["A", "B", "C"] as const) {
      seed(["impound:read", "impound:transition", "impound:update"]);
      resetNet({ status: "CANCELLED", statusLabel: serverLabel });
      const view = await mount({ appearance });
      try {
        const shown = text(view.container);
        const statusChip = chip(view.container);
        assert.ok(statusChip, `${appearance}: chip de situação`);
        assert.equal(text(statusChip!).trim(), "Anulado", `${appearance}/${serverLabel}: o chip diz Anulado`);
        assert.match(statusChip!.getAttribute("class") ?? "", /ui-tone-audit/, `${appearance}: tom de auditoria`);
        assert.doesNotMatch(shown, /Em remoção/, `${appearance}: nunca "Em remoção"`);
        assert.doesNotMatch(shown, /Registrar chegada ao pátio/, `${appearance}: a FSM não oferece a chegada`);
        assert.match(shown, /Nenhuma transição disponível/, `${appearance}: a transição de estado não tem ação`);
        assert.equal(byAria(view.container, "Anular processo"), undefined, `${appearance}: anulado não se anula de novo`);
      } finally {
        await view.unmount();
      }
    }
  }
});
