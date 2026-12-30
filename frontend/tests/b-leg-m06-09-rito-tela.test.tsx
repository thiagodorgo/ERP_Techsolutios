// B-LEG-M06-09 (Y3, consumidor visual do rito) — veículo ligado a um leilão: a ficha e a janela do dossiê avisam, escondem a
// liberação e o reparo, e oferecem a retirada só a quem tem as chaves da rota e o módulo ligado. A proteção sai apenas quando o
// detalhe relido vem sem o vínculo. Contêiner real, rede dublada no contrato do servidor.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { fixtureMenuMetadata } from "./helpers/fixture-menu";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { abrirTodas } from "./helpers/abrir-todas";

// Toda afirmação "ok" leva mensagem e nenhuma compara elemento: sem isso, a falha tenta imprimir a árvore e trava o arquivo.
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
const { VehicleDossieModal } = await import("../src/modules/patios/processes/components/VehicleDossieModal");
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

const TENANT_ID = "org-rito";
const PROCESS_ID = "550e8400-e29b-41d4-a716-446655440001";
const EVENT_ID = "550e8400-e29b-41d4-a716-446655440011";
const LOT_ID = "550e8400-e29b-41d4-a716-446655440012";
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

const INSPECTION = { inspection: null, photos: [], requiredSets: [], complete: true, stages: [], positions: [] };
const LINK = { id: EVENT_ID, name: "Leilão de abril", lotId: LOT_ID };
const WITHDRAW_PATH = `/auction-events/${EVENT_ID}/lots/${LOT_ID}/withdraw`;

type Net = {
  link: Record<string, unknown> | null;
  release: Record<string, unknown> | null;
  modules: readonly string[];
  menuFails: boolean;
  /** Recusa do envio da retirada; ausente = aceita. */
  refusal: { readonly status: number; readonly reason: string } | null;
  /** O que a releitura do detalhe passa a ver depois do envio aceito. */
  afterWithdraw: "sem_vinculo" | "com_vinculo" | "falha";
  detailFails: boolean;
  detailStatus: number | null;
  releaseStatus: number | null;
  posts: { readonly path: string; readonly body: Record<string, unknown> }[];
};
const net = {} as Net;
function resetNet(over: Partial<Net> = {}) {
  Object.assign(net, { link: LINK, release: null, modules: ["dashboard", "patios"], menuFails: false, refusal: null, afterWithdraw: "sem_vinculo", detailFails: false, detailStatus: null, releaseStatus: null, posts: [] }, over);
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "X", reason, message: "mensagem interna do servidor" } });

function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`).pathname;
    const base = `/impound-processes/${PROCESS_ID}`;
    if (method === "POST") {
      net.posts.push({ path, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      if (path !== WITHDRAW_PATH) return apiError(405, "metodo_nao_previsto");
      if (net.refusal) return apiError(net.refusal.status, net.refusal.reason);
      if (net.afterWithdraw === "sem_vinculo") net.link = null;
      if (net.afterWithdraw === "falha") net.detailFails = true;
      return json(200, { data: {} });
    }
    if (path === "/navigation/menu") {
      if (net.menuFails) return apiError(503, "unavailable");
      return json(200, { items: [{ id: "patios.auctions", label: "Leilões", path: "/patios/leiloes", icon: "Gavel", group: "tenant", order: 1, status: "implemented" }], metadata: { ...fixtureMenuMetadata(), enabledModules: net.modules, governedPaths: [] } });
    }
    if (path === base) {
      if (net.detailStatus) return apiError(net.detailStatus, net.detailStatus === 403 ? "forbidden" : "service_unavailable");
      if (net.detailFails) return apiError(503, "service_unavailable");
      return json(200, { data: detail({ activeAuctionEvent: net.link }) });
    }
    if (path.endsWith("/events")) return json(200, { items: [] });
    if (path.endsWith("/verify")) return json(200, { data: { processId: PROCESS_ID, valid: true, eventCount: 3, headHash: "a".repeat(64), brokenAt: null, checkedAt: "2026-10-01T12:00:00.000Z" } });
    if (path.endsWith("/inspection")) return json(200, { data: INSPECTION });
    if (path === `${base}/release`) {
      if (net.releaseStatus) return apiError(net.releaseStatus, net.releaseStatus === 403 ? "forbidden" : "service_unavailable");
      return net.release ? json(200, { data: net.release, checks: [] }) : apiError(404, "release_not_found");
    }
    if (path.endsWith("/received-documents") || path.endsWith("/custody-history") || path.endsWith("/checklist-runs") || path.endsWith("/charge-comments") || path.endsWith("/notifications")) return json(200, { items: [] });
    if (path === "/vehicle-types" || path === "/yards") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

const ROUTE_KEYS = ["impound:read", "auction:manage", "impound:transition"];

function seed(permissions: readonly string[], backendRoles: readonly string[] = ["manager"]) {
  dom.storage.clear();
  // A organização da sessão é a do contexto: sem isso o menu (e o módulo ligado) nunca é pedido.
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant!, id: TENANT_ID }, user: { ...mockSession.user, roles: ["Gestor"] as never, backendRoles: [...backendRoles] as never, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant" }),
  );
}

const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const byId = (root: MiniDomNode, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0];

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}>`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function mount(entry: "ficha" | "janela") {
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const screen = entry === "ficha"
    ? h(Routes, null, h(Route, { path: "/patios/processos/:processId", element: h(ProcessoDossiePage) }))
    : h(VehicleDossieModal, { processId: PROCESS_ID, onClose: () => undefined });
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [`/patios/processos/${PROCESS_ID}`] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, screen)))));
  });
  await settle();
  if (await abrirTodas(container, act)) await settle();
  if (entry === "janela") await press(elements(container, (el) => el.getAttribute("role") === "tab" && text(el).trim() === "Liberação")[0]);
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const NOTICE = /Veículo no leilão: Leilão de abril/;
const WITHDRAW = "Retirar do leilão";
const CONFIRM = "Confirmar retirada";
const START = "Iniciar liberação";
const PREPARE = "Preparar saída para reparo";
const EFFECT = "Efetivar saída para reparo";

async function withdraw(container: MiniDomNode) {
  await press(button(container, WITHDRAW));
  const field = byId(container, "release-auction-withdraw-reason");
  assert.ok(field, "janela com o motivo");
  assert.equal(Boolean(propsOf(button(container, CONFIRM)!).disabled), true, "sem motivo, o botão espera");
  await act(async () => (propsOf(field!).onChange as (event: unknown) => void)({ target: { value: " Débitos acertados " } }));
  await press(button(container, CONFIRM));
}

// O texto dos botões não conta: o aviso é o que protege.
const shows = (container: MiniDomNode, label: string) => Boolean(elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") === label || text(el).trim() === label))[0]);

for (const entry of ["ficha", "janela"] as const) {
  test(`${entry}: veículo no leilão avisa, esconde o rito e não retira sozinho`, async () => {
    seed(ROUTE_KEYS);
    resetNet();
    const view = await mount(entry);
    try {
      assert.match(text(view.container), NOTICE);
      assert.equal(shows(view.container, START), false);
      assert.equal(shows(view.container, PREPARE), false);
      assert.equal(shows(view.container, WITHDRAW), true);
      assert.equal(net.posts.length, 0, "nada sai sem gesto");
    } finally {
      await view.unmount();
    }
  });

  test(`${entry}: retirada aceita relê a ficha e só então mostra o rito, sem iniciar outro ato`, async () => {
    seed(ROUTE_KEYS);
    resetNet();
    const view = await mount(entry);
    try {
      await withdraw(view.container);
      assert.deepEqual(net.posts, [{ path: WITHDRAW_PATH, body: { reason: "Débitos acertados" } }]);
      assert.doesNotMatch(text(view.container), NOTICE);
      assert.equal(shows(view.container, PREPARE), true);
    } finally {
      await view.unmount();
    }
  });

  test(`${entry}: releitura que ainda traz o vínculo, ou que falha, mantém a proteção`, async () => {
    for (const afterWithdraw of ["com_vinculo", "falha"] as const) {
      seed(ROUTE_KEYS);
      resetNet({ afterWithdraw });
      const view = await mount(entry);
      try {
        await withdraw(view.container);
        assert.equal(net.posts.length, 1, afterWithdraw);
        assert.equal(shows(view.container, START), false, afterWithdraw);
        assert.equal(shows(view.container, PREPARE), false, afterWithdraw);
        if (afterWithdraw === "com_vinculo") {
          assert.match(text(view.container), NOTICE);
          assert.match(text(view.container), /a ficha ainda mostra o vínculo/);
        }
      } finally {
        await view.unmount();
      }
    }
  });
}

test("retirada recusada mantém o aviso e diz que foi recusada", async () => {
  seed(ROUTE_KEYS);
  resetNet({ refusal: { status: 409, reason: "effective_sale" } });
  const view = await mount("ficha");
  try {
    await withdraw(view.container);
    assert.match(text(view.container), NOTICE);
    assert.match(text(view.container), /A retirada foi recusada/);
    assert.doesNotMatch(text(view.container), /effective_sale|mensagem interna/);
    assert.equal(shows(view.container, PREPARE), false);
  } finally {
    await view.unmount();
  }
});

test("a retirada só aparece com as chaves da rota e o módulo dos pátios ligado; o aviso fica sempre", async () => {
  const legacy = [...ROUTE_KEYS, "screen:patios.processes", "screen:patios.processDetail"];
  const cases: readonly (readonly [string, readonly string[], readonly string[], Partial<Net>, boolean])[] = [
    ["todas", ROUTE_KEYS, ["manager"], {}, true],
    ["sem auction:manage", ROUTE_KEYS.filter((key) => key !== "auction:manage"), ["manager"], {}, false],
    ["sem impound:transition", ROUTE_KEYS.filter((key) => key !== "impound:transition"), ["manager"], {}, false],
    ["perfil antigo sem a tela de eventos", legacy, ["legacy_1"], {}, false],
    ["perfil antigo com a tela de eventos", [...legacy, "screen:patios.auctions"], ["legacy_1"], {}, true],
    ["módulo desligado", ROUTE_KEYS, ["manager"], { modules: ["dashboard"] }, false],
    ["menu sem resposta", ROUTE_KEYS, ["manager"], { menuFails: true }, false],
    ["vínculo sem lote legível", ROUTE_KEYS, ["manager"], { link: { id: EVENT_ID, name: "Leilão de abril" } }, false],
  ];
  for (const [name, permissions, roles, over, expected] of cases) {
    seed(permissions, roles);
    resetNet(over);
    const view = await mount("ficha");
    try {
      assert.match(text(view.container), NOTICE, name);
      assert.equal(shows(view.container, WITHDRAW), expected, name);
    } finally {
      await view.unmount();
    }
  }
});

test("preparação para reparo envia a data escolhida sem aplicar o fuso do navegador", async () => {
  seed(ROUTE_KEYS);
  resetNet({ link: null });
  const view = await mount("ficha");
  try {
    const field = byId(view.container, "release-repair-deadline");
    assert.ok(field);
    const inputDate = "2027-02-28";
    await act(async () => (propsOf(field).onChange as (event: unknown) => void)({ target: { value: inputDate } }));
    await press(button(view.container, PREPARE));
    assert.equal(net.posts[0]?.path, `/impound-processes/${PROCESS_ID}/release/for-repair/start`);
    assert.equal(net.posts[0]?.body.repair_deadline, inputDate);
  } finally {
    await view.unmount();
  }
});

test("saída para reparo já em preparação: com vínculo, autorização e efetivação ficam escondidas", async () => {
  const release = { id: "rel-1", version: "v1", processId: PROCESS_ID, kind: "FOR_REPAIR", status: "IN_PROGRESS" };
  for (const linked of [false, true]) {
    seed([...ROUTE_KEYS, "release:approve"]);
    resetNet({ release, link: linked ? LINK : null });
    const view = await mount("ficha");
    try {
      assert.equal(NOTICE.test(text(view.container)), linked);
      assert.equal(shows(view.container, EFFECT), !linked);
      assert.equal(Boolean(elements(view.container, (el) => el.getAttribute("data-liberacao-secao") === "autoridade")[0]), !linked);
    } finally {
      await view.unmount();
    }
  }
});

test("F6 sem acesso (403) no dossiê e na liberação mostra painel fechado sem abrir o rito", async () => {
  seed(ROUTE_KEYS);
  resetNet({ detailStatus: 403 });
  const dossieNegado = await mount("ficha");
  try {
    assert.match(text(dossieNegado.container), /Acesso não permitido/);
    assert.equal(shows(dossieNegado.container, START), false);
    assert.equal(shows(dossieNegado.container, PREPARE), false);
  } finally {
    await dossieNegado.unmount();
  }

  seed(ROUTE_KEYS);
  resetNet({ link: null, releaseStatus: 403 });
  const libNegada = await mount("ficha");
  try {
    assert.match(text(libNegada.container), /Sem acesso à liberação/);
    assert.equal(shows(libNegada.container, START), false);
    assert.equal(shows(libNegada.container, PREPARE), false);
  } finally {
    await libNegada.unmount();
  }
});

test("F6 desatualizado (stale) no dossiê e na liberação preserva contexto e recupera ao tentar novamente", async () => {
  seed(ROUTE_KEYS);
  resetNet();
  const view = await mount("ficha");
  try {
    assert.match(text(view.container), NOTICE);
    assert.equal(elements(view.container, (el) => el.getAttribute("data-state") === "stale").length, 0);
    net.detailFails = true;
    await act(async () => {
      for (const entry of dom.intervals) entry.fn?.();
    });
    await settle();
    assert.ok(elements(view.container, (el) => el.getAttribute("data-state") === "stale").length >= 1, "banner stale no dossiê");
    assert.match(text(view.container), /Dados desatualizados/);
    assert.match(text(view.container), NOTICE);
    net.detailFails = false;
    net.link = null;
    await press(button(view.container, "Tentar novamente"));
    assert.equal(elements(view.container, (el) => el.getAttribute("data-state") === "stale").length, 0);
    assert.doesNotMatch(text(view.container), NOTICE);
    assert.equal(shows(view.container, PREPARE), true);
  } finally {
    await view.unmount();
  }

  const release = { id: "rel-stale", version: "v1", processId: PROCESS_ID, kind: "GENERAL", status: "IN_PROGRESS" };
  seed(ROUTE_KEYS);
  resetNet({ link: null, release });
  const relView = await mount("ficha");
  try {
    const libRoot = () => elements(relView.container, (el) => el.hasAttribute("data-liberacao"))[0];
    assert.ok(libRoot(), "painel de liberação montado");
    assert.equal(elements(libRoot()!, (el) => el.getAttribute("data-state") === "stale").length, 0);
    net.releaseStatus = 503;
    await act(async () => {
      for (const entry of dom.intervals) entry.fn?.();
    });
    await settle();
    const banners = elements(libRoot()!, (el) => el.getAttribute("data-state") === "stale");
    assert.equal(banners.length, 1, "banner stale na liberação");
    assert.match(text(banners[0]!), /Dados desatualizados/);
    net.releaseStatus = null;
    await press(button(banners[0]!, "Tentar novamente"));
    assert.equal(elements(libRoot()!, (el) => el.getAttribute("data-state") === "stale").length, 0);
  } finally {
    await relView.unmount();
  }
});
