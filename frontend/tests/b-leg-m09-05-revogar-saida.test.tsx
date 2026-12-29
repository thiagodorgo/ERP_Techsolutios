// B-LEG-M09-05 (P-M09-05-TELA-POS-SAIDA) — revogar a autorização de saída depois que o veículo já saiu: quem vê o botão, o que a
// janela explica, o pedido (o mesmo em toda nova tentativa), cada recusa em português, o retorno na ficha da saída e a origem
// na ficha do retorno. Contêiner real, rede dublada no contrato do servidor.
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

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

const TENANT_ID = "org-saida";
const PROCESS_ID = "550e8400-e29b-41d4-a716-446655440001";
const NEW_PROCESS_ID = "550e8400-e29b-41d4-a716-446655440002";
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

type Reply = { readonly status: number; readonly reason?: string; readonly body?: unknown; readonly offline?: boolean };
type Net = {
  status: string;
  statusLabel: string | null;
  events: unknown[];
  replies: Record<string, Reply>;
  /** A liberação que o servidor devolve; `null` = 404. */
  release: Record<string, unknown> | null;
  checks: unknown[];
  /** Segura a resposta do POST, para ver a tela enquanto grava. */
  hold: Promise<void> | null;
  posts: { readonly path: string; readonly body: Record<string, unknown> }[];
  /** O que o servidor já gravou quando a resposta se perde. */
  onLost: () => void;
};
const net: Net = { status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", events: [], replies: {}, release: null, checks: [], hold: null, posts: [], onLost: () => undefined };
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
      if (net.hold) await net.hold;
      const reply = net.replies[path];
      if (!reply) return apiError(405, "metodo_nao_previsto");
      if (reply.offline) {
        net.onLost();
        throw new TypeError("fetch failed");
      }
      if (reply.status >= 400) return apiError(reply.status, reply.reason ?? "erro");
      return json(reply.status, reply.body ?? { data: {} });
    }
    if (path === base) return json(200, { data: detail({ status: net.status, statusLabel: net.statusLabel }) });
    if (path === `/impound-processes/${NEW_PROCESS_ID}`) return json(200, { data: detail({ id: NEW_PROCESS_ID, status: "IN_REMOVAL", statusLabel: "Em remoção", enteredAt: null, originProcessId: PROCESS_ID }) });
    if (path.endsWith("/events")) return json(200, { items: path === `${base}/events` ? net.events : [] });
    if (path.endsWith("/verify")) return json(200, { data: { processId: PROCESS_ID, valid: true, eventCount: 3, headHash: "a".repeat(64), brokenAt: null, checkedAt: "2026-10-01T12:00:00.000Z" } });
    if (path.endsWith("/inspection")) return json(200, { data: INSPECTION });
    if (path.endsWith("/release")) return net.release ? json(200, { data: net.release, checks: net.checks }) : apiError(404, "release_not_found");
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

async function mount(options: { readonly appearance?: "A" | "B" | "C"; readonly processId?: string } = {}) {
  installFetch();
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [`/patios/processos/${options.processId ?? PROCESS_ID}`] },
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
const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const link = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "a" && text(el).trim() === label)[0];
const dialog = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog" && el.getAttribute("aria-label") === "Revogar a saída")[0];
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
  net.status = "RELEASED";
  net.statusLabel = "Liberado";
  net.events = [];
  net.replies = {};
  net.release = null;
  net.checks = [];
  net.hold = null;
  net.posts = [];
  net.onLost = () => undefined;
  Object.assign(net, over);
}

const REVERT_PATH = `/impound-processes/${PROCESS_ID}/release/revert`;
const ALL = ["impound:read", "impound:create", "impound:transition", "release:revert"];
const OPEN = "Revogar a saída";
const CONFIRM = "Confirmar e revogar";
const RETURN = "Abrir o processo de retorno";
const TECHNICAL = /\b(tenant|release|revert|reentry|payload|undefined|null|550e)/;
const LINKED = event(9, { newProcessId: NEW_PROCESS_ID, reentryId: "550e8400-e29b-41d4-a716-446655440003", reason: "ERROR_CORRECTION" });
const REVOKED = { data: { id: "rel-1", processId: PROCESS_ID, kind: "STANDARD", status: "COMPLETED" }, checks: [], approval: null, approvalUndo: null, returnProcessId: NEW_PROCESS_ID };

async function submit(container: MiniDomNode) {
  const form = elements(container, (el) => el.localName === "form" && el.hasAttribute("data-revogar-saida"))[0];
  assert.ok(form, "janela aberta");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
}

async function fill(container: MiniDomNode, reason = " Era de outro veículo ") {
  await typeInto(byId(container, "exit-revoke-reference"), " Ofício nº 12/2026 ");
  await typeInto(byId(container, "exit-revoke-reason"), reason);
}

test("revogar a saída: só com as três permissões, só com o veículo já saído", async () => {
  const cases: readonly (readonly [string, readonly string[], string, boolean])[] = [
    ["as três", ALL, "RELEASED", true],
    ["sem release:revert", ALL.filter((key) => key !== "release:revert"), "RELEASED", false],
    ["sem impound:transition", ALL.filter((key) => key !== "impound:transition"), "RELEASED", false],
    ["sem impound:create", ALL.filter((key) => key !== "impound:create"), "RELEASED", false],
    ["ainda no pátio", ALL, "ACTIVE_CUSTODY", false],
    ["saída por ordem judicial", ALL, "RELEASED_BY_COURT", false],
  ];
  for (const [name, permissions, status, expected] of cases) {
    seed(permissions);
    resetNet({ status, statusLabel: null });
    const view = await mount();
    assert.equal(Boolean(button(view.container, OPEN)), expected, name);
    await view.unmount();
  }
});

test("revogar a saída: a janela explica, manda o pedido e mostra o retorno com o link", async () => {
  seed(ALL);
  resetNet({ replies: { [REVERT_PATH]: { status: 200, body: REVOKED } } });
  const view = await mount();
  try {
    await press(button(view.container, OPEN));
    const shown = text(dialog(view.container)!);
    assert.match(shown, /O dinheiro já pago continua registrado/);
    assert.match(shown, /A saída original fica no histórico/);
    assert.match(shown, /Nasce um processo de retorno, ligado a este, que espera a chegada do veículo/);
    assert.doesNotMatch(shown, TECHNICAL);
    assert.equal(isDisabled(button(view.container, CONFIRM)), true, "sem motivo, o botão espera");
    await fill(view.container, "   ");
    assert.equal(isDisabled(button(view.container, CONFIRM)), true, "motivo só com espaços não vale");
    await submit(view.container);
    assert.equal(net.posts.length, 0, "nem pelo Enter");
    await fill(view.container);
    await submit(view.container);
    assert.equal(net.posts.length, 1);
    const { client_action_id: id, ...sent } = net.posts[0]!.body;
    assert.equal(net.posts[0]!.path, REVERT_PATH);
    assert.deepEqual(sent, { reason: "Era de outro veículo", reference: "Ofício nº 12/2026" });
    assert.match(String(id), UUID);
    assert.ok(!dialog(view.container), "a janela fecha");
    assert.ok(!button(view.container, OPEN), "não se revoga duas vezes");
    assert.match(text(view.container), /Saída revogada/);
    assert.equal(propsOf(link(view.container, RETURN)!).href, `/patios/processos/${NEW_PROCESS_ID}`);
    assert.equal(currentPath, `/patios/processos/${PROCESS_ID}`);
  } finally {
    await view.unmount();
  }
});

test("revogar a saída: nova tentativa repete a chave, mesmo fechando a janela; ato gravado sem resposta aparece na releitura", async () => {
  seed(ALL);
  resetNet({ replies: { [REVERT_PATH]: { status: 0, offline: true } } });
  const view = await mount();
  try {
    await press(button(view.container, OPEN));
    await fill(view.container);
    await submit(view.container);
    assert.match(text(dialog(view.container)!), /A resposta do servidor não chegou/);
    await press(button(view.container, "Voltar"));
    await press(button(view.container, OPEN));
    assert.equal(propsOf(byId(view.container, "exit-revoke-reason")!).value, " Era de outro veículo ", "o texto fica");
    net.replies = { [REVERT_PATH]: { status: 503, reason: "service_unavailable" } };
    await submit(view.container);
    assert.match(text(dialog(view.container)!), /A resposta do servidor não chegou/);
    net.replies = { [REVERT_PATH]: { status: 0, offline: true } };
    net.onLost = () => void (net.events = [LINKED]);
    await submit(view.container);
    assert.equal(net.posts.length, 3);
    assert.deepEqual(net.posts[1], net.posts[0], "o mesmo pedido, com a mesma chave");
    assert.deepEqual(net.posts[2], net.posts[0]);
    assert.ok(!dialog(view.container), "o retorno já existe: a janela dá lugar a ele");
    assert.ok(link(view.container, RETURN), "o retorno aparece com o link");
  } finally {
    await view.unmount();
  }
});

test("revogar a saída: cada recusa do servidor vira frase em português e guarda o que foi escrito", async () => {
  const refusals: readonly (readonly [number, string, RegExp])[] = [
    [400, "invalid_client_action_id", /Recarregue a página/],
    [400, "release_reason_required", /Informe o motivo/],
    [400, "release_reason_too_long", /no máximo 500/],
    [400, "release_reference_required", /Informe a referência/],
    [400, "release_reference_too_long", /no máximo 120/],
    [403, "return_process_forbidden", /não pode abrir processos/],
    [403, "actor_required", /sessão terminou/],
    [403, "screen_permission_required", /./],
    [403, "permission_denied", /Você não tem permissão para revogar a saída/],
    [404, "process_not_found", /não foi encontrado nos pátios em que você trabalha/],
    [404, "release_not_found", /Não há saída autorizada registrada/],
    [409, "release_authority_missing", /não tem uma autorização registrada/],
    [409, "release_authority_decision_missing", /não tem uma autorização registrada/],
    [409, "release_authority_self_revert", /Quem autorizou a saída não pode revogá-la/],
    [409, "release_already_revoked", /já foi revogada/],
    [409, "reentry_origin_already_reentered", /já tem um processo de retorno/],
    [409, "reentry_origin_not_exited", /data da saída/],
    [409, "reentry_origin_exit_missing", /data da saída/],
    [409, "reentry_yard_timezone_missing", /fuso horário/],
    [409, "revert_client_action_payload_mismatch", /registrado com outro texto/],
    [409, "reentry_client_action_payload_mismatch", /registrado com outro texto/],
    [409, "concurrent_custody_append", /Outra pessoa alterou este processo/],
  ];
  seed(ALL);
  resetNet();
  const view = await mount();
  try {
    await press(button(view.container, OPEN));
    await fill(view.container);
    for (const [status, reason, message] of refusals) {
      net.replies = { [REVERT_PATH]: { status, reason } };
      await submit(view.container);
      const alert = text(elements(dialog(view.container)!, (el) => el.getAttribute("role") === "alert")[0]!);
      assert.match(alert, message, reason);
      assert.doesNotMatch(alert, /[a-z]_[a-z]|mensagem interna/, reason);
      assert.doesNotMatch(alert, /não chegou/, `${reason}: recusa não é falta de resposta`);
      assert.equal(propsOf(byId(view.container, "exit-revoke-reason")!).value, " Era de outro veículo ");
    }
  } finally {
    await view.unmount();
  }
});

test("o retorno aparece na ficha da saída para quem só consulta, e a linha do tempo fala português", async () => {
  seed(["impound:read"]);
  resetNet({ events: [LINKED] });
  const view = await mount();
  try {
    assert.ok(link(view.container, RETURN), "o retorno aparece com o link");
    assert.ok(!button(view.container, OPEN), "o botão de revogar não aparece");
    assert.match(text(view.container), /Correção de erro/);
    assert.doesNotMatch(text(view.container), /ERROR_CORRECTION|550e8400/);
  } finally {
    await view.unmount();
  }
});

const EXITED = { ...REVOKED.data, kindLabel: "Restituição definitiva", statusLabel: "Concluída", releasedAt: "2026-10-05T18:44:55.000Z", settledTotal: "150.00" };
const RECEIPT = "Abrir comprovante de liberação";
const byAria = (root: MiniDomNode, label: string) => elements(root, (el) => el.getAttribute("aria-label") === label)[0];

test("veículo liberado: a data e o comprovante aparecem ao reabrir a ficha, nas três aparências, sem pendência", async () => {
  seed([...ALL, "release:process", "charging:read"]);
  resetNet({ release: EXITED });
  for (const appearance of ["A", "B", "C"] as const) {
    const view = await mount({ appearance });
    if (appearance === "B") await press(elements(view.container, (el) => el.getAttribute("role") === "tab" && text(el).includes("Débitos e liberação"))[0]);
    if (appearance === "C") await press(elements(view.container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === "liberacao")[0]);
    assert.match(text(view.container), /Restituição definitiva concluída em 05\/10\/2026/, appearance);
    assert.ok(byAria(view.container, RECEIPT), appearance);
    assert.doesNotMatch(text(view.container), /Consumar liberação/, appearance);
    if (appearance === "A") assert.match(text(view.container), /A liberação foi concluída\. Não há requisito pendente/);
    await view.unmount();
  }
});

test("veículo de volta ao pátio: a saída anterior não oferece comprovante, mesmo se vier na leitura", async () => {
  seed([...ALL, "release:process"]);
  for (const release of [null, EXITED]) {
    resetNet({ status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", release });
    const view = await mount();
    assert.ok(!byAria(view.container, RECEIPT), release ? "leitura atrasada" : "sem liberação");
    await view.unmount();
  }
});

test("saída revogada: a liberação é relida e o comprovante sai da tela", async () => {
  seed([...ALL, "release:process"]);
  resetNet({ release: EXITED, replies: { [REVERT_PATH]: { status: 200, body: REVOKED } } });
  const view = await mount();
  try {
    assert.ok(byAria(view.container, RECEIPT));
    await press(button(view.container, OPEN));
    await fill(view.container);
    net.release = null;
    await submit(view.container);
    assert.match(text(view.container), /Saída revogada/);
    assert.ok(!byAria(view.container, RECEIPT), "saída revogada não tem comprovante");
  } finally {
    await view.unmount();
  }
});

test("a liberação já concluída não volta a oferecer a conclusão enquanto a ficha não é relida", async () => {
  seed([...ALL, "release:process"]);
  resetNet({ status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento", release: EXITED });
  const view = await mount();
  try {
    assert.doesNotMatch(text(view.container), /Consumar liberação/);
    assert.ok(byAria(view.container, RECEIPT));
  } finally {
    await view.unmount();
  }
});

const OPEN_RELEASE = { ...REVOKED.data, kindLabel: "Restituição definitiva", status: "IN_PROGRESS", statusLabel: "Em andamento", version: "rel-1:1" };
const CHECK = { id: "chk-1", releaseId: "rel-1", code: "OUTRO_ITEM", label: "Item conferido", required: true, satisfied: false, note: null };

test("salvar um requisito não diz Consumando, e o servidor ocupado aparece com a orientação dele", async () => {
  seed([...ALL, "release:process", "charging:read"]);
  resetNet({
    status: "RELEASE_IN_PROGRESS",
    statusLabel: "Liberação em andamento",
    release: OPEN_RELEASE,
    checks: [CHECK],
    replies: { [`/impound-processes/${PROCESS_ID}/release/checks`]: { status: 503, reason: "authorization_context_busy" } },
  });
  let free!: () => void;
  net.hold = new Promise<void>((resolve) => { free = resolve; });
  const view = await mount();
  try {
    const box = elements(view.container, (el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
    await act(async () => void (propsOf(box!).onChange as (event: unknown) => void)({ target: { checked: true }, currentTarget: { checked: true } }));
    await settle();
    assert.match(text(view.container), /Salvando…/);
    assert.doesNotMatch(text(view.container), /Consumando/);
    assert.equal(isDisabled(byAria(view.container, "Consumar liberação")), true);
    free();
    await settle();
    assert.match(text(view.container), /O sistema está ocupado\. Tente de novo em instantes\./);
    assert.doesNotMatch(text(view.container), /Não foi possível concluir a ação de liberação/);
  } finally {
    free();
    await view.unmount();
  }
});

test("quem não vê os valores lê isso na liberação, sem pendência inventada nos débitos", async () => {
  seed(["impound:read"], ["Auditor"]);
  resetNet({ status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento", release: OPEN_RELEASE });
  const view = await mount();
  try {
    const card = elements(view.container, (el) => (el.getAttribute("aria-label") ?? "").startsWith("Débitos:"))[0];
    assert.equal(card?.getAttribute("aria-label"), "Débitos: sem acesso. Ir para a quitação");
    const row = elements(view.container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === "reconciliation_pending")[0];
    assert.match(text(row!), /Valor não disponível para o seu perfil/);
    assert.match(text(row!), /Sem acesso/);
    assert.doesNotMatch(text(row!), /Pendente|indisponível/);
  } finally {
    await view.unmount();
  }
});

test("a ficha do retorno mostra a origem, com o link, e não oferece revogar", async () => {
  seed(ALL);
  resetNet();
  const view = await mount({ processId: NEW_PROCESS_ID });
  try {
    assert.match(text(view.container), /Retorno do veículo depois de uma saída/);
    assert.equal(propsOf(link(view.container, "Abrir o processo de origem")!).href, `/patios/processos/${PROCESS_ID}`);
    assert.ok(!button(view.container, OPEN), "o botão de revogar não aparece");
  } finally {
    await view.unmount();
  }
  const origin = await mount();
  assert.ok(!link(origin.container, "Abrir o processo de origem"), "processo comum não tem origem");
  await origin.unmount();
});
