// B-LEG-M01-05 (fatia 05c) — CA-13C e CA-17C: anulação e reentrada mandam `client_action_id` UUID, o mesmo em todo reenvio
// do mesmo cartão; a reentrada só aparece com `impound:create` E `impound:transition`, só nos 3 estados de saída, e em 201
// abre o dossiê do processo novo. Contêiner real, rede dublada no contrato do servidor.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

const VOID_PATH = `/impound-processes/${PROCESS_ID}/void`;
const REENTRY_PATH = `/impound-processes/${PROCESS_ID}/reentry`;
const REENTER = ["impound:read", "impound:create", "impound:transition"];
const EXITED = ["RELEASED", "TRANSFERRED_OUT", "RELEASED_BY_COURT"];
const REENTRY_CREATED = {
  data: {
    process: detail({ id: NEW_PROCESS_ID, status: "RECEPTION", statusLabel: "Recepção" }),
    reentry: { id: "re-1", originProcessId: PROCESS_ID, newProcessId: NEW_PROCESS_ID, reason: "NEW_REMOVAL", originExitAt: "2026-10-09T12:00:00.000Z", declaredEnteredAt: "2026-10-10T03:00:00.000Z", occurredAt: "2026-10-09T13:00:00.000Z" },
  },
};

test("B-LEG-M01-05c: anulação e reentrada mandam client_action_id UUID estável e a reentrada abre o processo novo", async (t) => {
  await t.test("anulação: UUID, o mesmo id no reenvio depois de uma falha", async () => {
    seed(["impound:read", "impound:void"]);
    resetNet({ replies: { [VOID_PATH]: { status: 503, reason: "service_unavailable" } } });
    const view = await mount();
    try {
      await typeInto(byId(view.container, "ato-anular-motivo"), "Duplicidade");
      await press(byAria(view.container, "Anular processo"));
      assert.ok(byAria(view.container, "Anular processo"), "a falha mantém o cartão");
      net.replies = { [VOID_PATH]: { status: 201 } };
      await press(byAria(view.container, "Anular processo"));
      assert.equal(net.posts.length, 2);
      const [first, second] = net.posts;
      assert.match(String(first!.body.client_action_id), UUID, "UUID");
      assert.deepEqual(first!.body, { reason: "Duplicidade", client_action_id: first!.body.client_action_id }, "corpo exato");
      assert.equal(second!.body.client_action_id, first!.body.client_action_id, "o reenvio repete o id");
    } finally {
      await view.unmount();
    }
  });

  await t.test("reentrada: só com as 2 chaves e só nos 3 estados de saída", async () => {
    const cases = [
      ["as duas chaves", REENTER, ["Operador Logistico"], true],
      ["só impound:transition", ["impound:read", "impound:transition"], ["Operador Logistico"], false],
      ["só impound:create", ["impound:read", "impound:create"], ["Operador Logistico"], false],
    ] as const;
    for (const [caso, permissions, roles, expected] of cases) {
      for (const status of [...EXITED, "ACTIVE_CUSTODY", "CANCELLED", "CLOSED"]) {
        seed(permissions, roles);
        resetNet({ status, statusLabel: null });
        const view = await mount();
        try {
          const want = expected && EXITED.includes(status);
          assert.equal(Boolean(byAria(view.container, "Reentrar no pátio")), want, `${caso} / ${status}`);
          if (want) {
            assert.match(text(atosPanel(view.container)!), /Abre um processo novo, ligado a este; a entrada fica no dia seguinte à saída\./);
            const options = elements(byId(view.container, "ato-reentrada-motivo")!, (el) => el.localName === "option" && Boolean(el.getAttribute("value"))).map((el) => [el.getAttribute("value"), text(el)]);
            assert.deepEqual(options, [["ERROR_CORRECTION", "Correção de erro"], ["CUSTODY_EXTENSION", "Prorrogação da custódia"], ["NEW_REMOVAL", "Nova remoção"]]);
          }
        } finally {
          await view.unmount();
        }
      }
    }
  });

  await t.test("reentrada: corpo exato, mesmo id no reenvio, 201 abre o processo novo", async () => {
    seed(REENTER);
    resetNet({ status: "RELEASED", statusLabel: "Liberado", replies: { [REENTRY_PATH]: { status: 409, reason: "reentry_client_action_payload_mismatch" } } });
    const view = await mount();
    try {
      assert.equal(isDisabled(byAria(view.container, "Reentrar no pátio")), true, "sem motivo, o botão espera");
      await typeInto(byId(view.container, "ato-reentrada-motivo"), "NEW_REMOVAL");
      await press(byAria(view.container, "Reentrar no pátio"));
      const shown = text(atosPanel(view.container)!);
      assert.match(shown, /Este envio já foi registrado com outros dados\. Recarregue o dossiê\./);
      assert.doesNotMatch(shown, /reentry_client_action_payload_mismatch/);
      assert.equal(currentPath, `/patios/processos/${PROCESS_ID}`, "a recusa não navega");

      net.replies = { [REENTRY_PATH]: { status: 201, body: REENTRY_CREATED } };
      await press(byAria(view.container, "Reentrar no pátio"));
      assert.equal(net.posts.length, 2);
      const [first, second] = net.posts;
      assert.equal(first!.path, REENTRY_PATH);
      assert.match(String(first!.body.client_action_id), UUID, "UUID");
      assert.deepEqual(first!.body, { reason: "NEW_REMOVAL", client_action_id: first!.body.client_action_id }, "corpo exato");
      assert.equal(second!.body.client_action_id, first!.body.client_action_id, "o reenvio repete o id");
      assert.equal(currentPath, `/patios/processos/${NEW_PROCESS_ID}`, "201 abre o dossiê do processo novo");
      assert.ok(calls.includes(`GET /impound-processes/${NEW_PROCESS_ID}`), "o dossiê do processo novo foi lido");
      assert.doesNotMatch(text(view.container), new RegExp(NEW_PROCESS_ID), "o id do processo não aparece na tela");
    } finally {
      await view.unmount();
    }
  });
});

const LINKED = event(5, { newProcessId: NEW_PROCESS_ID, reason: "NEW_REMOVAL" });

test("P-FICHA-REENTRAR-COM-RETORNO: com retorno aberto, a ficha leva ao retorno em vez de oferecer outra reentrada", async (t) => {
  for (const appearance of ["A", "B", "C"] as const) {
    await t.test(`aparência ${appearance}`, async () => {
      seed(REENTER);
      resetNet({ status: "TRANSFERRED_OUT", statusLabel: "Transferido", events: [LINKED] });
      const view = await mount({ appearance });
      try {
        const panel = atosPanel(view.container)!;
        assert.equal(byAria(view.container, "Reentrar no pátio"), undefined, "o servidor recusaria: o botão não aparece");
        const link = elements(panel, (el) => el.getAttribute("data-acao") === "abrir-processo-de-retorno")[0];
        assert.equal(link?.getAttribute("href"), `/patios/processos/${NEW_PROCESS_ID}`);
        assert.match(text(panel), /Este veículo já voltou depois desta saída\. Abrir o processo de retorno/);
      } finally {
        await view.unmount();
      }
    });
  }
});

test("P-FICHA-REENTRAR-COM-RETORNO: sem liberação em curso, o quadro diz se ela não começou ou já terminou", async () => {
  const cases = [
    ["ACTIVE_CUSTODY", /A liberação ainda não foi aberta\./, /concluída|terminou/],
    ["RELEASED", /A liberação foi concluída\. Não há requisito pendente\./, /ainda não foi aberta/],
    ["RELEASED_BY_COURT", /Não há liberação em andamento: a custódia deste processo já terminou\./, /ainda não foi aberta/],
  ] as const;
  for (const appearance of ["A", "C"] as const) {
    for (const [status, wanted, refused] of cases) {
      seed(["impound:read"]);
      resetNet({ status, statusLabel: null });
      const view = await mount({ appearance });
      try {
        const box = elements(view.container, (el) => el.getAttribute("data-secao") === "falta-liberar")[0];
        assert.ok(box, `${appearance}/${status}: quadro da liberação`);
        assert.match(text(box), wanted, `${appearance}/${status}`);
        assert.doesNotMatch(text(box), refused, `${appearance}/${status}`);
      } finally {
        await view.unmount();
      }
    }
  }
});

// P-FICHA-PROCESSO-ESTOURA-LARGURA-390: a medida em 390px é a do navegador; aqui fica presa a causa (grade sem minmax e
// colunas fixas no próprio elemento, que nenhuma regra de tela estreita alcança).
test("P-FICHA-PROCESSO-ESTOURA-LARGURA-390: nas 3 aparências, as colunas da ficha obedecem à largura da tela", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    seed(["impound:read"]);
    resetNet({ status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa" });
    const view = await mount({ appearance });
    try {
      assert.ok(elements(view.container, (el) => (el.getAttribute("class") ?? "").split(" ").includes("dossie-ficha"))[0], appearance);
      const fixed = elements(view.container, (el) => /^(pat-kpi-row|pat-ab-detail-grid|dossie-ficha)/.test(el.getAttribute("class") ?? "") && Boolean((propsOf(el).style as { gridTemplateColumns?: string } | undefined)?.gridTemplateColumns));
      assert.deepEqual(fixed.map((el) => el.getAttribute("class")), [], `${appearance}: colunas presas no elemento`);
    } finally {
      await view.unmount();
    }
  }
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(css, /\n\.dossie-ficha,\n\.dossie-ficha \.page-stack \{\n  grid-template-columns: minmax\(0, 1fr\);/);
  const narrow = css.slice(css.indexOf("P-FICHA-PROCESSO-ESTOURA-LARGURA-390")).split("@media (max-width: 760px) {")[1]!.split("\n}")[0]!;
  for (const part of ["__mesa", ".pat-kpi-row--4", ".pat-kpi-row--5", ".pat-page-header__lead", ".ui-tabs"]) assert.ok(narrow.includes(part), part);
});
