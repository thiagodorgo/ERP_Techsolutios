import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3C — Fila de Aprovações, detalhe da aprovação, Estoque e detalhe do item no padrão: cabeçalho da
// biblioteca, cartões e gráficos que filtram, linha sem botão que abre o detalhe (com as ações) e os estados.
// DOM antes do react-dom. `assert.ok` sem mensagem trava ao falhar aqui: use `assert.equal`.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const horasAtras = (horas: number) => new Date(Date.now() - horas * 3_600_000).toISOString();

const aprovacao = (id: string, entity_type: string, horas: number, pending_reason: string, work_order_id: string | null = null) => ({
  id, entity_type, entity_id: `reg-${id}`, work_order_id, status: "pending_approval", requested_by: "solicitante-1",
  requested_at: horasAtras(horas), pending_reason, safe_message: "Aguardando decisão.",
});
const aprovacoes = [
  aprovacao("ap-1", "work_order", 2, "Cancelamento pedido em campo", "os-1"),
  aprovacao("ap-2", "work_order", 30, "Mudança de escopo"),
  aprovacao("ap-3", "checklist_run", 80, "Vistoria reaberta"),
  aprovacao("ap-4", "evidence", 100, "Foto recusada"),
];

const item = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `itm-${n}`, sku: `SKU-${n}`, name: `Material ${n}`, unit: "un", minQuantity: 10, maxQuantity: 40, abcClass: "A", avgCost: 12.5, leadTimeDays: 5,
  safetyStock: 2, reorderPoint: 8, needsReorder: false, saldo: 20, belowMin: false, isFuel: false, itemType: "product", purchasePrice: 11, salePrice: 19,
  description: "Uso em campo", isActive: true, costsVisible: true, createdAt: "2026-06-01T12:00:00.000Z", updatedAt: "2026-06-02T12:00:00.000Z", ...extra,
});
const itens = [item(1), item(2, { saldo: 4, belowMin: true, needsReorder: true }), item(3, { saldo: 9, belowMin: true }), item(4, { isActive: false })];

const movimento = (n: number, type: string, quantidadeSinalizada: number, horas: number, extra: Record<string, unknown> = {}) => ({
  id: `mov-${n}`, itemId: "itm-1", type, quantidadeSinalizada, unitCost: null, workOrderId: null, vehicleId: null, reason: `Motivo ${n}`,
  custodyType: "base", custodyOperatorProfileId: null, custodyVehicleId: null, transferGroupId: null, reversesMovementId: null, createdAt: horasAtras(horas), createdBy: null, ...extra,
});
const movimentos = [
  movimento(1, "entrada", 10, 1, { unitCost: 12.5 }),
  movimento(2, "consumo", -2, 5, { workOrderId: "os-1" }),
  movimento(3, "consumo", -1, 24 * 40),
];
const ranking = [
  { id: "itm-2", sku: "SKU-2", name: "Material 2", abcClass: "A", consumedQuantity: 30, consumedValue: 300, position: 1 },
  { id: "itm-1", sku: "SKU-1", name: "Material 1", abcClass: "B", consumedQuantity: 10, consumedValue: 100, position: 2 },
];
const contagens = [{ id: "cont-1", status: "aberta", abcClass: "A", notes: "Rua 3", countedCount: 2, totalCount: 5, createdAt: "2026-06-01T12:00:00.000Z" }];

type Rota = "fila" | "aprovacao" | "estoque" | "item" | "os" | "central" | "avisos";
type Pedido = { readonly metodo: string; readonly url: string; readonly corpo: string };
type Resposta = { readonly corpo?: unknown; readonly status?: number; readonly rede?: true; readonly espera?: Promise<void> };
type Cenario = { readonly permissoes?: readonly string[]; readonly aparencia?: "B" | "C"; readonly endereco?: string; readonly responder?: (pedido: Pedido) => Resposta | undefined };

const ENDERECO: Record<Rota, string> = { fila: "/approvals", aprovacao: "/approvals/ap-1", estoque: "/inventory", item: "/inventory/itm-1", os: "/work-orders/os-1", central: "/controle/notificacoes", avisos: "/notifications" };
/** A consulta principal de cada tela: a que decide os estados. */
const PRINCIPAL: Record<Rota, RegExp> = { fila: /^\/api\/v1\/approvals\/pending/, aprovacao: /^\/api\/v1\/approvals\/ap-1$/, estoque: /^\/api\/v1\/inventory-items(\?|$)/, item: /^\/api\/v1\/inventory-items\/itm-1$/, os: /^\/api\/v1\/approvals\/pending/, central: /^\/api\/v1\/notifications\/scheduled\/central/, avisos: /^\/api\/v1\/notifications(?:\?|$)/ };
const LEITURA = ["work_orders:read", "inventory_items:read", "stock_movements:read"];
const TODAS = [...LEITURA, "work_orders:approve", "inventory_items:create", "inventory_items:update", "stock_movements:create", "cycle_counts:read", "cycle_counts:create"];

function padrao({ metodo, url }: Pedido): Resposta {
  const lista = (items: readonly unknown[], extra = {}) => ({ corpo: { data: { items, costsVisible: true }, pagination: { limit: 200, offset: 0, total: items.length }, ...extra } });
  const decisao = /^\/api\/v1\/approvals\/([^/]+)\/(approve|reject)$/.exec(url);
  if (decisao && metodo === "POST") {
    const original = aprovacoes.find((entrada) => entrada.id === decisao[1])!;
    return { corpo: { data: { ...original, status: decisao[2] === "approve" ? "approved" : "rejected", safe_message: "Decisão registrada." } } };
  }
  if (url.startsWith("/api/v1/approvals/pending")) return { corpo: { data: aprovacoes } };
  if (url.startsWith("/api/v1/approvals/")) return { corpo: { data: aprovacoes.find((entrada) => url.endsWith(entrada.id)) } };
  if (url === "/api/v1/inventory-items/consumption-ranking") return { corpo: { items: ranking } };
  if (url.startsWith("/api/v1/inventory-items/")) return { corpo: { data: itens.find((entrada) => url.endsWith(entrada.id)) } };
  if (url.startsWith("/api/v1/inventory-items")) return lista(itens);
  if (url.startsWith("/api/v1/stock-movements")) return lista(movimentos);
  if (url.startsWith("/api/v1/cycle-counts")) return lista(contagens);
  return { corpo: { data: [], items: [], pagination: { limit: 200, offset: 0, total: 0 } } };
}

async function montar(rota: Rota, cenario: Cenario = {}) {
  const pedidos: Pedido[] = [];
  const estado = { responder: cenario.responder ?? ((): Resposta | undefined => undefined) };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const pedido = { metodo: init?.method ?? "GET", url: String(input), corpo: String(init?.body ?? "") };
    // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
    if (pedido.url.includes("/auth/refresh")) return json({ error: { message: "sessão encerrada" } }, 401);
    pedidos.push(pedido);
    const resposta = estado.responder(pedido) ?? padrao(pedido);
    if (resposta.espera) await resposta.espera;
    if (resposta.rede) throw new TypeError("sem rede");
    return resposta.status ? json({ error: { message: "falhou" } }, resposta.status) : json(resposta.corpo);
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter, Route, Routes } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { getStoredAuthSession, setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider, usePermissions } = await import("../src/providers/PermissionProvider");
  const { ApprovalsPage } = await import("../src/modules/work-orders/pages/ApprovalsPage");
  const { ApprovalDetailPage } = await import("../src/modules/work-orders/pages/ApprovalDetailPage");
  const { EstoquePage } = await import("../src/modules/inventory/pages/EstoquePage");
  const { NotificationsPage } = await import("../src/modules/notifications/pages/NotificationsPage");
  const { CentralNotificacoesPage } = await import("../src/modules/notifications/pages/CentralNotificacoesPage");
  const { EstoqueDetailPage } = await import("../src/modules/inventory/pages/EstoqueDetailPage");
  const { WorkOrderDetailView } = await import("../src/modules/work-orders/pages/WorkOrderDetailPage");
  const { adaptWorkOrderResponse } = await import("../src/modules/work-orders/work-orders.adapter");
  function Ordem() {
    const { permissions } = usePermissions();
    const workOrder = adaptWorkOrderResponse({
      data: { id: "os-1", code: "OS-2840", title: "Remoção de veículo", status: "completed", priority: "medium" },
    });
    return <WorkOrderDetailView workOrder={workOrder} timeline={[]} loading={false} status="ready" error={null}
      stale={false} lastUpdatedAt={null} timelineUnavailable={false} context={approvalContext} permissions={permissions}
      activeTab="informacoes-gerais" onSelectTab={() => {}} onRefresh={() => {}} />;
  }
  const approvalContext = {};


  const permissions = [...(cenario.permissoes ?? TODAS)];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "branch",
  }));

  if (cenario.aparencia) {
    const { appearanceStorageKey, writeScreenAppearance } = await import("../src/modules/appearance");
    const usuario = mockSessionForEmail("gestor.web@techsolutions.example").user.id;
    assert.equal(writeScreenAppearance(appearanceStorageKey("ten-industrial-01", usuario), "estoque", cenario.aparencia), true);
  }

  intervals.length = 0;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[cenario.endereco ?? ENDERECO[rota]]}>
        <AuthProvider><TenantProvider><PermissionProvider>
          <Routes>
            <Route path="/approvals" element={<ApprovalsPage />} />
            <Route path="/approvals/:approvalId" element={<ApprovalDetailPage />} />
            <Route path="/inventory" element={<EstoquePage />} />
            <Route path="/inventory/:id" element={<EstoqueDetailPage />} />
            <Route path="/work-orders/os-1" element={<Ordem />} />
            <Route path="/controle/notificacoes" element={<CentralNotificacoesPage />} />
            <Route path="/notifications" element={<NotificationsPage />} />
          </Routes>
        </PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  /** Botão ou link pelo texto visível ou pelo rótulo acessível. */
  const acoes = (texto: string) => all((el) => (el.localName === "button" || el.localName === "a") && (el.textContent.trim() === texto || el.getAttribute("aria-label") === texto));
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const chaves = () => rows().map((el) => el.getAttribute("data-row-key"));
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const bar = (key: string) => all((el) => el.getAttribute("data-alvo") === key)[0]!;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name);
  const chip = () => all((el) => el.getAttribute("data-filtro-ativo") !== null).map((el) => el.textContent);
  const detalhes = () => byClass("pat-ab-detail-row");
  const clicar = async (alvo: MiniDomElement) => {
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const cliqueDuplo = async (alvo: MiniDomElement) => {
    await act(async () => { alvo.click(); alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const escrever = async (value: string) => {
    const campo = all((el) => el.localName === "textarea")[0]!;
    await act(async () => { (propsOf(campo).onChange as (e: unknown) => void)({ target: { value } }); });
    await esperar();
  };
  const segundoPlano = async () => {
    await act(async () => { for (const interval of intervals) interval.fn?.(); });
    await esperar();
  };
  const trocarPessoa = async () => {
    const current = getStoredAuthSession();
    assert.ok(current);
    await act(async () => {
      setStoredAuthSession({ ...current, sessionId: "segunda-sessao", user: { ...current.user, id: "segunda-pessoa" } });
    });
    await esperar();
  };
  const html = () => serialize(container);
  const texto = () => container.textContent;
  const posts = () => pedidos.filter((pedido) => pedido.metodo !== "GET");
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { trocarPessoa, all, byClass, acoes, rows, row, chaves, card, cardValue, bar, state, chip, detalhes, clicar, cliqueDuplo, tecla, escrever, segundoPlano, html, texto, posts, fechar, pedidos, estado, esperar };
}
type Tela = Awaited<ReturnType<typeof montar>>;

const pressionado = (el: MiniDomElement) => el.getAttribute("aria-pressed");
/** Cartões antes dos gráficos, gráficos antes da lista, na ordem do documento. */
function conferirOrdem(tela: Tela) {
  const html = tela.html();
  const cartoes = html.indexOf("pat-kpi-row");
  const grafico = html.indexOf("ui-proportion-bars");
  const lista = html.indexOf("data-row-key");
  assert.equal(cartoes > -1, true, "a tela tem cartões");
  assert.equal(grafico > cartoes, true, "o gráfico vem depois dos cartões");
  assert.equal(lista > grafico, true, "a lista vem depois do gráfico");
}
async function conferirLinhas(tela: Tela, primeira: string, segunda: string) {
  assert.equal(tela.byClass("pat-page-header__title").length, 1, "cabeçalho da biblioteca");
  // Só a linha que abre detalhe leva a chave: sem o detalhe, a linha continua na tabela, mas não abre nada.
  const naTabela = tela.all((el) => el.localName === "tbody")[0]!.childNodes.length;
  assert.equal(naTabela > 1, true, "a tabela tem linhas");
  assert.equal(tela.rows().length, naTabela, "toda linha abre o detalhe");
  assert.equal(tela.rows().every((linha) => elements(linha, (el) => el.localName === "button" || el.localName === "a").length === 0), true, "linha sem botão nem link");
  assert.equal(tela.detalhes().length, 0);
  await tela.clicar(tela.row(primeira));
  assert.equal(tela.detalhes().length, 1, "o clique abre o detalhe");
  await tela.clicar(tela.row(segunda));
  assert.equal(tela.detalhes().length, 1, "um detalhe por vez");
  await tela.clicar(tela.row(segunda));
  assert.equal(tela.detalhes().length, 0, "o segundo clique fecha");
  await tela.tecla(tela.row(primeira), "Enter");
  assert.equal(tela.detalhes().length, 1, "Enter abre");
  await tela.tecla(tela.row(primeira), " ");
  assert.equal(tela.detalhes().length, 0, "Espaço fecha");
}

// ── Fila de Aprovações ──────────────────────────────────────────────────────────────────────────

test("fila: cabeçalho, linha sem botão que abre o detalhe por clique e teclado, e a ordem do padrão", async () => {
  const tela = await montar("fila");
  assert.equal(tela.byClass("pat-page-header__title")[0]?.textContent, "Fila de Aprovações");
  await conferirLinhas(tela, "ap-1", "ap-2");
  conferirOrdem(tela);
  await tela.fechar();
});

test("fila: o cartão filtra, o chip mostra e limpa, e as somas são as da fila", async () => {
  const tela = await montar("fila");
  assert.deepEqual(["Aguardando decisão", "Há 24 horas ou mais", "Há 72 horas ou mais"].map(tela.cardValue), ["4", "3", "2"]);
  assert.equal(pressionado(tela.card("Aguardando decisão")), "true");
  assert.deepEqual(tela.chip(), []);
  await tela.clicar(tela.card("Há 72 horas ou mais"));
  assert.deepEqual(tela.chaves().sort(), ["ap-3", "ap-4"]);
  assert.equal(pressionado(tela.card("Há 72 horas ou mais")), "true");
  assert.deepEqual(tela.chip(), ["Filtro: Há 72 horas ou mais"]);
  await tela.clicar(tela.acoes("Limpar filtro")[0]!);
  assert.equal(tela.rows().length, 4);
  await tela.clicar(tela.card("Há 24 horas ou mais"));
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.card("Há 24 horas ou mais"));
  assert.equal(tela.rows().length, 4, "clicar de novo tira o filtro");
  await tela.fechar();
});

test("fila: a barra do gráfico filtra com o mesmo chip", async () => {
  const tela = await montar("fila");
  await tela.clicar(tela.bar("work_order"));
  assert.deepEqual(tela.chaves().sort(), ["ap-1", "ap-2"]);
  assert.equal(tela.chip().length, 1);
  assert.equal(pressionado(tela.bar("work_order")), "true");
  await tela.clicar(tela.bar("warn"));
  assert.deepEqual(tela.chaves(), ["ap-2"], "um filtro por vez");
  await tela.clicar(tela.bar("warn"));
  assert.equal(tela.rows().length, 4);
  await tela.fechar();
});

for (const rota of ["fila", "aprovacao"] as const) {
  const abrir = async (cenario: Cenario = {}) => {
    const tela = await montar(rota, cenario);
    if (rota === "fila") await tela.clicar(tela.row("ap-1"));
    return tela;
  };

  test(`${rota}: exige work_orders:approve para Aprovar e Recusar`, async () => {
    const tela = await abrir({ permissoes: ["work_orders:read", "work_orders:approve"] });
    assert.equal(tela.acoes("Aprovar").length, 1);
    assert.equal(tela.acoes("Recusar").length, 1);
    assert.equal(tela.acoes("Abrir ordem de serviço")[0]?.getAttribute("href"), "/work-orders/os-1");
    await tela.fechar();

    const sem = await abrir({ permissoes: ["work_orders:read", "work_orders:cancel"] });
    assert.equal(sem.acoes("Aprovar").length, 0, "cancel não autoriza Aprovar");
    assert.equal(sem.acoes("Recusar").length, 0, "cancel não autoriza Recusar");
    assert.match(sem.texto(), /Você não tem permissão para decidir esta aprovação\./);
    assert.equal(sem.acoes("Abrir ordem de serviço").length, 1);
    await sem.fechar();
  });

  test(`${rota}: o clique duplo em Aprovar envia uma decisão só, e a aplicada não volta a ser oferecida`, async () => {
    const tela = await abrir();
    await tela.cliqueDuplo(tela.acoes("Aprovar")[0]!);
    assert.deepEqual(tela.posts().map((pedido) => pedido.url), ["/api/v1/approvals/ap-1/approve"]);
    // A recarga ainda devolve o registro como pendente (leitura pedida antes da decisão).
    await tela.segundoPlano();
    assert.equal(tela.acoes("Aprovar").length, 0);
    if (rota === "fila") assert.deepEqual(tela.chaves().sort(), ["ap-2", "ap-3", "ap-4"]);
    else assert.match(tela.texto(), /Aprovação registrada\./);
    await tela.fechar();
  });

  test(`${rota}: Recusar exige motivo, envia uma vez, e uma falha deixa tentar de novo`, async () => {
    let falhar = true;
    const tela = await abrir({ responder: (pedido) => (pedido.metodo === "POST" && falhar ? { status: 500 } : undefined) });
    await tela.clicar(tela.acoes("Recusar")[0]!);
    await tela.clicar(tela.acoes("Confirmar reprovação")[0]!);
    assert.equal(tela.posts().length, 0, "sem motivo nada é enviado");
    assert.match(tela.texto(), /Informe o motivo da reprovação\./);
    await tela.escrever("Fora do combinado");
    await tela.cliqueDuplo(tela.acoes("Confirmar reprovação")[0]!);
    assert.equal(tela.posts().length, 1);
    assert.match(tela.texto(), /Não foi possível registrar a reprovação\./);
    falhar = false;
    await tela.cliqueDuplo(tela.acoes("Confirmar reprovação")[0]!);
    assert.equal(tela.posts().length, 2);
    assert.equal(tela.posts()[1]!.url, "/api/v1/approvals/ap-1/reject");
    assert.deepEqual(JSON.parse(tela.posts()[1]!.corpo), { reason: "Fora do combinado" });
    await tela.fechar();
  });
}

test("fila: o detalhe leva ao endereço da aprovação, e a página dela volta à fila", async () => {
  const tela = await montar("fila");
  await tela.clicar(tela.row("ap-2"));
  assert.equal(tela.acoes("Detalhar")[0]?.getAttribute("href"), "/approvals/ap-2");
  assert.equal(tela.acoes("Abrir ordem de serviço").length, 0, "sem ordem de serviço não há link");
  await tela.fechar();
  const pagina = await montar("aprovacao");
  assert.equal(pagina.byClass("pat-page-header__title")[0]?.textContent, "Detalhe da aprovação");
  assert.equal(pagina.acoes("Voltar à fila")[0]?.getAttribute("href"), "/approvals");
  assert.match(pagina.texto(), /Cancelamento pedido em campo/);
  await pagina.fechar();
});

// ── Estoque ─────────────────────────────────────────────────────────────────────────────────────

test("estoque: cabeçalho, linha sem botão que abre o detalhe por clique e teclado, e a ordem do padrão", async () => {
  const tela = await montar("estoque");
  assert.equal(tela.byClass("pat-page-header__title")[0]?.textContent, "Estoque");
  await conferirLinhas(tela, "itm-1", "itm-2");
  conferirOrdem(tela);
  await tela.fechar();
});

test("estoque: os cartões filtram os itens, o chip limpa, e as somas são as de antes", async () => {
  const tela = await montar("estoque");
  assert.deepEqual(["Itens ativos", "Abaixo do mínimo", "Precisam repor", "Movimentações no período"].map(tela.cardValue), ["3", "2", "1", "3"]);
  assert.equal(pressionado(tela.card("Itens ativos")), "false");
  await tela.clicar(tela.card("Itens ativos"));
  assert.equal(pressionado(tela.card("Itens ativos")), "true");
  assert.deepEqual(tela.chaves(), ["itm-1", "itm-2", "itm-3"]);
  await tela.clicar(tela.card("Abaixo do mínimo"));
  assert.deepEqual(tela.chaves(), ["itm-2", "itm-3"]);
  assert.deepEqual(tela.chip(), ["Filtro: Abaixo do mínimo"]);
  assert.equal(tela.cardValue("Itens ativos"), "3", "o filtro não muda os números");
  await tela.clicar(tela.card("Precisam repor"));
  assert.deepEqual(tela.chaves(), ["itm-2"]);
  await tela.clicar(tela.acoes("Limpar filtro")[0]!);
  assert.equal(tela.rows().length, 4);
  await tela.clicar(tela.card("Movimentações no período"));
  assert.equal(pressionado(tela.card("Movimentações no período")), "true");
  assert.deepEqual(tela.chaves(), ["mov-1", "mov-2", "mov-3"]);
  await tela.fechar();
});

test("estoque: lista cortada diz nos primeiros N", async () => {
  const cortada = { corpo: { data: { items: itens, costsVisible: true }, pagination: { limit: 200, offset: 0, total: 900 } } };
  const tela = await montar("estoque", { responder: ({ url }) => (PRINCIPAL.estoque.test(url) ? cortada : undefined) });
  assert.match(tela.card("Itens ativos").textContent, /nos primeiros 4/);
  assert.match(tela.texto(), /4 item\(ns\) · nos primeiros 4 de 900/);
  await tela.fechar();
});

test("estoque: a barra do ranking e a barra do tipo filtram com o mesmo chip", async () => {
  const tela = await montar("estoque");
  await tela.clicar(tela.bar("SKU-2"));
  assert.deepEqual(tela.chaves(), ["itm-2"]);
  assert.deepEqual(tela.chip(), ["Filtro: SKU-2 · Material 2"]);
  await tela.clicar(tela.bar("SKU-2"));
  assert.equal(tela.rows().length, 4);
  await tela.clicar(tela.acoes("Movimentações")[0]!);
  await conferirLinhas(tela, "mov-1", "mov-2");
  conferirOrdem(tela);
  await tela.clicar(tela.bar("consumo"));
  assert.deepEqual(tela.chaves(), ["mov-2", "mov-3"]);
  assert.equal(tela.chip().length, 1);
  await tela.clicar(tela.row("mov-2"));
  assert.equal(tela.acoes("Abrir OS registrada")[0]?.getAttribute("href"), "/work-orders/os-1");
  assert.equal(tela.all((el) => el.localName === "a" && el.getAttribute("href") === "/inventory/itm-1").length, 1);
  await tela.fechar();
});

test("estoque: a busca lateral filtra e abre a linha em cada aba", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const { act } = await import("react");
  const tela = await montar("estoque");
  try {
    for (const [aba, termo, id] of [
      ["Itens", "Material 2", "itm-2"],
      ["Movimentações", "Motivo 2", "mov-2"],
      ["Contagem", "Aberta", "cont-1"],
    ]) {
      await tela.clicar(tela.acoes(aba)[0]!);
      assert.equal(tela.all((el) => el.getAttribute("type") === "search").length, 0);
      const results = await findPaletteItems(termo);
      assert.deepEqual(results.map((result) => result.id), [id]);
      await act(async () => { results[0]!.open(); });
      await tela.esperar();
      assert.deepEqual(tela.chaves(), [id]);
      assert.equal(tela.row(id).getAttribute("aria-expanded"), "true");
      assert.deepEqual(tela.chip(), [`Filtro: Busca: ${termo}`]);
    }
  } finally {
    await tela.fechar();
  }
});

test("estoque: as ações do item seguem a permissão, e Desativar envia o mesmo pedido", async () => {
  const tela = await montar("estoque");
  for (const acao of ["Novo item", "Movimento", "Recalcular ABC"]) assert.equal(tela.acoes(acao).length, 1, acao);
  await tela.clicar(tela.row("itm-1"));
  assert.equal(tela.acoes("Abrir detalhe do item SKU-1")[0]?.getAttribute("href"), "/inventory/itm-1");
  assert.equal(tela.acoes("Editar item SKU-1").length, 1);
  await tela.clicar(tela.acoes("Desativar o item SKU-1")[0]!);
  assert.deepEqual(tela.posts(), [{ metodo: "PATCH", url: "/api/v1/inventory-items/itm-1", corpo: JSON.stringify({ isActive: false }) }]);
  await tela.clicar(tela.acoes("Editar item SKU-1")[0]!);
  assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 1);
  await tela.fechar();

  const sem = await montar("estoque", { permissoes: LEITURA });
  await sem.clicar(sem.row("itm-1"));
  for (const acao of ["Novo item", "Movimento", "Recalcular ABC", "Editar item SKU-1", "Desativar o item SKU-1"]) assert.equal(sem.acoes(acao).length, 0, acao);
  assert.equal(sem.acoes("Abrir detalhe do item SKU-1").length, 1);
  await sem.fechar();
});

test("estoque: quem não vê custos não recalcula a curva nem abre contagem", async () => {
  const restrito = itens.map((entrada) => ({ ...entrada, costsVisible: false, avgCost: null }));
  const responder = ({ url }: Pedido) => (PRINCIPAL.estoque.test(url) ? { corpo: { data: { items: restrito, costsVisible: false }, pagination: { limit: 200, offset: 0, total: 4 } } } : undefined);
  const tela = await montar("estoque", { responder });
  assert.equal(tela.acoes("Recalcular ABC").length, 0);
  assert.equal(tela.all((el) => el.getAttribute("data-alvo") !== null).length, 0, "o ranking não aparece");
  await tela.clicar(tela.acoes("Contagem")[0]!);
  assert.equal(tela.acoes("Nova contagem").length, 0);
  assert.deepEqual(tela.chaves(), ["cont-1"]);
  await tela.fechar();
});

test("estoque: a aba Contagem abre pelo clique, e a sessão se abre pelo detalhe da linha", async () => {
  const tela = await montar("estoque");
  await tela.clicar(tela.acoes("Contagem")[0]!);
  assert.deepEqual(tela.chaves(), ["cont-1"]);
  assert.equal(tela.acoes("Nova contagem").length, 1);
  assert.equal(elements(tela.row("cont-1"), (el) => el.localName === "button").length, 0);
  await tela.clicar(tela.row("cont-1"));
  assert.match(tela.detalhes()[0]!.textContent, /2 de 5/);
  assert.match(tela.detalhes()[0]!.textContent, /Rua 3/);
  await tela.clicar(tela.acoes("Abrir")[0]!);
  assert.equal(tela.pedidos.some((pedido) => pedido.url === "/api/v1/cycle-counts/cont-1"), true);
  await tela.fechar();

  const sem = await montar("estoque", { permissoes: LEITURA });
  await sem.clicar(sem.acoes("Contagem")[0]!);
  assert.match(sem.texto(), /Sem acesso à contagem cíclica/);
  await sem.fechar();
});

test("estoque: quem tinha escolhido outro desenho vê o aviso uma vez, e o desenho é o único", async () => {
  const tela = await montar("estoque", { aparencia: "C" });
  assert.equal(tela.all((el) => el.getAttribute("data-aparencia") === "A").length, 1);
  assert.equal(tela.all((el) => el.getAttribute("data-aviso-desenho-unico") === "estoque").length, 1);
  await tela.clicar(tela.acoes("Entendi")[0]);
  assert.equal(tela.all((el) => el.getAttribute("data-aviso-desenho-unico") === "estoque").length, 0);
  await tela.fechar();
});

// ── Detalhe do item ─────────────────────────────────────────────────────────────────────────────

test("item: cabeçalho com o nome, linha sem botão que abre o detalhe, e a ordem do padrão", async () => {
  const tela = await montar("item");
  assert.match(tela.byClass("pat-page-header__title")[0]?.textContent ?? "", /^Material 1/);
  assert.equal(tela.acoes("Voltar ao estoque")[0]?.getAttribute("href"), "/inventory");
  await conferirLinhas(tela, "mov-1", "mov-2");
  conferirOrdem(tela);
  await tela.clicar(tela.row("mov-2"));
  assert.equal(tela.acoes("Abrir OS registrada")[0]?.getAttribute("href"), "/work-orders/os-1");
  await tela.fechar();
});

test("item: os cartões e a barra filtram as movimentações, e os números são os de antes", async () => {
  const tela = await montar("item");
  assert.equal(tela.cardValue("Saldo atual"), "20 un");
  assert.match(tela.cardValue("Custo médio un."), /12,50/);
  assert.equal(tela.cardValue("Movimentações 30d"), "2");
  assert.equal(pressionado(tela.card("Saldo atual")), "true");
  await tela.clicar(tela.card("Movimentações 30d"));
  assert.deepEqual(tela.chaves(), ["mov-1", "mov-2"]);
  assert.deepEqual(tela.chip(), ["Filtro: Últimos 30 dias"]);
  await tela.clicar(tela.card("Custo médio un."));
  assert.deepEqual(tela.chaves(), ["mov-1"]);
  await tela.clicar(tela.acoes("Limpar filtro")[0]!);
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.bar("consumo"));
  assert.deepEqual(tela.chaves(), ["mov-2", "mov-3"]);
  assert.equal(tela.chip().length, 1);
  await tela.fechar();
});

test("item: Editar e Movimento seguem a permissão", async () => {
  const tela = await montar("item");
  assert.equal(tela.acoes("Editar").length, 1);
  await tela.clicar(tela.acoes("Movimento")[0]!);
  assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 1);
  await tela.fechar();
  const sem = await montar("item", { permissoes: LEITURA });
  assert.equal(sem.acoes("Editar").length + sem.acoes("Movimento").length, 0);
  assert.equal(sem.rows().length, 3);
  await sem.fechar();
});

test("item: sem acesso ao custo, o cartão mostra um traço e não filtra", async () => {
  const semCusto = item(1, { costsVisible: false, avgCost: null, purchasePrice: null, salePrice: null });
  const tela = await montar("item", { responder: ({ url }) => (PRINCIPAL.item.test(url) ? { corpo: { data: semCusto } } : undefined) });
  assert.equal(tela.cardValue("Custo médio un."), "—");
  assert.equal(tela.card("Custo médio un.").localName, "div");
  assert.equal(tela.texto().includes("12,50"), false, "o custo da movimentação também some");
  await tela.fechar();
});

test("P-ESTOQUE-CUSTO-MOTIVO: custo indisponível após falha de leitura tem explicação de atualização", async () => {
  const tela = await montar("item");
  try {
    assert.match(tela.cardValue("Custo médio un."), /12,50/);
    tela.estado.responder = ({ url }) => PRINCIPAL.item.test(url) ? { status: 500 } : undefined;
    await tela.segundoPlano();
    assert.equal(tela.cardValue("Custo médio un."), "—");
    const custo = tela.card("Custo médio un.").textContent;
    assert.match(custo, /Dados desatualizados/i);
    assert.doesNotMatch(custo, /sem acesso ao custo/i);
  } finally {
    await tela.fechar();
  }
});

// ── Os estados, iguais nas quatro telas ─────────────────────────────────────────────────────────

const DADO: Record<Rota, string> = { fila: "Vistoria reaberta", aprovacao: "Cancelamento pedido em campo", estoque: "Material 3", item: "Material 1" };

for (const rota of ["fila", "aprovacao", "estoque", "item"] as const) {
  const so = (resposta: Resposta) => (pedido: Pedido) => (pedido.metodo === "GET" && PRINCIPAL[rota].test(pedido.url) ? resposta : undefined);

  test(`${rota}: carregando mostra esqueleto, sem número inventado`, async () => {
    let soltar = () => {};
    const espera = new Promise<void>((resolve) => { soltar = resolve; });
    const tela = await montar(rota, { responder: ({ url, metodo }) => (metodo === "GET" && PRINCIPAL[rota].test(url) ? { ...padrao({ metodo, url, corpo: "" }), espera } : undefined) });
    assert.equal(tela.all((el) => (el.getAttribute("class") ?? "").includes("skeleton")).length > 0, true);
    if (rota === "fila") assert.equal(tela.cardValue("Aguardando decisão"), "—");
    if (rota === "estoque") assert.equal(tela.cardValue("Itens ativos"), "—");
    soltar();
    await tela.esperar();
    assert.equal(tela.texto().includes(DADO[rota]), true);
    await tela.fechar();
  });

  test(`${rota}: erro sem dado mostra "Tentar", traço no cartão, e a nova tentativa traz os dados`, async () => {
    const tela = await montar(rota, { responder: so({ status: 500 }) });
    // No Estoque, o ranking também se diz indisponível: sem a leitura dos itens não se sabe se o custo é negado.
    assert.equal(tela.state("error").length, rota === "estoque" ? 2 : 1);
    assert.equal(tela.state("forbidden").length, 0);
    if (rota === "fila") assert.equal(tela.cardValue("Aguardando decisão"), "—");
    if (rota === "estoque") assert.equal(tela.cardValue("Itens ativos"), "—");
    tela.estado.responder = () => undefined;
    await tela.clicar([...tela.acoes("Tentar de novo"), ...tela.acoes("Tentar novamente")][0]!);
    assert.equal(tela.state("error").length, 0);
    assert.equal(tela.texto().includes(DADO[rota]), true);
    await tela.fechar();
  });

  for (const falha of [{ status: 503 }, { rede: true }] as const) {
    test(`${rota}: ${"rede" in falha ? "queda de rede" : "falha do servidor"} na recarga mantém os dados com o aviso`, async () => {
      const tela = await montar(rota);
      tela.estado.responder = so(falha);
      await tela.segundoPlano();
      assert.equal(tela.texto().includes(DADO[rota]), true);
      assert.equal(tela.state("stale").length, 1, "aviso de dados desatualizados");
      await tela.fechar();
    });
  }

  for (const status of [401, 403]) {
    test(`${rota}: recusa ${status} na recarga tira os dados, os números e as janelas`, async () => {
      const tela = await montar(rota);
      if (rota === "estoque" || rota === "item") {
        await tela.clicar(tela.acoes("Movimento")[0]!);
        assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 1);
      }
      tela.estado.responder = so({ status });
      await tela.segundoPlano();
      // O 401 também encerra a sessão: a guarda da rota leva ao acesso, e aqui a tela só não pode mostrar nada do que tinha.
      if (status === 403) {
        assert.equal(tela.state("forbidden").length, 1);
        assert.equal(tela.byClass("pat-kpi").length, 0);
      }
      assert.deepEqual(tela.byClass("pat-kpi__value").map((el) => el.textContent).filter((valor) => /[1-9]/.test(valor)), []);
      assert.equal(tela.rows().length, 0);
      assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 0);
      assert.equal(tela.texto().includes(DADO[rota]), false);
      await tela.fechar();
    });
  }
}

test("vazio: fila sem pendência, estoque sem item e item sem movimentação dizem isso, com zero de verdade", async () => {
  const vazio = { corpo: { data: [], pagination: { limit: 200, offset: 0, total: 0 } } };
  const fila = await montar("fila", { responder: ({ url }) => (PRINCIPAL.fila.test(url) ? vazio : undefined) });
  assert.equal(fila.state("empty").length, 1);
  assert.equal(fila.cardValue("Aguardando decisão"), "0");
  await fila.fechar();
  const estoque = await montar("estoque", { responder: ({ url }) => (PRINCIPAL.estoque.test(url) ? { corpo: { data: { items: [], costsVisible: true } } } : undefined) });
  assert.match(estoque.texto(), /Nenhum item encontrado/);
  assert.equal(estoque.cardValue("Itens ativos"), "0");
  await estoque.fechar();
  const detalhe = await montar("item", { responder: ({ url }) => (url.startsWith("/api/v1/stock-movements") ? { corpo: { data: { items: [] } } } : undefined) });
  assert.match(detalhe.texto(), /Nenhuma movimentação registrada/);
  assert.equal(detalhe.cardValue("Movimentações 30d"), "0");
  await detalhe.fechar();
});

test("não encontrado: a aprovação e o item dizem isso e levam de volta à lista", async () => {
  const aprovacaoFora = await montar("aprovacao", { responder: ({ url }) => (PRINCIPAL.aprovacao.test(url) ? { status: 404 } : undefined) });
  assert.equal(aprovacaoFora.state("not-found").length, 1);
  await aprovacaoFora.fechar();
  const itemFora = await montar("item", { responder: ({ url }) => (PRINCIPAL.item.test(url) ? { status: 404 } : undefined) });
  assert.equal(itemFora.state("not-found").length, 1);
  await itemFora.clicar(itemFora.acoes("Ir para a lista de itens")[0]!);
  assert.equal(itemFora.byClass("pat-page-header__title")[0]?.textContent, "Estoque");
  await itemFora.fechar();
});

test("item: movimentações recusadas não mostram número nem lista, e a falha delas não apaga o item", async () => {
  const recusado = await montar("item", { responder: ({ url }) => (url.startsWith("/api/v1/stock-movements") ? { status: 403 } : undefined) });
  assert.equal(recusado.state("forbidden").length, 1);
  assert.equal(recusado.cardValue("Movimentações 30d"), "—");
  assert.equal(recusado.cardValue("Saldo atual"), "20 un");
  await recusado.fechar();
  const falho = await montar("item", { responder: ({ url }) => (url.startsWith("/api/v1/stock-movements") ? { status: 500 } : undefined) });
  assert.equal(falho.state("error").length, 1);
  assert.equal(falho.cardValue("Movimentações 30d"), "—");
  await falho.fechar();
});

// ── Nenhum código interno à vista ───────────────────────────────────────────────────────────────

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const PREFIXOS = ["reg-ap", "ap", "itm", "os", "mov", "cont", "solicitante", "vtr", "ent"];
/** Os mesmos dados, com os identificadores no formato do servidor de verdade. */
const comUuid = (texto: string) => texto.replace(/\b(reg-ap|ap|itm|os|mov|cont|solicitante|vtr|ent)-(\d+)\b/g, (_, prefixo: string, n: string) => `550e8400-e29b-41d4-a716-4466554${PREFIXOS.indexOf(prefixo)}${n.padStart(4, "0")}`);
const semUuid = (texto: string) => texto.replace(/550e8400-e29b-41d4-a716-4466554(\d)(\d{4})/g, (_, i: string, n: string) => `${PREFIXOS[Number(i)]}-${Number(n)}`);

/** O que a pessoa lê, vê na dica do mouse ou ouve no leitor de tela. */
function conferirSemCodigo(tela: Tela, onde: string) {
  const visivel = [tela.texto(), ...tela.all(() => true).flatMap((el) => ["title", "aria-label", "placeholder", "alt"].map((nome) => el.getAttribute(nome) ?? ""))];
  assert.deepEqual(visivel.filter((texto) => UUID.test(texto)).map((texto) => UUID.exec(texto)![0]), [], `código interno em ${onde}`);
}
const responderComUuid = (pedido: Pedido): Resposta => {
  const url = semUuid(pedido.url);
  let corpo = padrao({ ...pedido, url }).corpo;
  // Movimentação e contagem de um item que a lista não trouxe, com viatura e OS que a tela não conhece.
  if (url.startsWith("/api/v1/stock-movements")) corpo = { data: { items: [...movimentos, movimento(9, "saida", -1, 2, { itemId: "itm-99", workOrderId: "os-9", vehicleId: "vtr-1", createdBy: "solicitante-1" })] } };
  if (url === "/api/v1/cycle-counts/cont-1") corpo = { data: { ...contagens[0], entries: [{ id: "ent-1", itemId: "itm-99", systemQuantity: 3, countedQuantity: 2 }, { id: "ent-2", itemId: "itm-1", systemQuantity: 1, countedQuantity: null }] } };
  if (/\/(approve|reject)$/.test(url)) corpo = { data: { ...(corpo as { data: object }).data, decided_by: "solicitante-2", decided_at: horasAtras(0) } };
  return { corpo: JSON.parse(comUuid(JSON.stringify(corpo))) };
};

test("aprovações: nenhum código interno na fila, no detalhe aberto nem na página da aprovação, antes e depois da decisão", async () => {
  const fila = await montar("fila", { responder: responderComUuid });
  conferirSemCodigo(fila, "a fila");
  for (const id of ["ap-1", "ap-3"]) {
    await fila.clicar(fila.row(comUuid(id)));
    conferirSemCodigo(fila, `o detalhe de ${id} na fila`);
  }
  await fila.fechar();
  const pagina = await montar("aprovacao", { responder: responderComUuid, endereco: comUuid("/approvals/ap-1") });
  assert.match(pagina.texto(), /Cancelamento pedido em campo/);
  conferirSemCodigo(pagina, "a página da aprovação");
  await pagina.clicar(pagina.acoes("Aprovar")[0]!);
  assert.match(pagina.texto(), /Decidido em/);
  conferirSemCodigo(pagina, "a aprovação decidida");
  await pagina.fechar();
});

test("estoque e item: nenhum código interno nas listas, nos detalhes, na contagem nem nas dicas", async () => {
  const tela = await montar("estoque", { responder: responderComUuid });
  await tela.clicar(tela.row(comUuid("itm-1")));
  conferirSemCodigo(tela, "os itens");
  await tela.clicar(tela.acoes("Movimentações")[0]!);
  await tela.clicar(tela.row(comUuid("mov-9")));
  assert.match(tela.detalhes()[0]!.textContent, /Item fora desta lista/);
  conferirSemCodigo(tela, "as movimentações");
  await tela.clicar(tela.acoes("Contagem")[0]!);
  await tela.clicar(tela.row(comUuid("cont-1")));
  conferirSemCodigo(tela, "as contagens");
  await tela.clicar(tela.all((el) => el.localName === "button" && el.textContent.trim() === "Abrir")[0]!);
  assert.match(tela.texto(), /Variância/);
  conferirSemCodigo(tela, "a contagem aberta");
  await tela.fechar();

  const detalhe = await montar("item", { responder: responderComUuid, endereco: comUuid("/inventory/itm-1") });
  conferirSemCodigo(detalhe, "o item");
  await detalhe.clicar(detalhe.row(comUuid("mov-9")));
  conferirSemCodigo(detalhe, "a movimentação do item");
  await detalhe.fechar();
});

test("fila: Detalhar fica na mesma linha de Aprovar e Recusar", async () => {
  const tela = await montar("fila");
  await tela.clicar(tela.row("ap-1"));
  const linhas = () => tela.byClass("pat-ab-detail-actions").map((linha) => elements(linha, (el) => el.localName === "button" || el.localName === "a").map((el) => el.textContent.trim()));
  assert.deepEqual(linhas(), [["Aprovar", "Recusar", "Detalhar", "Abrir ordem de serviço"]]);
  await tela.clicar(tela.acoes("Recusar")[0]!);
  assert.deepEqual(linhas(), [["Confirmar reprovação", "Cancelar", "Detalhar", "Abrir ordem de serviço"]]);
  await tela.fechar();
  const sem = await montar("fila", { permissoes: ["work_orders:read"] });
  await sem.clicar(sem.row("ap-1"));
  assert.equal(sem.acoes("Detalhar").length, 1, "quem não decide também abre a página");
  await sem.fechar();
});

test("P-APROVACAO-NOMES: o detalhe apresenta número e nomes fornecidos na leitura", async () => {
  const approval = {
    ...aprovacoes[0],
    status: "approved",
    record_number: "OS-2048",
    requested_by_name: "Pessoa solicitante",
    decided_by: "decisor-interno",
    decided_by_name: "Pessoa responsável",
    decided_at: horasAtras(1),
    reason: "Conferido com a equipe",
    safe_message: "Aguardando decis\u00e3o",
  };
  const tela = await montar("aprovacao", {
    responder: ({ url }) => PRINCIPAL.aprovacao.test(url) ? { corpo: { data: approval } } : undefined,
  });
  try {
    assert.match(tela.texto(), /OS-2048/);
    assert.match(tela.texto(), /Pessoa solicitante/);
    assert.match(tela.texto(), /Pessoa responsável/);
    assert.match(tela.texto(), /Decidido em/);
    assert.match(tela.texto(), /Conferido com a equipe/);
    assert.doesNotMatch(tela.texto(), /Aguardando decis\u00e3o/);
    assert.doesNotMatch(tela.texto(), /solicitante-1|decisor-interno/);
  } finally {
    await tela.fechar();
  }
});

for (const rota of ["estoque", "item"] as const) {
  test(`P-ESTOQUE-VEHICLES-403 (${rota}): consulta veículos só com a permissão da rota`, async () => {
    for (const allowed of [false, true]) {
      const tela = await montar(rota, { permissoes: allowed ? [...TODAS, "vehicles:read"] : TODAS });
      try {
        assert.equal(tela.pedidos.some(({ metodo, url }) => metodo === "GET" && /^\/api\/v1\/vehicles(?:\?|$)/.test(url)), allowed);
        assert.match(tela.texto(), /Material/);
      } finally {
        await tela.fechar();
      }
    }
  });
}

test("fila a 924 px: tipo e data ficam legíveis no detalhe aberto", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = (query) => ({
    matches: query === "(max-width: 1024px)",
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }) as MediaQueryList;
  try {
    const tela = await montar("fila");
    try {
      const headers = tela.all((el) => el.localName === "th").map((el) => el.textContent);
      assert.equal(headers.some((label) => label.includes("Tipo")), false);
      assert.equal(headers.some((label) => label.includes("Solicitado em")), false);
      await tela.clicar(tela.row("ap-1"));
      assert.match(tela.texto(), /Ordem de serviço/);
      assert.match(tela.texto(), /Solicitado em/i);
    } finally {
      await tela.fechar();
    }
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

test("T-CENTRAL-PERM-OS: poder cancelar a ordem não oferece a decisão na ficha", async () => {
  const tela = await montar("os", { permissoes: ["work_orders:read", "work_orders:cancel"] });
  try {
    assert.match(tela.texto(), /Aprovação operacional/);
    assert.equal(tela.acoes("Aprovar").length, 0, "cancel não autoriza Aprovar");
    assert.equal(tela.acoes("Recusar").length + tela.acoes("Reprovar").length, 0, "cancel não autoriza recusar");
  } finally {
    await tela.fechar();
  }
});

test("T-CENTRAL-OS: a ficha usa os nomes e o número do servidor e atualiza após decidir", async () => {
  const original = { ...aprovacoes[0]!, requested_by_name: "Pessoa de Campo", record_number: "OS-2840" };
  const tela = await montar("os", {
    responder: ({ metodo, url }) => {
      if (url.startsWith("/api/v1/approvals/pending")) return { corpo: { data: [original] } };
      if (metodo === "POST" && url.endsWith("/ap-1/approve")) {
        return { corpo: { data: {
          ...original, status: "approved", decided_by: "chave-pessoa-revisora", decided_by_name: "Pessoa Revisora",
          decided_at: horasAtras(0), safe_message: "Aprovação registrada.",
        } } };
      }
      return undefined;
    },
  });
  try {
    assert.match(tela.texto(), /Pessoa de Campo/);
    assert.match(tela.texto(), /Número do registro\s*OS-2840/);
    assert.doesNotMatch(tela.texto(), /solicitante-1/);
    await tela.clicar(tela.acoes("Aprovar")[0]!);
    assert.deepEqual(tela.posts().map(({ url }) => url), ["/api/v1/approvals/ap-1/approve"]);
    assert.match(tela.texto(), /Pessoa Revisora/);
    assert.match(tela.texto(), /Aprovação registrada/);
    assert.doesNotMatch(tela.texto(), /chave-pessoa-revisora/);
  } finally {
    await tela.fechar();
  }
});

test("T-CENTRAL-TROCA: a central descarta os avisos da pessoa anterior enquanto a próxima sessão carrega", async () => {
  const title = "Revisão de viatura agendada";
  const entry = {
    id: "aviso-teste", title, message: "Conferir o agendamento", notifyAt: horasAtras(-24),
    visibility: "private", status: "pending", sourceType: "manual", mine: true,
  };
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const tela = await montar("central", {
    permissoes: ["notifications:read", "notifications:create"],
    responder: ({ url }) => url.startsWith("/api/v1/notifications/scheduled/central")
      ? { corpo: { data: [entry] } } : undefined,
  });
  try {
    assert.equal(tela.texto().includes(title), true);
    tela.estado.responder = ({ url }) => url.startsWith("/api/v1/notifications/scheduled/central")
      ? { espera: wait, corpo: { data: [] } } : undefined;
    await tela.trocarPessoa();
    assert.equal(tela.texto().includes(title), false, "a resposta anterior ainda está visível");
  } finally {
    release();
    await tela.fechar();
  }
});

test("T-CENTRAL-FILTROS: a central abre as datas só pelo botão Filtrar", async () => {
  const tela = await montar("central", { permissoes: ["notifications:create"] });
  const datas = () => tela.all((el) => el.localName === "input" && propsOf(el).type === "date");
  try {
    assert.equal(datas().length, 0, "filtros de data começam fechados");
    assert.equal(tela.acoes("Filtrar")[0]?.getAttribute("aria-expanded"), "false");
    await tela.clicar(tela.acoes("Filtrar")[0]!);
    assert.equal(datas().length, 2);
    await tela.clicar(tela.acoes("Filtrar")[0]!);
    assert.equal(datas().length, 0);
  } finally {
    await tela.fechar();
  }
});

test("T-CENTRAL-PERM-AVISOS: a leitura do sino não oferece ações de atualização", async () => {
  const entry = {
    id: "aviso-1", type: "approval.approved", title: "Aprovação registrada", message: "A aprovação operacional foi registrada.",
    severity: "success", status: "unread", sourceType: "work_order", createdAt: horasAtras(1), updatedAt: horasAtras(1),
  };
  for (const editavel of [false, true]) {
    const tela = await montar("avisos", {
      permissoes: editavel ? ["notifications:read", "notifications:update"] : ["notifications:read"],
      responder: ({ url }) => PRINCIPAL.avisos.test(url) ? { corpo: { data: [entry] } } : undefined,
    });
    try {
      await tela.clicar(tela.row(entry.id));
      assert.match(tela.texto(), /A aprovação operacional foi registrada/);
      assert.equal(tela.acoes("Marcar como lida").length, Number(editavel), "leitura não autoriza Marcar como lida");
      assert.equal(tela.acoes("Marcar todas como lidas").length, Number(editavel), "leitura não autoriza Marcar todas como lidas");
      assert.equal(tela.acoes("Arquivar").length, Number(editavel), "leitura não autoriza Arquivar");
    } finally {
      await tela.fechar();
    }
  }
});
