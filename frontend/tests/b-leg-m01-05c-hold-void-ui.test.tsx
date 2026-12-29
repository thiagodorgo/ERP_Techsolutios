import { fixtureMenuResponse } from "./helpers/fixture-menu";
// B-LEG-M01-05 (fatia 05c) — CA-09C, CA-15C e CA-16C: o painel "Atos do processo" do dossiê (bloquear, levantar o
// bloqueio e anular). As chaves de nascimento bloqueado (`impound:hold`, `impound:void`) são lidas LITERAIS na sessão: o
// administrador de plataforma sem elas não vê nada. O cartão some (não fica desabilitado) sem a chave ou fora do estado.
// O bloqueio ativo vem dos eventos do servidor (`payload.action`). Contêiner real, rede dublada no contrato do servidor.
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
const { AppearanceChoices } = await import("../src/modules/appearance");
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

type Reply = { readonly status: number; readonly reason?: string; readonly code?: string; readonly body?: unknown };
type Net = {
  status: string;
  statusLabel: string | null;
  yardId: string | null;
  events: unknown[];
  processes: unknown[];
  charges: unknown[];
  replies: Record<string, Reply>;
  posts: { readonly path: string; readonly body: Record<string, unknown> }[];
};
const net: Net = { status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", yardId: null, events: [], processes: [], charges: [], replies: {}, posts: [] };
const calls: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string, code = "X") => json(status, { error: { code, reason, message: "mensagem interna do servidor" } });

function installFetch() {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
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
      if (reply.status >= 400) return apiError(reply.status, reply.reason ?? "erro", reply.code);
      return json(reply.status, reply.body ?? { data: {} });
    }
    if (path === "/impound-processes") {
      calls.push(`LISTA ${url}`);
      return json(200, { items: net.processes, pagination: { limit: 100, offset: 0, total: net.processes.length } });
    }
    if (path === `${base}/charges/statement`) return json(200, { data: { processId: PROCESS_ID, total: "0.00", paidTotal: "0.00", balance: "0.00", lines: net.charges } });
    if (path === base) return json(200, { data: detail({ status: net.status, statusLabel: net.statusLabel, yardId: net.yardId }) });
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
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: [...roles] as never, permissions: [...permissions] } });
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
  net.yardId = null;
  net.events = [];
  net.processes = [];
  net.charges = [];
  net.replies = {};
  net.posts = [];
  Object.assign(net, over);
}

const atosPanel = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-painel") === "atos-do-processo")[0];

const { deriveActiveHold } = await import("../src/modules/patios/processes/processes.adapter");

const HOLD_PATH = `/impound-processes/${PROCESS_ID}/hold`;
const HOLD_RELEASE_PATH = `/impound-processes/${PROCESS_ID}/hold/release`;
const VOID_PATH = `/impound-processes/${PROCESS_ID}/void`;
const BOTH = ["impound:read", "impound:transition", "impound:hold", "impound:void"];
const HOLDABLE = ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"];
const VOID_BLOCKED = ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"];
const ALL_STATUSES = [
  "IN_REMOVAL", "RECEPTION", "ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR", "RELEASED", "AUCTION_ELIGIBLE",
  "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING", "JUDICIAL_HOLD", "TRANSFERRED_OUT",
  "RELEASED_BY_COURT", "CLOSED", "CANCELLED",
];
const HOLD_EVENT = event(2, { from: "ACTIVE_CUSTODY", to: "JUDICIAL_HOLD", action: "HOLD", holdId: "h-1" }, "2026-10-05T12:00:00.000Z");
const RELEASE_EVENT = event(3, { from: "JUDICIAL_HOLD", to: "ACTIVE_CUSTODY", action: "HOLD_RELEASE", holdId: "h-1", documentReference: "Ofício 9" }, "2026-10-06T12:00:00.000Z");
const HOLD_AGAIN = event(4, { from: "AUCTION_CLOSED", to: "AUCTION_CLOSED", action: "HOLD", holdId: "h-2" }, "2026-10-07T12:00:00.000Z");
const OLD_FSM_HOLD = event(2, { from: "ACTIVE_CUSTODY", to: "JUDICIAL_HOLD" }, "2026-10-05T12:00:00.000Z");

const visible = (root: MiniDomNode) => ({
  bloquear: Boolean(byAria(root, "Bloquear processo")),
  levantar: Boolean(byAria(root, "Levantar bloqueio")),
  anular: Boolean(byAria(root, "Anular processo")),
});

test("B-LEG-M01-05c: atos do processo aparecem só com a chave literal, no estado certo, nas 3 aparências", async (t) => {
  await t.test("deriveActiveHold: HOLD, HOLD_RELEASE e o bloqueio antigo da FSM (sem action)", () => {
    assert.equal(deriveActiveHold([]), null);
    assert.deepEqual(deriveActiveHold([event(1, null), HOLD_EVENT] as never), { originStatus: "ACTIVE_CUSTODY", since: "2026-10-05T12:00:00.000Z" });
    assert.equal(deriveActiveHold([HOLD_EVENT, RELEASE_EVENT] as never), null, "levantado depois do bloqueio");
    assert.deepEqual(deriveActiveHold([HOLD_EVENT, RELEASE_EVENT, HOLD_AGAIN] as never), { originStatus: "AUCTION_CLOSED", since: "2026-10-07T12:00:00.000Z" });
    assert.equal(deriveActiveHold([OLD_FSM_HOLD] as never), null, "o bloqueio judicial da FSM antiga não é bloqueio da 05a");
  });

  await t.test("o painel aparece nas 3 aparências, no espaço da transição de estado", async () => {
    for (const appearance of ["A", "B", "C"] as const) {
      seed(BOTH);
      resetNet();
      const view = await mount({ appearance });
      try {
        const panel = atosPanel(view.container);
        assert.ok(panel, `${appearance}: painel Atos do processo`);
        assert.match(text(panel!), /Atos do processo/);
        assert.deepEqual(visible(panel!), { bloquear: true, levantar: false, anular: true }, `${appearance}: bloquear e anular`);
      } finally {
        await view.unmount();
      }
    }
  });

  await t.test("chave literal: só hold, só void, nenhuma, e administrador de plataforma sem as chaves", async () => {
    const cases = [
      ["só impound:hold", ["impound:read", "impound:hold"], ["Operador Logistico"], { bloquear: true, levantar: false, anular: false }],
      ["só impound:void", ["impound:read", "impound:void"], ["Operador Logistico"], { bloquear: false, levantar: false, anular: true }],
      ["nenhuma das duas", ["impound:read", "impound:transition"], ["Operador Logistico"], { bloquear: false, levantar: false, anular: false }],
      // `can()` devolve verdadeiro ao administrador de plataforma; as duas chaves nasceram bloqueadas para ele no servidor.
      ["administrador de plataforma (papel)", ["impound:read"], ["Super Admin"], { bloquear: false, levantar: false, anular: false }],
      ["administrador de plataforma (permissão)", ["impound:read", "platform:tenants:read", "impound:transition"], ["Operador Logistico"], { bloquear: false, levantar: false, anular: false }],
    ] as const;
    for (const [caso, permissions, roles, expected] of cases) {
      for (const events of [[], [HOLD_EVENT]]) {
        seed(permissions, roles);
        resetNet({ events, status: events.length ? "JUDICIAL_HOLD" : "ACTIVE_CUSTODY" });
        const view = await mount();
        try {
          const want = events.length ? { bloquear: false, levantar: expected.bloquear, anular: false } : expected;
          assert.deepEqual(visible(view.container), want, `${caso} (${events.length ? "com bloqueio" : "sem bloqueio"})`);
          if (!want.bloquear && !want.levantar && !want.anular) assert.equal(atosPanel(view.container), undefined, `${caso}: sem cartão, sem painel`);
        } finally {
          await view.unmount();
        }
      }
    }
  });

  await t.test("estado: bloquear só nos 7 estados; anular fora dos 6 estados que a recusam", async () => {
    for (const status of ALL_STATUSES) {
      seed(BOTH);
      resetNet({ status, statusLabel: null });
      const view = await mount();
      try {
        const shown = visible(view.container);
        assert.equal(shown.bloquear, HOLDABLE.includes(status), `${status}: bloquear`);
        assert.equal(shown.anular, !VOID_BLOCKED.includes(status), `${status}: anular`);
        assert.equal(shown.levantar, false, `${status}: sem bloqueio ativo, sem levantar`);
        if (status === "AUCTION_CLOSED") assert.match(text(atosPanel(view.container)!), /A venda fica como está; a retirada fica bloqueada até o levantamento\./);
        if (status === "ACTIVE_CUSTODY") assert.match(text(atosPanel(view.container)!), /O processo fica bloqueado e volta a esta etapa quando o bloqueio for levantado\./);
      } finally {
        await view.unmount();
      }
    }
  });

  await t.test("bloqueio ativo: levantar com a etapa de volta, sem bloquear nem anular, e a FSM sem levantar", async () => {
    for (const [nome, events, status, active] of [
      ["HOLD", [event(1, null), HOLD_EVENT], "JUDICIAL_HOLD", true],
      ["HOLD → HOLD_RELEASE", [event(1, null), HOLD_EVENT, RELEASE_EVENT], "ACTIVE_CUSTODY", false],
      ["HOLD → HOLD_RELEASE → HOLD", [HOLD_EVENT, RELEASE_EVENT, HOLD_AGAIN], "AUCTION_CLOSED", true],
      ["bloqueio judicial da FSM antiga", [event(1, null), OLD_FSM_HOLD], "JUDICIAL_HOLD", false],
    ] as const) {
      seed(BOTH);
      resetNet({ events: [...events], status, statusLabel: null });
      const view = await mount();
      try {
        const shown = text(view.container);
        assert.equal(visible(view.container).levantar, active, `${nome}: levantar`);
        assert.equal(visible(view.container).bloquear, !active && HOLDABLE.includes(status), `${nome}: bloquear`);
        assert.equal(visible(view.container).anular, !active && !VOID_BLOCKED.includes(status), `${nome}: anular`);
        if (active) {
          const back = nome === "HOLD" ? "Custódia ativa" : "Leilão encerrado";
          const since = nome === "HOLD" ? "05/10/2026" : "07/10/2026";
          assert.match(text(atosPanel(view.container)!), new RegExp(`Bloqueado desde ${since}; volta para ${back}`), `${nome}: data e etapa de volta`);
          assert.doesNotMatch(shown, /Levantar bloqueio judicial/, `${nome}: a FSM não oferece o levantamento judicial`);
          assert.match(shown, /Use Levantar bloqueio, em Atos do processo\./, `${nome}: a FSM aponta o caminho`);
        }
        if (nome === "bloqueio judicial da FSM antiga") assert.match(shown, /Levantar bloqueio judicial/, "o caminho judicial da FSM segue igual");
      } finally {
        await view.unmount();
      }
    }
  });

  await t.test("bloquear, levantar e anular mandam o corpo do contrato e relêem o dossiê", async () => {
    seed(BOTH);
    resetNet({ replies: { [HOLD_PATH]: { status: 201 } } });
    const view = await mount();
    try {
      const fundamento = byId(view.container, "ato-bloqueio-fundamento");
      assert.equal(String(propsOf(fundamento!).maxLength), "2000");
      assert.equal(isDisabled(byAria(view.container, "Bloquear processo")), true, "sem fundamento, o botão espera");
      await typeInto(fundamento, "  Ofício 12/2026, 3ª Vara  ");
      const eventsBefore = calls.filter((call) => call === `GET /impound-processes/${PROCESS_ID}/events`).length;
      net.events = [event(1, null), HOLD_EVENT];
      net.status = "JUDICIAL_HOLD";
      await press(byAria(view.container, "Bloquear processo"));
      assert.deepEqual(net.posts, [{ path: HOLD_PATH, body: { foundation: "Ofício 12/2026, 3ª Vara" } }]);
      assert.ok(calls.filter((call) => call === `GET /impound-processes/${PROCESS_ID}/events`).length > eventsBefore, "os eventos foram relidos");
      assert.deepEqual(visible(view.container), { bloquear: false, levantar: true, anular: false }, "agora o cartão é o de levantar");

      net.posts = [];
      net.replies = { [HOLD_RELEASE_PATH]: { status: 200 } };
      assert.equal(String(propsOf(byId(view.container, "ato-levantar-motivo")!).maxLength), "2000");
      assert.equal(String(propsOf(byId(view.container, "ato-levantar-documento")!).maxLength), "280");
      await typeInto(byId(view.container, "ato-levantar-motivo"), " Ordem revogada ");
      assert.equal(isDisabled(byAria(view.container, "Levantar bloqueio")), true, "o documento também é obrigatório");
      await typeInto(byId(view.container, "ato-levantar-documento"), " Ofício 13/2026 ");
      net.events = [event(1, null), HOLD_EVENT, RELEASE_EVENT];
      net.status = "ACTIVE_CUSTODY";
      await press(byAria(view.container, "Levantar bloqueio"));
      assert.deepEqual(net.posts, [{ path: HOLD_RELEASE_PATH, body: { reason: "Ordem revogada", document_reference: "Ofício 13/2026" } }]);
      assert.deepEqual(visible(view.container), { bloquear: true, levantar: false, anular: true }, "de volta ao normal");

      net.posts = [];
      net.replies = { [VOID_PATH]: { status: 201 } };
      assert.equal(String(propsOf(byId(view.container, "ato-anular-motivo")!).maxLength), "2000");
      assert.match(text(atosPanel(view.container)!), /O registro e a trilha continuam consultáveis; o processo sai das filas\./);
      await typeInto(byId(view.container, "ato-anular-motivo"), " Processo aberto em duplicidade ");
      net.status = "CANCELLED";
      await press(byAria(view.container, "Anular processo"));
      assert.equal(net.posts.length, 1);
      assert.equal(net.posts[0]!.path, VOID_PATH);
      assert.equal(net.posts[0]!.body.reason, "Processo aberto em duplicidade");
      assert.match(String(net.posts[0]!.body.client_action_id), UUID);
      assert.deepEqual(Object.keys(net.posts[0]!.body).sort(), ["client_action_id", "reason"]);
      assert.equal(atosPanel(view.container), undefined, "anulado: nenhum ato");
    } finally {
      await view.unmount();
    }
  });

  await t.test("recusas do servidor viram mensagem de negócio, sem código interno", async () => {
    const refusals = [
      [VOID_PATH, 409, "void_effect_exists", "Não é possível anular: o processo já tem cobrança emitida, notificação enviada, saída registrada ou bloqueio ativo."],
      [VOID_PATH, 409, "void_client_action_payload_mismatch", "Este envio já foi registrado com outros dados. Recarregue o dossiê."],
      [VOID_PATH, 403, "void_forbidden", "Você não tem permissão para este ato."],
      [VOID_PATH, 404, "not_found", "Processo não encontrado."],
      [HOLD_PATH, 409, "hold_already_active", "O processo já está bloqueado."],
      [HOLD_PATH, 409, "impound_exit_held", "A saída está bloqueada por ordem ativa."],
      [HOLD_PATH, 500, "internal_error", "Não foi possível concluir o ato."],
    ] as const;
    for (const [path, status, reason, message] of refusals) {
      seed(BOTH);
      resetNet({ replies: { [path]: { status, reason } } });
      const view = await mount();
      try {
        const isVoid = path === VOID_PATH;
        await typeInto(byId(view.container, isVoid ? "ato-anular-motivo" : "ato-bloqueio-fundamento"), "Motivo do ato");
        await press(byAria(view.container, isVoid ? "Anular processo" : "Bloquear processo"));
        const shown = text(atosPanel(view.container)!);
        assert.ok(shown.includes(message), `${reason}: "${message}"`);
        assert.doesNotMatch(shown, new RegExp(reason), `${reason}: o código interno não aparece`);
        assert.doesNotMatch(shown, /mensagem interna do servidor/, `${reason}: o texto cru do servidor não aparece`);
      } finally {
        await view.unmount();
      }
    }

    seed(BOTH);
    resetNet({ events: [event(1, null), HOLD_EVENT], status: "JUDICIAL_HOLD", replies: { [HOLD_RELEASE_PATH]: { status: 409, reason: "hold_not_active" } } });
    const view = await mount();
    try {
      await typeInto(byId(view.container, "ato-levantar-motivo"), "Motivo");
      await typeInto(byId(view.container, "ato-levantar-documento"), "Ofício");
      await press(byAria(view.container, "Levantar bloqueio"));
      assert.match(text(atosPanel(view.container)!), /Este processo está sem bloqueio ativo para levantar\./);
    } finally {
      await view.unmount();
    }
  });
});

const REPEATED_KEYS = ["impound:read", "impound:void", "charging:read", "charging:create", "screen:impound_charges"];
const ORIGINAL = { id: NEW_PROCESS_ID, vehiclePlate: "ABC1D23", status: "RECEPTION", statusLabel: "Recepção", yardId: "yard-1", createdAt: "2026-10-01T11:00:00.000Z" };
const repeatedBox = (root: MiniDomNode) => byId(root, "ato-anular-repetido");
async function check(el: MiniDomElement | undefined, checked: boolean) {
  assert.ok(el, "caixa ausente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { checked }, currentTarget: { checked } }));
  await settle();
}

test("B-GRV-PROCESSO-ENTRADA-REENVIO F2: anular como repetido de outro processo", async (t) => {
  const process = { status: "RECEPTION", statusLabel: "Recepção", yardId: "yard-1" };

  await t.test("marca a caixa, escolhe o que fica e manda o pedido; trocar a escolha troca a chave", async () => {
    seed(REPEATED_KEYS);
    resetNet({ ...process, processes: [ORIGINAL, { ...ORIGINAL, id: "proc-fechado", status: "RELEASED" }, { ...ORIGINAL, id: "outra-placa", vehiclePlate: "ABC1D234" }, { ...ORIGINAL, id: PROCESS_ID }], replies: { [VOID_PATH]: { status: 409, reason: "void_effect_exists", code: "VOID_EFFECT_EVIDENCE" } } });
    const view = await mount();
    try {
      assert.equal(calls.some((call) => call.startsWith("LISTA")), false, "sem marcar, a lista não é lida");
      await typeInto(byId(view.container, "ato-anular-motivo"), "Aberto em dobro");
      await check(repeatedBox(view.container), true);
      assert.ok(calls.includes("LISTA /impound-processes?yard_id=yard-1&plate=ABC1D23&limit=100"), calls.filter((call) => call.startsWith("LISTA")).join());
      const select = byId(view.container, "ato-anular-original");
      const values = elements(select!, (el) => el.localName === "option").map((el) => propsOf(el).value);
      assert.deepEqual(values, ["", NEW_PROCESS_ID], "só o aberto da mesma placa, nunca ele mesmo");
      assert.equal(isDisabled(byAria(view.container, "Anular processo")), true, "sem escolher o que fica, o botão espera");
      await typeInto(select, NEW_PROCESS_ID);
      await press(byAria(view.container, "Anular processo"));
      assert.match(text(atosPanel(view.container)!), /o processo já tem vistoria concluída, foto, pertence ou documento registrado, e isso é prova\./);
      await press(byAria(view.container, "Anular processo"));
      await check(repeatedBox(view.container), false);
      await press(byAria(view.container, "Anular processo"));
      const bodies = net.posts.map((post) => post.body);
      assert.deepEqual(bodies.map((body) => body.duplicate_of_process_id), [NEW_PROCESS_ID, NEW_PROCESS_ID, undefined]);
      assert.equal(bodies[0]!.client_action_id, bodies[1]!.client_action_id, "o mesmo pedido repete a chave");
      assert.notEqual(bodies[1]!.client_action_id, bodies[2]!.client_action_id, "outro pedido, outra chave");
    } finally {
      await view.unmount();
    }
  });

  await t.test("a caixa some com cobrança sem a segunda chave, e fora de remoção e recepção", async () => {
    const line = { id: "c-1", kind: "REMOVAL", quantity: "1.00", unitAmount: "180.00", totalAmount: "180.00", currency: "BRL", createdAt: "2026-10-01T12:00:00.000Z" };
    for (const [label, permissions, over, shown] of [
      ["cobrança e as duas chaves", REPEATED_KEYS, { charges: [line] }, true],
      ["cobrança sem a segunda chave", ["impound:read", "impound:void", "charging:read", "screen:impound_charges"], { charges: [line] }, false],
      ["sem cobrança, só anular", ["impound:read", "impound:void", "charging:read", "screen:impound_charges"], {}, true],
      ["em custódia", REPEATED_KEYS, { status: "ACTIVE_CUSTODY" }, false],
    ] as const) {
      seed(permissions);
      resetNet({ ...process, ...over });
      const view = await mount();
      try {
        assert.ok(byAria(view.container, "Anular processo"), `${label}: o cartão de anular existe`);
        assert.equal(Boolean(repeatedBox(view.container)), shown, label);
      } finally {
        await view.unmount();
      }
    }
  });

  await t.test("sem outro processo, a tela diz; as recusas novas viram frase de negócio", async () => {
    seed(REPEATED_KEYS);
    resetNet({ ...process });
    const view = await mount();
    try {
      await check(repeatedBox(view.container), true);
      assert.match(text(atosPanel(view.container)!), /Não há outro processo aberto deste veículo neste pátio\./);
    } finally {
      await view.unmount();
    }
    const { impoundActionErrorMessage } = await import("../src/modules/patios/processes/processes.service");
    for (const [reason, status, message] of [
      ["void_charge_permission_required", 403, /permissão de lançar ajuste de cobrança/],
      ["duplicate_not_same_fact", 409, /não são a mesma entrada/],
      ["survivor_not_arrived", 409, /^O processo que fica ainda não tem a chegada registrada\. Registre a chegada nele e tente de novo\.$/],
      ["void_retry", 409, /Nada foi gravado; tente de novo/],
    ] as const) assert.match(impoundActionErrorMessage(reason, status), message);
  });

  await t.test("o anulado como repetido aponta o processo que ficou, nas 3 aparências", async () => {
    for (const appearance of ["A", "B", "C"] as const) {
      seed(REPEATED_KEYS);
      resetNet({ status: "CANCELLED", statusLabel: "Anulado", events: [event(1, null), event(2, { from: "RECEPTION", to: "CANCELLED", voidActionId: "v-1", duplicateOfProcessId: NEW_PROCESS_ID })] });
      const view = await mount({ appearance });
      try {
        const link = elements(view.container, (el) => el.getAttribute("data-acao") === "abrir-processo-que-ficou")[0];
        assert.equal(link?.getAttribute("href"), `/patios/processos/${NEW_PROCESS_ID}`, appearance);
        assert.match(text(view.container), /Repetido de outro processo\. Abrir o processo que ficou/);
      } finally {
        await view.unmount();
      }
    }
  });
});
