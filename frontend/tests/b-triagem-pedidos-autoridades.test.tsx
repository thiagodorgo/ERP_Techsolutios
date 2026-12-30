import assert from "node:assert/strict";
import test, { after } from "node:test";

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
const { PedidosAutoridadePage } = await import("../src/modules/patios/requests/pages/PedidosAutoridadePage");
const { mergeCandidates } = await import("../src/modules/patios/requests/components/MergeRequestModal");
const { actionMessage, adaptDetail, formOf, missingIn, triagePatch } = await import("../src/modules/patios/requests/requests.adapter");
const { indicatorCounts, matchesFilters, queryFor, NO_YARD } = await import("../src/modules/patios/requests/requests.logic");
const { ApiError } = await import("../src/services/api/client");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
const settle = async () => {
  for (let round = 0; round < 10; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const YARD = "00000000-0000-4000-8000-0000000000a1";
const SERVICE = "00000000-0000-4000-8000-0000000000b1";
const CALL = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

function item(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    plate: "ABC1D23",
    ownerName: null,
    vehicleModel: "Sedan",
    vehicleColor: null,
    status: "OPEN",
    pendingFields: ["owner_name", "vehicle_color", "yard", "service"],
    hasNewInfo: false,
    joinedCount: 1,
    requestedAt: "2026-12-20T12:00:00.000Z",
    receivedAt: null,
    updatedAt: "2026-12-20T12:00:00.000Z",
    authorityName: "Polícia Rodoviária",
    authorityUnitName: "Posto 3",
    workOrderId: null,
    yardId: null,
    yardName: null,
    ...extra,
  };
}

const FIRST = item(CALL);
const SECOND = item(OTHER, { plate: "XYZ9K88", hasNewInfo: true, yardId: YARD, yardName: "Pátio Norte", pendingFields: [] });
const DETAIL = {
  ...FIRST,
  requester: { authorityName: "Polícia Rodoviária", agentName: "Agente Sintético", registrationNumber: "123" },
  original: { fields: { plate: "abc-1d23", freeText: "Na marginal" }, truncatedFields: [] },
  joined: [],
  joinedHiddenCount: 1,
  serviceCatalogId: null,
  latitude: null,
  longitude: null,
};

const calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
let listStatus = 200;
let triageConflict = false;
let loseReceiveResponse = false;
let detailVersion = DETAIL.updatedAt;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  calls.push({ method, url, body });
  if (url.includes("/geo/cep/")) return json(200, { data: { cep: "01001-000", logradouro: "Praça da Sé", complemento: "", bairro: "Sé", cidade: "São Paulo", uf: "SP", ibge: "3550308" } });
  if (url.includes(`/authority-removals/${CALL}/options`)) return json(200, { data: { yards: [{ id: YARD, name: "Pátio Norte" }], services: [{ id: SERVICE, name: "Remoção leve" }] } });
  if (url.includes(`/authority-removals/${CALL}/triage`)) {
    if (triageConflict) {
      triageConflict = false;
      detailVersion = "2026-12-20T13:00:00.000Z";
      return json(409, { error: { code: "AUTHORITY_REMOVAL_CONFLICT", reason: "request_changed", message: "changed" } });
    }
    return json(200, { data: { ...DETAIL, ...body, updatedAt: detailVersion } });
  }
  if (url.includes(`/authority-removals/${CALL}/receive`)) {
    if (loseReceiveResponse) {
      loseReceiveResponse = false;
      throw new TypeError("Resposta do aceite perdida");
    }
    return json(200, { data: { ...DETAIL, status: "RECEIVED", workOrderId: "os-1" } });
  }
  if (url.includes(`/authority-removals/${CALL}`)) return json(200, { data: { ...DETAIL, updatedAt: detailVersion } });
  if (url.includes("/authority-removals?")) {
    if (listStatus !== 200) return json(listStatus, { error: { code: "FORBIDDEN", reason: "permission_required", message: "x" } });
    const items = url.includes("pending=true") ? [FIRST] : [FIRST, SECOND];
    return json(200, { data: items, pagination: { total: items.length, limit: 200, offset: 0 } });
  }
  return json(599, { error: { code: "SEM_ROTA", reason: "sem_rota", message: url } });
}) as typeof fetch;

function ChangeOrganization() {
  const { activeContext, setActiveContext } = useTenantContext();
  return h("button", {
    onClick: () => {
      if (activeContext) setActiveContext({ ...activeContext, tenantId: "outra-organizacao" });
    },
  }, "Trocar organização de teste");
}

async function mountPage(permissions: string[], withOrganizationSwitch = false) {
  dom.storage.clear();
  dom.intervals.length = 0;
  calls.length = 0;
  setStoredSessionPermissions({ ...mockSession, user: { ...mockSession.user, roles: [] } }, permissions);
  dom.win.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId: "org-pedidos", tenantName: "Organização Sintética", tenantStatus: "active", branchId: "fil-01", branchName: "Matriz", role: "Gestor", permissions, enabledModules: ["patios"], scope: "tenant" }),
  );
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/patios/pedidos"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, withOrganizationSwitch ? h(ChangeOrganization) : null, h(PedidosAutoridadePage)))) as never) as never);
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

const button = (root: MiniDomElement, name: RegExp) => elements(root, (el) => el.localName === "button" && name.test(el.getAttribute("aria-label") ?? text(el).trim()))[0];
const rows = (root: MiniDomElement) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") !== null);
const control = (root: MiniDomElement, label: RegExp) => {
  const field = elements(root, (el) => el.localName === "label" && label.test(text(el)) && elements(el, (child) => child.localName === "input" || child.localName === "select").length > 0)[0];
  assert.ok(field, `campo ${label}`);
  return elements(field, (el) => el.localName === "input" || el.localName === "select")[0]!;
};
const fire = async (el: MiniDomElement, handler: "onClick" | "onChange", value?: string) => {
  assert.ok(el, `elemento ausente (${handler} ${value ?? ""})`);
  await act(async () => {
    (propsOf(el)[handler] as (event: unknown) => void)({ target: { value }, stopPropagation: () => undefined, preventDefault: () => undefined });
  });
  await settle();
};

const READ_AND_RECEIVE = ["authority_removals:read", "authority_removals:receive"];

test("lista: indicadores com o número do servidor filtram a fila, e o filtro sai com um clique", async () => {
  const { container, unmount } = await mountPage(READ_AND_RECEIVE);
  assert.equal(rows(container).length, 2);
  assert.match(text(button(container, /^Novos$/)), /^2Novos/);
  assert.match(text(button(container, /^Com informação nova$/)), /^1/);
  assert.match(text(button(container, /^Sem pátio definido$/)), /^1/);
  await fire(button(container, /^Sem pátio definido$/), "onClick");
  assert.equal(rows(container).length, 1);
  assert.match(text(container), /Filtro: Sem pátio definido/);
  await fire(button(container, /^Limpar o filtro$/), "onClick");
  assert.equal(rows(container).length, 2);
  assert.doesNotMatch(text(container), /tenant|removal|Recusar/i);
  await unmount();
});

test("detalhe: o que falta fica destacado, só a contagem do outro pátio aparece, e o 409 mantém o que foi digitado", async () => {
  const { container, unmount } = await mountPage(READ_AND_RECEIVE);
  await fire(rows(container)[0]!, "onClick");
  assert.match(text(container), /Há informação de outro pátio \(1\)/);
  assert.match(text(container), /Falta para aceitar: Pátio, Serviço, Proprietário, Cor, Local\./);
  assert.equal(propsOf(button(container, /Aceitar pedido/)).disabled, true);
  assert.equal(button(container, /Recusar|Cancelar pedido/), undefined);

  await fire(control(container, /^Proprietário/), "onChange", "Maria Sintética");
  triageConflict = true;
  await fire(button(container, /^Salvar$/), "onClick");
  assert.match(text(container), /o que você digitou foi mantido/);
  assert.equal(propsOf(control(container, /^Proprietário/)).value, "Maria Sintética");
  assert.equal(propsOf(button(container, /^Salvar$/)).disabled, true);
  await fire(button(container, /^Descartar rascunho$/), "onClick");
  await fire(control(container, /^Proprietário/), "onChange", "Maria Sintética");
  await fire(control(container, /^Cor/), "onChange", "Prata");
  await fire(control(container, /^Pátio/), "onChange", YARD);
  await fire(control(container, /^Serviço/), "onChange", SERVICE);
  await fire(control(container, /^Endereço da remoção/), "onChange", "\u200B");
  assert.equal(propsOf(button(container, /Aceitar pedido/)).disabled, true);
  await fire(control(container, /^Endereço da remoção/), "onChange", "Praça São João");
  assert.equal(propsOf(button(container, /Aceitar pedido/)).disabled, false);
  loseReceiveResponse = true;
  await fire(button(container, /Aceitar pedido/), "onClick");
  assert.match(text(container), /Dados salvos, mas o pedido não foi aceito/);
  await fire(button(container, /Aceitar pedido/), "onClick");
  const confirmation = text(container);
  await unmount();
  const patches = calls.filter((call) => call.method === "PATCH");
  assert.equal(patches.length, 2, "o reenvio não repete a triagem já gravada");
  const patch = patches.at(-1)!;
  assert.deepEqual(patch.body, { expectedUpdatedAt: detailVersion, yardId: YARD, serviceCatalogId: SERVICE, ownerName: "Maria Sintética", vehicleColor: "Prata", address: "Praça São João" });
  const attempts = calls.filter((call) => call.method === "POST" && call.url.endsWith("/receive"));
  const clientActionId = attempts[0]?.body?.client_action_id;
  assert.equal(typeof clientActionId, "string", "o primeiro aceite envia uma chave");
  assert.match(String(clientActionId), /^[A-Za-z0-9._:-]{8,128}$/);
  assert.deepEqual(attempts.map(({ body }) => body), [
    { expectedUpdatedAt: detailVersion, client_action_id: clientActionId },
    { expectedUpdatedAt: detailVersion, client_action_id: clientActionId },
  ], "o reenvio mantém a chave e a versão vista");
  assert.match(confirmation, /Pedido aceito/);
});

test("reabrir filtros avançados mantém a situação disponível na lista", async () => {
  const { container, unmount } = await mountPage(READ_AND_RECEIVE);
  const byId = (id: string) => elements(container, (el) => el.getAttribute("id") === id)[0];
  try {
    assert.ok(byId("pedidos-situacao"));
    assert.equal(byId("pedidos-de"), undefined, "período fica recolhido ao abrir a página");
    await fire(button(container, /^Filtrar$/), "onClick");
    assert.ok(byId("pedidos-de"), "período aparece ao abrir os filtros");
    await fire(button(container, /^Filtrar$/), "onClick");
    assert.equal(byId("pedidos-de"), undefined);
    assert.ok(byId("pedidos-situacao"));
  } finally {
    await unmount();
  }
});

test("reabrir não reaproveita um rascunho como se fosse da versão nova", async () => {
  const originalVersion = detailVersion;
  const { container, unmount } = await mountPage(READ_AND_RECEIVE);
  try {
    await fire(rows(container)[0]!, "onClick");
    await fire(control(container, /^Proprietário/), "onChange", "Pessoa do rascunho");
    await fire(rows(container)[0]!, "onClick");
    detailVersion = "2026-12-20T14:00:00.000Z";
    await fire(rows(container)[0]!, "onClick");
    assert.match(text(container), /O pedido mudou enquanto você editava/);
    assert.equal(propsOf(button(container, /^Salvar$/)).disabled, true);
    assert.equal(propsOf(button(container, /^Aceitar pedido$/)).disabled, true);
    assert.equal(propsOf(control(container, /^Proprietário/)).value, "Pessoa do rascunho");
    await fire(button(container, /^Descartar rascunho$/), "onClick");
    assert.equal(propsOf(control(container, /^Proprietário/)).value, "");
    assert.ok(!calls.some((call) => call.method === "PATCH" || call.method === "POST"));
  } finally {
    detailVersion = originalVersion;
    await unmount();
  }
});

test("a falha ao carregar outra organização não mantém a lista nem o rascunho anterior", async () => {
  const { container, unmount } = await mountPage(READ_AND_RECEIVE, true);
  try {
    await fire(rows(container)[0]!, "onClick");
    await fire(control(container, /^Proprietário/), "onChange", "Rascunho da organização de teste");
    listStatus = 500;
    await fire(button(container, /^Trocar organização de teste$/), "onClick");
    assert.match(text(container), /Não foi possível carregar os pedidos/);
    assert.equal(rows(container).length, 0);
    assert.equal(button(container, /^Aceitar pedido$/), undefined);
  } finally {
    listStatus = 200;
    await unmount();
  }
});

test("juntar manda a versão vista do pedido e a do pedido de destino", async () => {
  const stub = globalThis.fetch;
  const targetVersion = "2026-12-20T15:00:00.000Z";
  let sent: unknown = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/merge")) {
      sent = JSON.parse(String(init?.body));
      return json(200, { data: DETAIL });
    }
    if (url.includes("/authority-removals?")) return json(200, { data: [FIRST, item(OTHER, { updatedAt: targetVersion })], pagination: { total: 2, limit: 200, offset: 0 } });
    return stub(input, init);
  }) as typeof fetch;
  try {
    const { container, unmount } = await mountPage(READ_AND_RECEIVE);
    await fire(rows(container)[0]!, "onClick");
    await fire(button(container, /Juntar com outro pedido/), "onClick");
    const radio = elements(container, (el) => el.localName === "input" && propsOf(el).name === "pedido-destino" && propsOf(el).checked === false)[0]!;
    await fire(radio, "onChange", OTHER);
    await fire(button(container, /Juntar pedidos/), "onClick");
    assert.deepEqual(sent, { targetCallId: OTHER, expectedUpdatedAt: detailVersion, targetExpectedUpdatedAt: targetVersion });
    await unmount();
  } finally {
    globalThis.fetch = stub;
  }
});

test("CEP na triagem: endereço, cidade e UF entram juntos, e o que foi digitado fica", async () => {
  const empty = await mountPage(READ_AND_RECEIVE);
  await fire(rows(empty.container)[0]!, "onClick");
  await fire(control(empty.container, /^CEP/), "onChange", "01001000");
  assert.equal(propsOf(control(empty.container, /^Endereço da remoção/)).value, "Praça da Sé, Sé");
  assert.equal(propsOf(control(empty.container, /^Cidade/)).value, "São Paulo");
  assert.equal(propsOf(control(empty.container, /^UF/)).value, "SP");
  await empty.unmount();

  const typed = await mountPage(READ_AND_RECEIVE);
  await fire(rows(typed.container)[0]!, "onClick");
  await fire(control(typed.container, /^Cidade/), "onChange", "Cidade digitada");
  await fire(control(typed.container, /^CEP/), "onChange", "01001000");
  assert.equal(propsOf(control(typed.container, /^Endereço da remoção/)).value, "Praça da Sé, Sé");
  assert.equal(propsOf(control(typed.container, /^Cidade/)).value, "Cidade digitada");
  assert.equal(propsOf(control(typed.container, /^UF/)).value, "SP");
  await typed.unmount();
});

test("permissão: quem só lê vê o detalhe sem formulário nem ações; 403 vira acesso não permitido; vazio de filtro", async () => {
  const reader = await mountPage(["authority_removals:read"]);
  await fire(rows(reader.container)[0]!, "onClick");
  assert.match(text(reader.container), /O que o órgão informou/);
  assert.equal(button(reader.container, /Salvar|Aceitar|Juntar/), undefined);
  assert.ok(!calls.some((call) => call.url.endsWith("/options")), "sem a chave de receber não pede as opções");
  await reader.unmount();

  listStatus = 403;
  const denied = await mountPage(["authority_removals:read"]);
  assert.match(text(denied.container), /Acesso não permitido/);
  await denied.unmount();
  listStatus = 200;
});

test("regras: consulta por indicador, números só com a fila inteira, filtros, patch e juntar", () => {
  assert.deepEqual(queryFor("novos", ""), { status: "OPEN" });
  assert.deepEqual(queryFor("incompletos", ""), { pending: true });
  assert.deepEqual(queryFor(null, "CANCELLED"), { status: "CANCELLED" });

  const one = (extra: Record<string, unknown>) => ({ ...item(CALL), ...extra }) as never;
  const cut = indicatorCounts({ items: [one({})], total: 500 }, { items: [one({ hasNewInfo: true })], total: 500 }, { items: [], total: 7 });
  assert.deepEqual(cut, { novos: 500, informacao: null, semPatio: null, incompletos: 7 });

  assert.equal(matchesFilters(one({}), { yardId: NO_YARD, from: "", to: "" }), true);
  assert.equal(matchesFilters(one({ yardId: YARD }), { yardId: NO_YARD, from: "", to: "" }), false);
  assert.equal(matchesFilters(one({}), { yardId: "", from: "2026-12-21", to: "" }), false);

  const detail = adaptDetail({ data: DETAIL });
  const base = formOf(detail, { yards: [], services: [] });
  assert.equal(triagePatch(base, base, detail.updatedAt), null);
  assert.deepEqual(triagePatch(base, { ...base, plate: "" }, "v"), { expectedUpdatedAt: "v", plate: null });
  assert.deepEqual(missingIn(base, detail), ["yard", "service", "owner_name", "vehicle_color", "location"]);
  assert.deepEqual(missingIn(base, { ...detail, latitude: 0, longitude: 0 }), ["yard", "service", "owner_name", "vehicle_color"]);
  assert.deepEqual(missingIn(base, { ...detail, locationNote: "Praça São João" }), ["yard", "service", "owner_name", "vehicle_color"]);
  assert.equal(formOf({ ...detail, yardId: YARD }, { yards: [], services: [] }).yardId, "", "pátio que deixou de valer fica para escolher de novo");

  const candidates = [one({ id: CALL }), one({ id: OTHER, plate: "XYZ9K88" }), one({ id: "3", plate: "ABC1D23" })];
  assert.deepEqual(mergeCandidates(detail, candidates).map((entry) => entry.id), ["3"]);

  for (const reason of ["request_changed", "call_already_received", "call_has_work_order", "open_request_same_plate", "triage_incomplete", "merge_plate_mismatch", "yard_not_found", "service_not_found", "plate_invalid"]) {
    const message = actionMessage(new ApiError(409, "x", "CODE", reason));
    assert.doesNotMatch(message, /_|recusou/, reason);
  }
});

test("a situação fica na fila e pátio e período abrem pelo comando Filtrar", async () => {
  const { container, unmount } = await mountPage(READ_AND_RECEIVE);
  const field = (id: string) => elements(container, (item) => item.getAttribute("id") === id);
  try {
    assert.equal(field("pedidos-situacao").length, 1);
    assert.equal(field("pedidos-patio").length, 0);
    await fire(button(container, /^Filtrar$/), "onClick");
    assert.equal(field("pedidos-patio").length, 1);
    assert.equal(field("pedidos-de").length, 1);
    await fire(button(container, /^Filtrar$/), "onClick");
    assert.equal(field("pedidos-de").length, 0);
  } finally {
    await unmount();
  }
});
