import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";
import { abrirArnesDoGate } from "./helpers/san3-18-gate.js";

// B-LEG-M04-03a (T4) — as DUAS rotas de lista na forma real: a matriz dos 32 perfis do catálogo com o
// motivo certo de cada 403, o recorte de lado valendo nas LINHAS E NO TOTAL (R8/M9), o 403 do lado
// pedido e não permitido, os 400 de parâmetro inválido, os campos exatos do contrato (§5.1, sem
// tenant_id) e o caso JWT da classe de módulo da emenda em-m0403a-q4-870: com Financeiro provisionado
// a rota responde (200/403 por permissão), sem Financeiro é 403 module_not_enabled, e NUNCA
// route_module_unclassified.
// Molde do arnês: tests/leg-m04-02a-title-access-routes.test.ts (dev-headers) e
// tests/b-leg-m08-05p-address-route.test.ts (gate JWT).

test("T4: matriz dos 32 perfis do catálogo × 2 rotas — 200/403 com o motivo certo", async () => {
  await withListsApi(async ({ baseUrl, tenantA }) => {
    const { DEFAULT_ROLES, ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
    assert.equal(DEFAULT_ROLES.length, 32, "o catálogo tem 32 perfis");
    for (const role of DEFAULT_ROLES) {
      // Oráculo independente: lido do catálogo, sem chamar canActOnTitle/titleRoutePermissions.
      const perms: readonly string[] = ROLE_PERMISSIONS[role];
      const temPortaoTitulos =
        perms.includes("financial_titles:read") ||
        perms.includes("financial_receivables:read") ||
        perms.includes("financial_payables:read");
      const temLadoReceber = perms.includes("financial_titles:read") || perms.includes("financial_receivables:read");
      const temLeituraLancamento = perms.includes("financial_entries:read");
      const legacy = role.startsWith("legacy_");
      // GET /financial-titles está classificada nas telas do Financeiro; para perfil legacy_ o portão de
      // tela cobra a chave da PRIMEIRA tela que casa com /finance (finance.receivables).
      const temTelaReceivables = perms.includes("screen:finance.receivables");

      const base = roleHeaders(tenantA, role);
      const headersTitulos = legacy ? { ...base, "x-screen-path": "/finance" } : base;
      const titulos = await requestJson(baseUrl, "/api/v1/financial-titles?view=receivable_open", { headers: headersTitulos });
      const motivoTitulos = !temPortaoTitulos
        ? "permission_required"
        : legacy && !temTelaReceivables
          ? "screen_permission_required"
          : !temLadoReceber
            ? "direction_forbidden"
            : undefined;
      assert.equal(titulos.status, motivoTitulos === undefined ? 200 : 403, `GET /financial-titles?view=receivable_open como ${role}`);
      if (motivoTitulos !== undefined) {
        assert.equal(titulos.body.error.reason, motivoTitulos, `motivo do 403 de /financial-titles como ${role}`);
      }

      // /financial-settlements NÃO está classificada em tela nenhuma: nenhum perfil recebe
      // screen_permission_required aqui (o portão é financial_entries:read + o lado no serviço).
      const liquidacoes = await requestJson(baseUrl, "/api/v1/financial-settlements?view=received", { headers: base });
      const motivoLiquidacoes = !temLeituraLancamento
        ? "permission_required"
        : !temLadoReceber
          ? "direction_forbidden"
          : undefined;
      assert.equal(liquidacoes.status, motivoLiquidacoes === undefined ? 200 : 403, `GET /financial-settlements?view=received como ${role}`);
      if (motivoLiquidacoes !== undefined) {
        assert.equal(liquidacoes.body.error.reason, motivoLiquidacoes, `motivo do 403 de /financial-settlements como ${role}`);
      }
      for (const resposta of [titulos, liquidacoes]) {
        assert.notEqual(resposta.body?.error?.reason, "route_module_unclassified", `a classe de módulo existe (emenda) — ${role}`);
      }
    }
  });
});

test("T4: recorte de lado vale nas LINHAS E NO TOTAL; lado pedido e não permitido é 403 direction_forbidden", async () => {
  await withListsApi(async ({ baseUrl, tenantA, semeadura }) => {
    const pleno = roleHeaders(tenantA, "finance");
    // Quem só tem o lado a receber (+ leitura de lançamento para a rota de liquidações).
    const soReceber = permissionHeaders(tenantA, "tenant_admin", ["financial_receivables:read", "financial_entries:read"]);

    // Perfil pleno: os dois lados visíveis.
    const receberPleno = await requestJson(baseUrl, "/api/v1/financial-titles?view=receivable_open", { headers: pleno });
    assert.equal(receberPleno.status, 200);
    assert.deepEqual(receberPleno.body.aggregate, { count: 2, amountCents: 30000, paidCents: 0, balanceCents: 30000 }, "pleno: aggregate a receber");
    const pagarPleno = await requestJson(baseUrl, "/api/v1/financial-titles?view=payable_open", { headers: pleno });
    assert.equal(pagarPleno.status, 200);
    assert.deepEqual(pagarPleno.body.aggregate, { count: 1, amountCents: 40000, paidCents: 0, balanceCents: 40000 }, "pleno: aggregate a pagar");
    const pagosPleno = await requestJson(baseUrl, "/api/v1/financial-settlements?view=paid", { headers: pleno });
    assert.equal(pagosPleno.status, 200);
    assert.deepEqual(pagosPleno.body.items.map((item: any) => item.entryId), [semeadura.paidEntry], "pleno: pagos");
    assert.deepEqual(pagosPleno.body.aggregate, { count: 1, amountCents: 8000 }, "pleno: aggregate pagos");

    // Só a receber: a vista a pagar é 403 ANTES de consultar; a vista a receber traz só o seu lado.
    const pagarNegado = await requestJson(baseUrl, "/api/v1/financial-titles?view=payable_open", { headers: soReceber });
    assert.equal(pagarNegado.status, 403, "vista do lado não permitido");
    assert.equal(pagarNegado.body.error.reason, "direction_forbidden");

    const directionNegado = await requestJson(baseUrl, "/api/v1/financial-titles?direction=payable", { headers: soReceber });
    assert.equal(directionNegado.status, 403, "direction pedido e não permitido (sem view)");
    assert.equal(directionNegado.body.error.reason, "direction_forbidden");

    const receber = await requestJson(baseUrl, "/api/v1/financial-titles?view=receivable_open", { headers: soReceber });
    assert.equal(receber.status, 200);
    assert.deepEqual(receber.body.items.map((item: any) => item.id).sort(), [...semeadura.receivableTitles].sort(), "linhas só do lado permitido");
    // M9 — o TOTAL é do recorte: se o aggregate ignorasse o recorte de lado, conteria o título a pagar
    // (count 3 / 70000 centavos) em vez de (count 2 / 30000).
    assert.deepEqual(receber.body.aggregate, { count: 2, amountCents: 30000, paidCents: 0, balanceCents: 30000 }, "aggregate só do lado permitido");
    assert.equal(receber.body.pagination.total, 2, "total da página só do lado permitido");

    const pagosNegado = await requestJson(baseUrl, "/api/v1/financial-settlements?view=paid", { headers: soReceber });
    assert.equal(pagosNegado.status, 403, "liquidações: vista do lado não permitido");
    assert.equal(pagosNegado.body.error.reason, "direction_forbidden");

    const recebidos = await requestJson(baseUrl, "/api/v1/financial-settlements?view=received", { headers: soReceber });
    assert.equal(recebidos.status, 200);
    assert.deepEqual(recebidos.body.items.map((item: any) => item.entryId), [semeadura.receivedEntry], "liquidações só do lado permitido");
    assert.deepEqual(recebidos.body.aggregate, { count: 1, amountCents: 5000 }, "aggregate das liquidações só do lado permitido (M9)");
  });
});

test("T4: 400 de parâmetro inválido nas duas rotas; sem view a rota de títulos segue leniente como hoje", async () => {
  await withListsApi(async ({ baseUrl, tenantA }) => {
    const headers = roleHeaders(tenantA, "finance");

    const viewInvalida = await requestJson(baseUrl, "/api/v1/financial-titles?view=everything", { headers });
    assert.equal(viewInvalida.status, 400, "view fora da lista fechada");
    assert.equal(viewInvalida.body.error.reason, "invalid_view");

    const dataInvalida = await requestJson(baseUrl, "/api/v1/financial-titles?view=receivable_open&from=2027-13-45", { headers });
    assert.equal(dataInvalida.status, 400, "data civil inválida com view");
    assert.equal(dataInvalida.body.error.reason, "invalid_from");

    const limitInvalido = await requestJson(baseUrl, "/api/v1/financial-titles?view=receivable_open&limit=0", { headers });
    assert.equal(limitInvalido.status, 400);
    assert.equal(limitInvalido.body.error.reason, "invalid_limit");

    // SEM view, a rota responde exatamente como hoje: datas lenientes (inválida → ignorada, 200).
    const semView = await requestJson(baseUrl, "/api/v1/financial-titles?from=2027-13-45", { headers });
    assert.equal(semView.status, 200, "sem view o filtro de data segue leniente");
    assert.equal(semView.body.aggregate, undefined, "sem view o envelope NÃO ganha aggregate");
    // B-LEG-M04-07 — sem view, `party_id` filtra em qualquer situação; malformado é 400, nunca a lista inteira.
    const deNinguem = await requestJson(baseUrl, `/api/v1/financial-titles?party_id=${randomUUID()}`, { headers });
    assert.deepEqual([deNinguem.status, deNinguem.body.items, deNinguem.body.pagination.total], [200, [], 0]);
    assert.ok(semView.body.pagination.total > 0, "a mesma lista sem a pessoa tem títulos");
    assert.equal((await requestJson(baseUrl, "/api/v1/financial-titles?party_id=x", { headers })).status, 400);

    const viewAusente = await requestJson(baseUrl, "/api/v1/financial-settlements", { headers });
    assert.equal(viewAusente.status, 400, "view é obrigatória em settlements");
    assert.equal(viewAusente.body.error.reason, "invalid_view");

    const dataInvalidaPagamento = await requestJson(baseUrl, "/api/v1/financial-settlements?view=received&to=abc", { headers });
    assert.equal(dataInvalidaPagamento.status, 400);
    assert.equal(dataInvalidaPagamento.body.error.reason, "invalid_to");

    const limitGrande = await requestJson(baseUrl, "/api/v1/financial-settlements?view=received&limit=101", { headers });
    assert.equal(limitGrande.status, 400);
    assert.equal(limitGrande.body.error.reason, "invalid_limit");

    const offsetNegativo = await requestJson(baseUrl, "/api/v1/financial-settlements?view=received&offset=-1", { headers });
    assert.equal(offsetNegativo.status, 400);
    assert.equal(offsetNegativo.body.error.reason, "invalid_offset");
  });
});

test("T4: campos exatos do contrato (§5.1) — envelope, linha e aggregate; tenant_id nunca aparece", async () => {
  await withListsApi(async ({ baseUrl, tenantA, semeadura }) => {
    const headers = roleHeaders(tenantA, "finance");

    const titulos = await requestJson(baseUrl, "/api/v1/financial-titles?view=receivable_open", { headers });
    assert.equal(titulos.status, 200);
    assert.deepEqual(Object.keys(titulos.body).sort(), ["aggregate", "items", "pagination"], "envelope da lista com view");
    assert.deepEqual(Object.keys(titulos.body.aggregate).sort(), ["amountCents", "balanceCents", "count", "paidCents"], "aggregate do título (R1: centavos)");
    assert.deepEqual(titulos.body.pagination, { limit: 20, offset: 0, total: 2 }, "paginação com os totais do lado inteiro");
    const linhaTitulo = titulos.body.items.find((item: any) => item.id === semeadura.receivableTitles[0]);
    assert.equal(linhaTitulo.amount, 100, "amount da linha segue em valor nominal (o aggregate é em centavos)");
    assert.equal(linhaTitulo.overdue, false, "overdue derivado no backend");

    const liquidacoes = await requestJson(baseUrl, "/api/v1/financial-settlements?view=received", { headers });
    assert.equal(liquidacoes.status, 200);
    assert.deepEqual(Object.keys(liquidacoes.body).sort(), ["aggregate", "items", "limit", "offset"], "envelope de liquidações (§5.1)");
    assert.deepEqual(Object.keys(liquidacoes.body.aggregate).sort(), ["amountCents", "count"], "aggregate de liquidações (R2: só dinheiro)");
    assert.equal(liquidacoes.body.items.length, 1);
    const linha = liquidacoes.body.items[0];
    assert.deepEqual(
      Object.keys(linha).sort(),
      ["accountId", "amountCents", "document", "entryId", "occurredAt", "partyName", "paymentMethod", "titleId"],
      "campos exatos da linha de liquidação",
    );
    assert.equal(linha.entryId, semeadura.receivedEntry);
    assert.equal(linha.titleId, semeadura.receivableTitles[0]);
    assert.equal(linha.amountCents, 5000, "dinheiro em centavos (R1)");
    assert.ok(!Number.isNaN(Date.parse(linha.occurredAt)), "occurredAt é ISO-8601");

    // §2.8 — nenhuma resposta traz tenant_id (nem o valor bruto do id da organização).
    for (const resposta of [titulos, liquidacoes]) {
      assert.equal(resposta.body.tenant_id, undefined);
      assert.equal(resposta.body.items.tenant_id, undefined);
      assert.equal(JSON.stringify(resposta.body).includes(tenantA.id), false, "o id da organização nunca aparece no corpo");
    }
  });
});

// Emenda em-m0403a-q4-870 (C4/T4) — o caso JWT da classe de módulo: o gate decide ANTES do roteador.
test("T4 (gate JWT): com Financeiro a rota responde por permissão; sem Financeiro é module_not_enabled; nunca route_module_unclassified", async () => {
  const gate = await abrirArnesDoGate();
  try {
    const comFinanceiro = gate.criarOrganizacao(["dashboard", "finance"]);
    const semFinanceiro = gate.criarOrganizacao(["dashboard"]);
    const usuarioFinance = gate.criarUsuario(comFinanceiro.id, ["finance"]);
    const usuarioSupport = gate.criarUsuario(comFinanceiro.id, ["support"]);
    const usuarioOrgSem = gate.criarUsuario(semFinanceiro.id, ["finance"]);

    const tokenFinance = await gate.token({ tenantId: comFinanceiro.id, userId: usuarioFinance.id, email: usuarioFinance.email, roles: ["finance"] });
    const tokenSupport = await gate.token({ tenantId: comFinanceiro.id, userId: usuarioSupport.id, email: usuarioSupport.email, roles: ["support"] });
    const tokenOrgSem = await gate.token({ tenantId: semFinanceiro.id, userId: usuarioOrgSem.id, email: usuarioOrgSem.email, roles: ["finance"] });

    const permitido = await gate.chamar("GET", "/api/v1/financial-settlements?view=received", { token: tokenFinance });
    assert.equal(permitido.status, 200, `org com Financeiro + financial_entries:read → 200 (recebido: ${permitido.status} ${permitido.reason})`);

    const semChave = await gate.chamar("GET", "/api/v1/financial-settlements?view=received", { token: tokenSupport });
    assert.equal(semChave.status, 403, "org com Financeiro, perfil sem a chave → 403");
    assert.equal(semChave.reason, "permission_required", "o motivo é a permissão, não a classe");

    const semModulo = await gate.chamar("GET", "/api/v1/financial-settlements?view=received", { token: tokenOrgSem });
    assert.equal(semModulo.status, 403, "org sem Financeiro → 403");
    assert.equal(semModulo.reason, "module_not_enabled", "a classe finance exige o módulo provisionado");

    const titulos = await gate.chamar("GET", "/api/v1/financial-titles?view=receivable_open", { token: tokenFinance });
    assert.equal(titulos.status, 200, "a rota de títulos com view segue funcionando com JWT");

    for (const resposta of [permitido, semChave, semModulo, titulos]) {
      assert.notEqual(resposta.reason, "route_module_unclassified", "a rota nasce classificada em route-modules.ts (passo 0 da emenda)");
    }
  } finally {
    await gate.fechar();
  }
});

// ---------- harness (molde de tests/leg-m04-02a-title-access-routes.test.ts) ----------

type Semeadura = {
  readonly receivableTitles: readonly string[];
  readonly payableTitles: readonly string[];
  readonly receivedEntry: string;
  readonly paidEntry: string;
};

type ListsApiContext = {
  readonly baseUrl: string;
  readonly tenantA: Tenant;
  readonly tenantB: Tenant;
  readonly semeadura: Semeadura;
};

async function withListsApi(callback: (context: ListsApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const [
    { createApp },
    titulos,
    lancamentos,
    liquidacoes,
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/financial-titles/index.js"),
    import("../src/modules/financial-entries/financial-entry.service.js"),
    import("../src/modules/financial-entries/financial-settlement.service.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);

  titulos.resetFinancialTitleRuntimeForTests();
  lancamentos.resetFinancialEntryRuntimeForTests();
  liquidacoes.resetFinancialSettlementRuntimeForTests();

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Organização M04 03a A", modules: ["dashboard", "finance"] });
  const tenantB = core.createTenant({ name: "Organização M04 03a B", modules: ["dashboard", "finance"] });

  // Semente pelos singletons em memória (molde do T1): 2 títulos a receber (100 + 200), 1 a pagar
  // (400), 1 baixa recebida (50) e 1 paga (80) — o suficiente para o recorte de lado em linhas E total.
  const repoTitulos = titulos.getMemoryFinancialTitleRepositoryForTests();
  const repoLancamentos = lancamentos.getMemoryFinancialEntryRepositoryForTests();
  const conta = randomUUID();
  const receivableTitles: string[] = [];
  for (const amount of [100, 200]) {
    const criado = await repoTitulos.create({
      tenantId: tenantA.id,
      direction: "receivable",
      partyType: "customer",
      partyName: `Cliente ${amount}`,
      amount,
      currency: "BRL",
      issueDate: new Date("2027-03-01T00:00:00.000Z"),
      dueDate: new Date(`2027-03-1${receivableTitles.length + 1}T00:00:00.000Z`),
      status: "open",
      competencia: "2027-03",
    });
    receivableTitles.push(criado.id);
  }
  const payableTitles: string[] = [];
  const payable = await repoTitulos.create({
    tenantId: tenantA.id,
    direction: "payable",
    partyType: "supplier",
    partyName: "Fornecedor 400",
    amount: 400,
    currency: "BRL",
    issueDate: new Date("2027-03-01T00:00:00.000Z"),
    dueDate: new Date("2027-03-12T00:00:00.000Z"),
    status: "open",
    competencia: "2027-03",
  });
  payableTitles.push(payable.id);
  const receivedEntry = await repoLancamentos.create({
    tenantId: tenantA.id,
    accountId: conta,
    titleId: receivableTitles[0],
    direction: "in",
    amount: 50,
    currency: "BRL",
    paymentMethod: "pix",
    occurredAt: new Date("2027-04-01T15:00:00.000Z"),
    competencia: "2027-04",
  });
  const paidEntry = await repoLancamentos.create({
    tenantId: tenantA.id,
    accountId: conta,
    titleId: payable.id,
    direction: "out",
    amount: 80,
    currency: "BRL",
    paymentMethod: "transfer",
    occurredAt: new Date("2027-04-02T15:00:00.000Z"),
    competencia: "2027-04",
  });

  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  try {
    await callback({
      baseUrl: await getBaseUrl(server),
      tenantA,
      tenantB,
      semeadura: { receivableTitles, payableTitles, receivedEntry: receivedEntry.id, paidEntry: paidEntry.id },
    });
  } finally {
    await closeServer(server);
    titulos.resetFinancialTitleRuntimeForTests();
    lancamentos.resetFinancialEntryRuntimeForTests();
    liquidacoes.resetFinancialSettlementRuntimeForTests();
  }
}

function roleHeaders(tenant: Tenant, role: string): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": role };
}

function permissionHeaders(tenant: Tenant, role: string, permissions: readonly Permission[]): Record<string, string> {
  return { ...roleHeaders(tenant, role), "x-permissions": permissions.join(",") };
}

async function requestJson(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}