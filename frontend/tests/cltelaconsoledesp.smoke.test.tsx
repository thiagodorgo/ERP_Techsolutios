import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { calculateDispatchesSummary } from "../src/modules/operations/dispatches/dispatches.adapter";
import { inDispatchGroup, type DispatchGroup } from "../src/modules/operations/dispatches/dispatches-view.logic";
import type { DispatchListItem } from "../src/modules/operations/dispatches/dispatches.types";
import { elements, installMiniDom, propsOf, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3E — Despachos e Console Dispatcher na referência aprovada, com as peças, as cores e os estados do
// padrão. As telas são montadas de verdade, com a resposta do servidor dublada.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const AT = "2026-12-20T12:00:00.000Z";
const OPERATOR_NAMES: Record<string, string> = {
  "op-a": "Pessoa operadora Alfa",
  "op-b": "Pessoa operadora Beta",
  "op-novo": "Nova pessoa operadora",
  "op-z": "Pessoa operadora Zeta",
};
const dispatch = (n: number, status: string, extra: Record<string, unknown> = {}) => ({
  id: `d-${n}`, workOrderId: `wo-${n}`, operatorUserId: n % 2 ? "op-a" : "op-b", operatorName: OPERATOR_NAMES[n % 2 ? "op-a" : "op-b"], status, observation: `Obs ${n}`, reason: null, createdAt: AT, updatedAt: AT, ...extra,
});
const DISPATCHES = [
  dispatch(1, "assigned"), dispatch(2, "accepted"), dispatch(3, "reassigned"), dispatch(4, "on_route"), dispatch(5, "arrived"),
  dispatch(6, "in_service"), dispatch(7, "completed"), dispatch(8, "cancelled", { reason: "Cliente desistiu" }), dispatch(9, "failed"), dispatch(10, "draft"),
];
const PRIORITY: Record<string, string> = { "wo-1": "urgent", "wo-4": "urgent", "wo-7": "urgent" };
const WORK_ORDERS = DISPATCHES.map((item, index) => ({
  id: item.workOrderId, code: `OS-10${index}`, title: `Remoção ${index}`, status: "open", priority: PRIORITY[item.workOrderId] ?? "medium", createdAt: AT, updatedAt: AT,
}));

const WRITE = ["field_dispatch:create", "field_dispatch:update", "field_dispatch:cancel", "field_dispatch:reassign"];
const READ = ["field_dispatch:read", "work_orders:read"];
const PICKER_READ = "users.read";
const CONSOLE = [...READ, "dashboard:read", "field_location:read"];
type Mode = "ok" | "hang" | number;

function associatedForm(button: MiniDomElement): MiniDomElement {
  const owner = button.getAttribute("form");
  const form = button.closest("form") ?? elements(button.ownerDocument!, el => el.localName === "form" && el.getAttribute("id") === owner)[0];
  assert.ok(form, "o botão está associado ao formulário");
  return form;
}

async function montar(cenario: { page?: "despachos" | "console"; permissions?: readonly string[]; peopleStatus?: number; mode?: Mode; url?: string; items?: typeof DISPATCHES } = {}) {
  const server = {
    mode: cenario.mode ?? ("ok" as Mode),
    detail: "ok" as Mode,
    items: cenario.items ?? DISPATCHES,
    reads: [] as string[],
    writes: [] as { url: string; method: string; body: Record<string, unknown> }[],
    writeStatus: 200,
    held: null as null | Promise<void>,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
    if (url.includes("/auth/refresh")) return json({ error: { message: "sessão encerrada" } }, 401);
    if (method !== "GET") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      server.writes.push({ url, method, body });
      if (server.held) await server.held;
      if (server.writeStatus !== 200) return json({ error: { code: "X", reason: "x", message: "corpo cru" } }, server.writeStatus);
      const id = /dispatches\/([^/]+)/.exec(url)?.[1];
      const base = server.items.find((item) => item.id === id) ?? dispatch(99, "assigned");
      const operatorId = typeof body.operatorUserId === "string" ? body.operatorUserId : base.operatorUserId;
      const next = { ...base, ...body, operatorName: OPERATOR_NAMES[operatorId], updatedAt: new Date().toISOString() } as (typeof DISPATCHES)[number];
      server.items = id ? server.items.map((item) => (item.id === id ? next : item)) : [...server.items, next];
      return json({ data: next });
    }
    server.reads.push(url);
    if (server.mode === "hang") return new Promise<Response>(() => {});
    if (server.mode !== "ok") return json({ error: { message: "falhou" } }, server.mode);
    const one = /\/operations\/dispatches\/([^/?]+)$/.exec(url)?.[1];
    if (one) {
      if (server.detail !== "ok") return json({ error: { message: "falhou" } }, server.detail as number);
      const item = server.items.find((entry) => entry.id === one)!;
      return json({ data: { ...item, acceptedAt: "2026-12-20T13:00:00.000Z", timeline: [{ id: "e1", dispatchId: one, workOrderId: item.workOrderId, eventType: "dispatch_created", fromStatus: null, toStatus: "assigned", actorUserId: null, message: "Despacho operacional criado.", createdAt: AT }] } });
    }
    if (url.includes("/operations/dispatches")) {
      const params = new URL(url, "http://erp.invalid").searchParams;
      const limit = Number(params.get("limit") ?? 20);
      const offset = Number(params.get("offset") ?? 0);
      const enriched = server.items.map((item) => {
        const order = WORK_ORDERS.find((entry) => entry.id === item.workOrderId);
        return {
          ...item, workOrderCode: order?.code, workOrderTitle: order?.title, workOrderStatus: order?.status,
          priority: (order?.priority ?? "medium") as DispatchListItem["priority"],
          status: item.status as DispatchListItem["status"],
        };
      });
      const search = params.get("search")?.toLowerCase();
      const base = enriched.filter((item) =>
        (!params.get("workOrderId") || item.workOrderId === params.get("workOrderId"))
        && (!params.get("operatorUserId") || item.operatorUserId === params.get("operatorUserId"))
        && (!params.get("priority") || item.priority === params.get("priority"))
        && (!params.get("status") || item.status === params.get("status"))
        && (!search || [item.id, item.workOrderCode, item.workOrderTitle, item.observation].some((value) => value?.toLowerCase().includes(search))),
      );
      const filtered = base.filter((item) => inDispatchGroup(item, (params.get("group") ?? "all") as DispatchGroup));
      return json({
        items: filtered.slice(offset, offset + limit),
        pagination: { limit, offset, total: filtered.length },
        summary: calculateDispatchesSummary(base),
      });
    }
    const path = new URL(url, "http://erp.invalid");
    if (path.pathname.endsWith("/users/options")) {
      if (cenario.peopleStatus) return json({ error: { message: "recusado" } }, cenario.peopleStatus);
      const term = path.searchParams.get("search")?.toLowerCase() ?? "";
      return json({ data: Object.entries(OPERATOR_NAMES)
        .filter(([, name]) => name.toLowerCase().includes(term))
        .map(([id, name]) => ({ id, name, active: true, hasTeam: false })) });
    }
    if (path.pathname.endsWith("/work-orders")) {
      const term = path.searchParams.get("dispatchSearch")?.toLowerCase();
      const items = !term ? WORK_ORDERS : WORK_ORDERS.filter((item) =>
        item.code.toLowerCase().includes(term) || (term === "abc1d23" && item.id === "wo-1"),
      );
      return json({ items, pagination: { limit: 20, offset: 0, total: items.length } });
    }
    if (url.includes("/dashboard/summary")) return json({ data: { workOrders: { total: 10, byStatus: { open: 7 }, overdue: 0 } } });
    if (url.includes("/operations/vehicle-assignments")) return json({ items: [] });
    if (url.includes("/field-locations/latest")) return json({ items: [] });
    return json({ data: null });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const Page = cenario.page === "console"
    ? (await import("../src/modules/dispatch/pages/DispatchConsolePage")).DispatchConsolePage
    : (await import("../src/modules/operations/dispatches/pages/OperationsDispatchesPage")).OperationsDispatchesPage;

  const permissions = [...(cenario.permissions ?? [...READ, ...WRITE, PICKER_READ])];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
  }));
  intervals.length = 0;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[cenario.url ?? "/operations/dispatches"]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.trim().startsWith(texto))[0];
  const cards = () => all((el) => el.getAttribute("data-despacho") !== null);
  const ids = () => cards().map((el) => el.getAttribute("data-despacho"));
  const abrir = (id: string) => elements(cards().find((el) => el.getAttribute("data-despacho") === id)!, (el) => el.localName === "button")[0]!;
  const kpi = (label: string) => byClass("pat-kpi").find((el) => el.getAttribute("aria-label") === label)!;
  const valor = (label: string) => elements(kpi(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const detalhes = () => all((el) => el.getAttribute("data-detalhe") !== null);
  const estado = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const clicar = async (alvo: MiniDomElement | undefined) => {
    assert.ok(alvo, "o alvo do clique existe");
    await act(async () => {
      if (alvo.getAttribute("type") === "submit") {
        const submit = propsOf(associatedForm(alvo)).onSubmit as (event: { preventDefault(): void }) => void;
        if (!propsOf(alvo).disabled) submit({ preventDefault() {} });
      } else {
        alvo.click();
      }
    });
    await esperar();
  };
  const segundoPlano = async (mode: Mode) => {
    server.mode = mode;
    await act(async () => { for (const interval of intervals) interval.fn?.(); });
    await esperar();
  };
  const mudar = async (rotulo: string, value: string) => {
    const field = all((el) => el.localName === "label" && el.textContent.startsWith(rotulo))[0]!;
    const input = elements(field, (el) => ["input", "select", "textarea"].includes(el.localName))[0]!;
    await act(async () => { (propsOf(input).onChange as (e: unknown) => void)({ target: { value } }); });
  };
  const busca = async (rotulo: string, termo: string) => {
    await mudar(rotulo, termo);
    await act(async () => { await new Promise<void>((resolve) => window.setTimeout(resolve, 0)); });
    await esperar();
  };
  const cliqueDuplo = async (alvo: MiniDomElement) => {
    assert.equal(propsOf(alvo).disabled, false);
    await act(async () => {
      const enviar = propsOf(associatedForm(alvo)).onSubmit as (event: { preventDefault(): void }) => void;
      enviar({ preventDefault() {} });
      enviar({ preventDefault() {} });
    });
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { all, byClass, botao, cards, ids, abrir, kpi, valor, detalhes, estado, clicar, segundoPlano, mudar, busca, cliqueDuplo, esperar, fechar, server, texto: () => container.textContent };
}

test("despachos: volta à página anterior quando a próxima falha", async () => {
  const tela = await montar({ items: [...DISPATCHES, ...Array.from({ length: 11 }, (_, i) => dispatch(i + 11, "assigned"))] });
  try {
    assert.equal(tela.cards().length, 20);
    tela.server.mode = 503;
    await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Próxima página")[0]);
    assert.match(tela.texto(), /Não foi possível carregar os despachos/);
    tela.server.mode = "ok";
    await tela.clicar(tela.botao("Anterior"));
    assert.equal(tela.cards().length, 20);
    assert.ok(tela.server.reads.at(-1)?.includes("offset=0"));
  } finally {
    await tela.fechar();
  }
});


test("despachos: cabeçalho, quatro números e um cartão por despacho com a trilha, como na referência", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("pat-page-header").length, 1);
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.match(tela.byClass("pat-page-header__title")[0]!.textContent, /^Despachos\s*AO VIVO$/);
  assert.equal(tela.byClass("pat-kpi-row--4").length, 1);
  assert.equal(tela.all((el) => el.localName === "table").length, 0);
  assert.equal(tela.cards().length, 10);
  const trilha = (id: string) => elements(tela.abrir(id), (el) => el.getAttribute("data-trilha") !== null)[0]!.getAttribute("data-trilha");
  assert.deepEqual(["d-10", "d-1", "d-3", "d-4", "d-7", "d-8", "d-9"].map(trilha), ["0", "1", "1", "3", "6", "encerrado", "encerrado"]);
  assert.match(tela.abrir("d-4").textContent, /OS-103.*Remoção 3.*3\/6 etapas.*50%/);
  assert.match(tela.abrir("d-8").textContent, /Encerrado sem conclusão/);
  assert.doesNotMatch(tela.texto(), /parada|chega em|workOrderId|dispatch_created/i);
  await tela.fechar();
});

test("despachos: as somas são as de antes, e cada cartão filtra o número que mostra", async () => {
  const { calculateDispatchesSummary } = await import("../src/modules/operations/dispatches/dispatches.adapter");
  const items = DISPATCHES.map((item) => ({ ...item, priority: PRIORITY[item.workOrderId] ?? "medium" })) as unknown as DispatchListItem[];
  const antes = calculateDispatchesSummary(items);
  const tela = await montar();
  for (const [label, soma] of [["Aguardando saída", antes.assigned], ["Em trânsito", antes.inRoute], ["Concluídos", antes.completed], ["Urgentes", antes.urgent]] as const) {
    assert.equal(tela.valor(label), String(soma), label);
    await tela.clicar(tela.kpi(label));
    assert.equal(tela.cards().length, soma, label);
    assert.equal(tela.kpi(label).getAttribute("aria-pressed"), "true");
    assert.ok(tela.texto().includes(`Filtro: ${label}`));
    await tela.clicar(tela.kpi(label));
    assert.equal(tela.cards().length, 10);
  }
  await tela.clicar(tela.botao("Filtrar"));
  for (const [label, soma] of [["Todos", antes.total], ["Aguardando saída", antes.assigned], ["Em trânsito", antes.inRoute], ["Em atendimento", antes.inService], ["Concluídos", antes.completed], ["Cancelados", antes.cancelled], ["Urgentes", antes.urgent]] as const) {
    const aba = tela.byClass("pat-os-tab").find((el) => el.textContent.startsWith(label));
    assert.equal(aba?.textContent, `${label} · ${soma}`);
    await tela.clicar(aba);
    assert.equal(tela.cards().length, soma, label);
  }
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.cards().length, 10);
  await tela.fechar();
});

test("despachos: o indicador e a paginação refletem o total do servidor; o endereço com a OS filtra", async () => {
  const items = Array.from({ length: 57 }, (_, index) => dispatch(index + 1, "assigned"));
  const cortada = await montar({ items });
  assert.equal(cortada.valor("Aguardando saída"), "57");
  assert.match(cortada.texto(), /1–20 de 57/);
  assert.equal(cortada.all((el) => el.getAttribute("aria-label") === "Próxima página").length, 1);
  await cortada.fechar();
  const daOs = await montar({ url: "/operations/dispatches?workOrderId=wo-4&operatorUserId=op-b" });
  assert.deepEqual(daOs.ids(), ["d-4"]);
  assert.match(daOs.texto(), /Filtro: ordem de serviço escolhida/);
  assert.match(daOs.texto(), /Criar despacho/);
  await daOs.fechar();
});

test("despachos: o cartão abre o detalhe logo abaixo, um por vez, com as propriedades e o histórico", async () => {
  const tela = await montar();
  assert.equal(tela.abrir("d-1").localName, "button");
  await tela.clicar(tela.abrir("d-1"));
  assert.equal(tela.abrir("d-1").getAttribute("aria-expanded"), "true");
  const texto = tela.detalhes()[0]!.textContent;
  for (const parte of ["OS-100", "Remoção 0", "Pessoa operadora Alfa", "Atribuído", "Urgente", "Obs 1", "Não informado", "Despacho operacional criado."]) assert.ok(texto.includes(parte), parte);
  await tela.clicar(tela.abrir("d-8"));
  assert.equal(tela.detalhes().length, 1);
  assert.match(tela.detalhes()[0]!.textContent, /Cliente desistiu/);
  await tela.clicar(tela.abrir("d-8"));
  assert.equal(tela.detalhes().length, 0);
  tela.server.detail = 500;
  await tela.clicar(tela.abrir("d-2"));
  assert.match(tela.detalhes()[0]!.textContent, /Não foi possível carregar os detalhes/);
  assert.doesNotMatch(tela.detalhes()[0]!.textContent, /Nenhum registro/, "falha não vira histórico vazio");
  tela.server.detail = "ok";
  await tela.clicar(tela.botao("Tentar novamente"));
  assert.match(tela.detalhes()[0]!.textContent, /Despacho operacional criado\./);
  await tela.fechar();
});

test("despachos: cada ação aparece com a permissão dela e some sem ela", async () => {
  const casos = [
    { extra: [], novo: false, situacao: false, reatribuir: false },
    { extra: ["field_dispatch:create"], novo: true, situacao: false, reatribuir: false },
    { extra: ["field_dispatch:update"], novo: false, situacao: true, reatribuir: false },
    { extra: ["field_dispatch:cancel"], novo: false, situacao: true, reatribuir: false },
    { extra: ["field_dispatch:reassign"], novo: false, situacao: false, reatribuir: true },
  ];
  for (const caso of casos) {
    const tela = await montar({ permissions: [...READ, ...caso.extra] });
    assert.equal(Boolean(tela.botao("Novo despacho")), caso.novo, `novo: ${caso.extra}`);
    await tela.clicar(tela.abrir("d-1"));
    assert.equal(Boolean(tela.botao("Alterar situação")), caso.situacao, `situação: ${caso.extra}`);
    assert.equal(Boolean(tela.botao("Reatribuir")), caso.reatribuir, `reatribuir: ${caso.extra}`);
    if (caso.situacao) {
      await tela.clicar(tela.botao("Alterar situação"));
      const form = tela.all((el) => el.localName === "section" && el.getAttribute("aria-label") === "Alterar situação")[0]!;
      const cancelar = elements(form, (el) => el.localName === "option" && el.getAttribute("value") === "cancelled").length;
      assert.equal(cancelar, caso.extra[0] === "field_dispatch:cancel" ? 1 : 0, `cancelar: ${caso.extra}`);
      const atribuir = elements(form, (el) => el.localName === "option" && el.getAttribute("value") === "assigned").length;
      assert.equal(atribuir, 0, "despacho atribuído não oferece a própria situação");
      const deslocar = elements(form, el => el.localName === "option" && el.getAttribute("value") === "on_route").length;
      assert.equal(deslocar, caso.extra[0] === "field_dispatch:update" ? 1 : 0, `deslocar: ${caso.extra}`);
    }
    await tela.fechar();
  }
});

test("despachos: atribuir, trocar e cancelar com clique duplo enviam um pedido só", async () => {
  const tela = await montar();
  const enviarUmaVez = async (rotulo: string, esperado: { method: string; url: RegExp; body: Record<string, unknown> }) => {
    tela.server.writes.length = 0;
    let soltar = () => {};
    tela.server.held = new Promise((resolve) => { soltar = () => resolve(); });
    await tela.cliqueDuplo(tela.all((el) => el.localName === "button" && el.textContent.trim() === rotulo).at(-1)!);
    soltar();
    tela.server.held = null;
    await tela.esperar();
    assert.equal(tela.server.writes.length, 1, rotulo);
    const [write] = tela.server.writes;
    assert.equal(write!.method, esperado.method);
    assert.match(write!.url, esperado.url);
    for (const [key, value] of Object.entries(esperado.body)) assert.equal(write!.body[key], value, `${rotulo}: ${key}`);
  };

  await tela.clicar(tela.botao("Novo despacho"));
  await tela.busca("Ordem de serviço", "ABC1D23");
  await tela.mudar("Escolher ordem de serviço", "wo-1");
  await tela.busca("Operador", "Zeta");
  await tela.mudar("Escolher operador", "op-z");
  await enviarUmaVez("Criar despacho", { method: "POST", url: /\/operations\/dispatches$/, body: { workOrderId: "wo-1", operatorUserId: "op-z", status: "assigned" } });

  await tela.clicar(tela.abrir("d-1"));
  await tela.clicar(tela.botao("Reatribuir"));
  await tela.busca("Novo operador", "Nova pessoa");
  await tela.mudar("Escolher operador", "op-novo");
  await enviarUmaVez("Reatribuir despacho", { method: "PATCH", url: /\/dispatches\/d-1\/reassign$/, body: { operatorUserId: "op-novo" } });
  assert.match(tela.detalhes()[0]!.textContent, /Nova pessoa operadora/);
  assert.doesNotMatch(tela.detalhes()[0]!.textContent, /op-novo/);
  assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 0, "a janela fecha depois de gravar");

  await tela.clicar(tela.botao("Alterar situação"));
  await tela.mudar("Nova situação", "cancelled");
  assert.equal(propsOf(tela.botao("Cancelar despacho")!).disabled, true, "cancelar pede motivo");
  await tela.mudar("Motivo do cancelamento", "Cliente desistiu");
  await enviarUmaVez("Cancelar despacho", { method: "PATCH", url: /\/dispatches\/d-1\/status$/, body: { status: "cancelled", reason: "Cliente desistiu" } });
  assert.match(tela.detalhes()[0]!.textContent, /Cancelado/);
  await tela.fechar();
});

test("despachos: a busca de criação consulta número, placa e nome, e só aceita escolhas retornadas", async () => {
  const tela = await montar();
  try {
    await tela.clicar(tela.botao("Novo despacho"));
    await tela.busca("Ordem de serviço", "OS-100");
    assert.match(tela.texto(), /OS-100 · Remoção 0/);
    await tela.mudar("Escolher ordem de serviço", "wo-1");
    await tela.busca("Ordem de serviço", "ABC1D23");
    const criar = tela.botao("Criar despacho")!;
    assert.equal(propsOf(criar).disabled, true, "editar o termo invalida a seleção anterior");
    await tela.mudar("Escolher ordem de serviço", "wo-1");
    await tela.busca("Operador", "Zeta");
    assert.match(tela.texto(), /Selecione um resultadoPessoa operadora Zeta/);
    assert.equal(propsOf(criar).disabled, true, "o texto da busca não é uma escolha");
    assert.ok(tela.server.reads.some((url) => url.includes("/work-orders?dispatchSearch=OS-100&limit=20")));
    assert.ok(tela.server.reads.some((url) => url.includes("/work-orders?dispatchSearch=ABC1D23&limit=20")));
    assert.ok(tela.server.reads.some((url) => url.includes("/users/options?search=Zeta&purpose=dispatch")));
    assert.equal(tela.server.writes.length, 0);
  } finally {
    await tela.fechar();
  }
});

test("despachos: sem ler pessoas nem criar despacho, Reatribuir explica e bloqueia o envio sem consultar nomes", async () => {
  const tela = await montar({ permissions: [...READ, "field_dispatch:reassign"], url: "/operations/dispatches?workOrderId=wo-1&operatorUserId=op-a" });
  try {
    await tela.clicar(tela.abrir("d-1"));
    await tela.clicar(tela.botao("Reatribuir"));
    assert.match(tela.texto(), /Seu perfil não tem permissão para consultar pessoas/);
    const reatribuir = tela.all((el) => el.localName === "button" && el.textContent === "Reatribuir despacho")[0]!;
    assert.equal(propsOf(reatribuir).disabled, true);
    await tela.clicar(reatribuir);
    assert.deepEqual(tela.server.reads.filter((url) => url.includes("/users/options")), []);
    assert.deepEqual(tela.server.writes, []);
    assert.equal(tela.all((el) => el.getAttribute("placeholder")?.includes("Identificador") ?? false).length, 0);
  } finally {
    await tela.fechar();
  }
});

test("despachos: se a consulta de pessoas é recusada pelo servidor, o formulário explica e bloqueia Criar", async () => {
  const tela = await montar({ peopleStatus: 403 });
  try {
    await tela.clicar(tela.botao("Novo despacho"));
    await tela.busca("Ordem de serviço", "OS-100");
    await tela.mudar("Escolher ordem de serviço", "wo-1");
    await tela.busca("Operador", "Zeta");
    assert.match(tela.texto(), /Seu perfil não tem permissão para consultar pessoas/);
    const criar = tela.botao("Criar despacho")!;
    assert.equal(propsOf(criar).disabled, true);
    await tela.clicar(criar);
    assert.deepEqual(tela.server.writes, []);
  } finally {
    await tela.fechar();
  }
});

test("despachos: após revalidar a sessão, uma recusa invalida o operador antes escolhido", async () => {
  const { default: React, act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { DispatchCreateForm } = await import("../src/modules/operations/dispatches/components/DispatchCreateForm");
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const originalFetch = globalThis.fetch;
  const writes: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("/users/options")) {
      return new Headers(init?.headers).get("authorization") === "Bearer renew"
        ? json({ error: { code: "FORBIDDEN" } }, 403)
        : json({ data: [{ id: "op-z", name: "Pessoa Zeta", active: true, hasTeam: false }] });
    }
    return json({ items: WORK_ORDERS.slice(0, 1), pagination: { limit: 20, offset: 0, total: 1 } });
  };

  const render = async (token: string) => act(async () => {
    root.render(<DispatchCreateForm context={{ token }} canReadWorkOrders canReadUsers close={() => {}} issue={null}
      onSubmit={async (payload) => { writes.push(payload); }} />);
  });
  const flushLookup = async () => act(async () => { await new Promise<void>((resolve) => window.setTimeout(resolve, 0)); });
  const change = async (label: string, value: string) => {
    const field = elements(container, (el) => el.localName === "label" && el.textContent.startsWith(label))[0]!;
    const control = elements(field, (el) => el.localName === "input" || el.localName === "select")[0]!;
    await act(async () => { (propsOf(control).onChange as (event: unknown) => void)({ target: { value } }); });
    await flushLookup();
  };
  const submit = () => elements(container, (el) => el.localName === "button" && el.textContent === "Criar despacho")[0]!;

  try {
    await render("initial");
    await change("Ordem de serviço", "OS-100");
    await change("Escolher ordem de serviço", "wo-1");
    await change("Operador", "Zeta");
    await change("Escolher operador", "op-z");
    assert.equal(propsOf(submit()).disabled, false);

    await render("renew");
    await flushLookup();
    await change("Escolher ordem de serviço", "wo-1");
    assert.match(container.textContent, /Seu perfil não tem permissão para consultar pessoas/);
    assert.equal(propsOf(submit()).disabled, true);
    const handle = propsOf(associatedForm(submit())).onSubmit as (event: { preventDefault(): void }) => void;
    await act(async () => { handle({ preventDefault() {} }); });
    assert.deepEqual(writes, []);
  } finally {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
    globalThis.fetch = originalFetch;
  }
});

test("despachos: a gravação recusada mostra o motivo, guarda o que foi digitado e deixa tentar de novo", async () => {
  const tela = await montar();
  tela.server.writeStatus = 409;
  await tela.clicar(tela.botao("Novo despacho"));
  await tela.busca("Ordem de serviço", "ABC1D23");
  await tela.mudar("Escolher ordem de serviço", "wo-1");
  await tela.busca("Operador", "Zeta");
  await tela.mudar("Escolher operador", "op-z");
  const criar = () => tela.all((el) => el.localName === "button" && el.textContent.trim() === "Criar despacho").at(-1)!;
  await tela.clicar(criar());
  assert.match(tela.texto(), /não permite esta alteração/);
  assert.doesNotMatch(tela.texto(), /corpo cru/);
  assert.ok(tela.all((el) => el.localName === "select" && propsOf(el).value === "op-z").length > 0);
  tela.server.writeStatus = 200;
  await tela.clicar(criar());
  assert.equal(tela.server.writes.length, 2);
  assert.equal(tela.server.writes[0]!.body.idempotencyKey, tela.server.writes[1]!.body.idempotencyKey, "a nova tentativa usa a mesma chave");
  assert.equal(criar(), undefined, "o formulário fecha");
  await tela.fechar();
});

test("despachos: carregando, vazio, erro e sem permissão nos componentes do padrão, sem número inventado", async () => {
  const carregando = await montar({ mode: "hang" });
  assert.ok(carregando.byClass("pat-skel").length > 0);
  assert.equal(carregando.valor("Urgentes"), "—");
  await carregando.fechar();
  const vazio = await montar({ items: [] });
  assert.equal(vazio.estado("empty"), 1);
  assert.equal(vazio.valor("Urgentes"), "0");
  await vazio.fechar();
  const erro = await montar({ mode: 500 });
  assert.equal(erro.estado("error"), 1);
  assert.equal(erro.valor("Urgentes"), "—");
  assert.doesNotMatch(erro.texto(), /AO VIVO/);
  erro.server.mode = "ok";
  await erro.clicar(erro.botao("Tentar de novo"));
  assert.equal(erro.cards().length, 10);
  await erro.fechar();
  for (const status of [401, 403]) {
    const recusa = await montar({ mode: status });
    assert.equal(recusa.estado("forbidden"), 1, String(status));
    assert.equal(recusa.byClass("pat-kpi").length, 0);
    assert.equal(recusa.botao("Novo despacho"), undefined);
    await recusa.fechar();
  }
});

test("despachos: queda na recarga mantém os dados com o aviso; recusa tira lista, números e janelas", async () => {
  for (const status of [401, 403]) {
    const tela = await montar();
    await tela.clicar(tela.abrir("d-1"));
    await tela.clicar(tela.botao("Reatribuir"));
    await tela.segundoPlano(503);
    assert.equal(tela.estado("stale"), 1);
    assert.equal(tela.cards().length, 10);
    assert.equal(tela.valor("Urgentes"), "3");
    assert.equal(tela.detalhes().length, 1);
    await tela.segundoPlano(status);
    assert.equal(tela.estado("forbidden"), 1, String(status));
    assert.equal(tela.estado("stale"), 0);
    assert.equal(tela.cards().length + tela.detalhes().length + tela.byClass("pat-kpi").length + tela.all((el) => el.getAttribute("role") === "dialog").length, 0);
    assert.doesNotMatch(tela.texto(), /OS-10|Criar despacho/);
    // Depois da recusa, a queda de rede não ressuscita o que saiu.
    await tela.segundoPlano(503);
    assert.doesNotMatch(tela.texto(), /OS-10/);
    await tela.fechar();
  }
});

test("console: a recusa na recarga tira a fila e os números; queda do servidor mantém com o aviso", async () => {
  for (const status of [401, 403]) {
    const tela = await montar({ page: "console", permissions: CONSOLE, url: "/dispatch/console" });
    assert.match(tela.texto(), /OS-100/);
    await tela.segundoPlano(503);
    assert.match(tela.texto(), /OS-100/);
    assert.ok(tela.estado("stale") > 0);
    await tela.segundoPlano(status);
    assert.doesNotMatch(tela.texto(), /OS-10/, String(status));
    assert.ok(tela.estado("forbidden") > 0);
    assert.ok(tela.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
    await tela.fechar();
  }
});

test("console: despachar e novo despacho só com a permissão de criar", async () => {
  for (const pode of [true, false]) {
    const tela = await montar({ page: "console", permissions: pode ? [...CONSOLE, "field_dispatch:create"] : CONSOLE, url: "/dispatch/console" });
    assert.equal(Boolean(tela.botao("Novo despacho")), pode);
    assert.equal(tela.botao("Despachar"), undefined, "a ação fica no detalhe da linha, não na lista");
    const semTecnico = tela.all((el) => el.localName === "tr" && el.hasAttribute("aria-expanded") && /OS-100/.test(el.textContent))[0];
    await tela.clicar(semTecnico);
    assert.ok(tela.botao("Abrir OS"), "o detalhe abriu");
    assert.equal(Boolean(tela.botao("Despachar")), pode);
    assert.ok(tela.botao("Ver mapa"));
    await tela.fechar();
  }
});

test("console e despachos: nenhuma cor solta no código da tela", () => {
  for (const file of [
    "dispatch/pages/DispatchConsolePage.tsx",
    "operations/dispatches/pages/OperationsDispatchesPage.tsx",
    "operations/dispatches/components/DispatchCard.tsx",
    "operations/dispatches/components/DispatchDetailPanel.tsx",
    "operations/dispatches/components/DispatchesFilters.tsx",
  ]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/modules/${file}`, import.meta.url), "utf8"), /#[0-9a-f]{3,6}\b|rgba?\(/i, file);
  }
});

test("P-DESPACHOS-OPERADOR-PELO-CODIGO: mostra o nome e abre a página seguinte do servidor", async () => {
  const tela = await montar({ items: Array.from({ length: 22 }, (_, index) => (
    dispatch(index + 1, "assigned", { operatorName: `Pessoa operadora ${index + 1}` })
  )) });
  try {
    assert.equal(tela.cards().length, 20);
    assert.match(tela.abrir("d-1").textContent, /Pessoa operadora 1/);
    assert.doesNotMatch(tela.abrir("d-1").textContent, /op-a/);
    const next = tela.all((el) => el.getAttribute("aria-label") === "Próxima página")[0];
    await tela.clicar(next);
    assert.deepEqual(tela.ids(), ["d-21", "d-22"]);
    assert.match(tela.texto(), /21–22 de 22/);
    await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Página anterior")[0]);
    assert.equal(tela.cards().length, 20);
  } finally {
    await tela.fechar();
  }
});

test("despachos: a barra lateral e o operador encontram registros além da página carregada", async () => {
  const items = [
    ...Array.from({ length: 20 }, (_, index) => dispatch(index + 11, "assigned")),
    dispatch(31, "completed", { operatorUserId: "op-z", operatorName: OPERATOR_NAMES["op-z"], observation: "Local fora da primeira página" }),
  ];
  const tela = await montar({ items, permissions: [...READ, "users.read"] });
  try {
    const { act } = await import("react");
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    assert.equal(tela.ids().includes("d-31"), false);
    const results = await findPaletteItems("Local fora");
    const result = results.find((item) => item.id === "d-31");
    assert.ok(result, "o resultado é fornecido pelo servidor");
    await act(async () => { result.open(); });
    await tela.esperar();
    assert.deepEqual(tela.ids(), ["d-31"]);
    assert.equal(tela.detalhes().length, 1);
    assert.ok(tela.server.reads.some((url) => url.includes("search=Local+fora") && url.includes("includeSummary=true")));

    await tela.clicar(tela.botao("Filtrar"));
    await tela.clicar(tela.botao("Limpar"));
    assert.doesNotMatch(tela.texto(), /Código do operador/);
    await tela.busca("Operador", "Zeta");
    assert.match(tela.texto(), /Pessoa operadora Zeta/);
    await tela.mudar("Escolher operador", "op-z");
    await tela.esperar();
    assert.deepEqual(tela.ids(), ["d-31"]);
    await tela.clicar(tela.kpi("Aguardando saída"));
    assert.equal(tela.ids().length, 0);
    assert.match(tela.texto(), /Nenhum despacho atende aos filtros escolhidos/);
    assert.ok(tela.server.reads.some((url) => url.includes("operatorUserId=op-z") && url.includes("group=assigned")));
  } finally {
    await tela.fechar();
  }
});

test("despachos: quem só cria despacho escolhe o operador sem users.read", async () => {
  const tela = await montar({ permissions: [...READ, ...WRITE] });
  try {
    await tela.clicar(tela.botao("Novo despacho"));
    assert.doesNotMatch(tela.texto(), /não tem permissão para consultar pessoas/);
  } finally {
    await tela.fechar();
  }
});

test("concluir ordem: só em atendimento, com o motivo quando o servidor recusa", async () => {
  const { canConcludeWorkOrder, concludeRefusalMessage } = await import("../src/modules/work-orders/components/ConcludeWorkOrderDialog");
  const { ApiError } = await import("../src/services/api/client");
  assert.equal(canConcludeWorkOrder(["work_orders:status"], "in_progress"), true);
  assert.equal(canConcludeWorkOrder(["work_orders:status"], "assigned"), false);
  assert.equal(canConcludeWorkOrder([], "in_progress"), false);
  assert.match(concludeRefusalMessage(new ApiError(422, "x", "WORK_ORDER_UNPROCESSABLE", "delivery_checklist_pending")), /vistoria de entrega/);
});

test("despachos: despacho concluído com a ordem aberta avisa e leva à ordem", async () => {
  const tela = await montar();
  try {
    await tela.clicar(tela.abrir("d-7"));
    assert.match(tela.texto(), /a ordem de serviço ainda não foi concluída/);
    assert.match(tela.texto(), /Abrir a ordem para concluir/);
  } finally {
    await tela.fechar();
  }
});

test("concluir ordem: a barra de ações oferece o botão só em atendimento", async () => {
  const React = (await import("react")).default;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { MemoryRouter } = await import("react-router-dom");
  const { WorkOrderActionBar } = await import("../src/modules/work-orders/components/WorkOrderActionBar");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), ["work_orders:status"]);
  const barra = (status: string) => {
    const props = {
      workOrder: { id: "wo-1", code: "OS-100", title: "Remoção", status, priority: "medium" },
      permissions: ["work_orders:status"],
      context: {},
      onRefresh() {},
    } as unknown as React.ComponentProps<typeof WorkOrderActionBar>;
    return renderToStaticMarkup(
      <MemoryRouter><AuthProvider><TenantProvider><PermissionProvider><WorkOrderActionBar {...props} /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>,
    );
  };
  assert.match(barra("in_progress"), /Concluir ordem/);
  assert.doesNotMatch(barra("assigned"), /Concluir ordem/);
});
