import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { Prisma, type PrismaClient } from "@prisma/client";

import { authSessionStorageKey } from "../../frontend/src/modules/auth/auth.storage.js";
import { createE2ePrisma, resetSecondFactorEnrollment } from "./apoio/banco.js";
import { generateTotp } from "../../src/modules/auth/services/account-security.crypto.js";
import {
  DEMO_EMAIL,
  DEMO_ORGANIZATION,
  DEMO_PASSWORD,
  PLATFORM_EMAIL,
  PLATFORM_PASSWORD,
  SESSAO_ADMIN,
  entrarPelaTela,
  entrarPelaTelaComSegundoFator,
  escolherOrganizacaoDemo,
  esquecerSegredoTotp,
  guardarCorpoDaConfirmacao,
  guardarSegredoTotp,
} from "./apoio/sessao.js";

const emptyStorageState = { cookies: [], origins: [] };
const apiPort = process.env.E2E_API_PORT ?? "3442";
const apiBaseUrl = process.env.E2E_API_BASE_URL ?? `http://127.0.0.1:${apiPort}/api/v1`;
const e2eChecklistId = "11111111-2222-4333-8444-555555555555";
const e2eVehicleComponentId = "11111111-2222-4333-8444-555555555556";
const e2ePhotoComponentId = "11111111-2222-4333-8444-555555555557";

let demoTenantId = "";

test.use({ storageState: SESSAO_ADMIN });

test.beforeAll(async () => {
  const prisma = createE2ePrisma();

  try {
    const tenant = await prisma.tenant.findUnique({
      where: { slug: "demo" },
      select: { id: true },
    });

    if (!tenant) {
      throw new Error("Tenant demo nao encontrado. Execute npm run db:seed antes do E2E.");
    }

    demoTenantId = tenant.id;
    await prisma.checklistTemplate.upsert({
      where: {
        tenant_id_id: {
          tenant_id: tenant.id,
          id: e2eChecklistId,
        },
      },
      create: {
        id: e2eChecklistId,
        tenant_id: tenant.id,
        name: "E2E Coleta obrigatoria",
        description: "Template publicado para validar runtime web no E2E.",
        type: "towing_collection",
        status: "published",
        version: 1,
        schema: { source: "e2e" },
        published_at: new Date(),
      },
      update: {
        name: "E2E Coleta obrigatoria",
        description: "Template publicado para validar runtime web no E2E.",
        type: "towing_collection",
        status: "published",
        version: 1,
        schema: { source: "e2e" },
        published_at: new Date(),
        deleted_at: null,
      },
    });
    await upsertChecklistComponent(prisma, tenant.id, {
      id: e2eVehicleComponentId,
      component_key: "vehicle_selector",
      type: "vehicle_selector",
      label: "Tipo de veiculo",
      required: true,
      order_index: 0,
      config: { options: [{ value: "car", label: "Carro" }] },
    });
    await upsertChecklistComponent(prisma, tenant.id, {
      id: e2ePhotoComponentId,
      component_key: "photo_upload",
      type: "photo_upload",
      label: "Foto obrigatoria",
      required: true,
      order_index: 1,
      config: { minPhotos: 1 },
    });
  } finally {
    await prisma.$disconnect();
  }
});

test("T-J4-08: baixa agrupada, cheque, caixa e extrato preservam a jornada do Financeiro", async ({ page }) => {
  const suffix = randomUUID().slice(0, 8);
  const customer = "Cliente E2E J4";
  const installment = `J4-${suffix}-1`;
  const chequeInstallment = `J4-${suffix}-2`;
  const prisma = createE2ePrisma();
  const { yard, account, category, firstTitle, chequeTitle } = await test.step("Prepara conta e duas parcelas no pátio do E2E", async () => {
    try {
      const yard = await prisma.yard.findFirstOrThrow({
        where: { tenant_id: demoTenantId, active: true },
        orderBy: { created_at: "asc" },
        select: { id: true, name: true },
      });
      const account = await prisma.financialAccount.create({
        data: { tenant_id: demoTenantId, name: `Conta E2E J4 ${suffix}`, kind: "cash", currency: "BRL" },
      });
      await prisma.financialAccountYard.create({
        data: { tenant_id: demoTenantId, account_id: account.id, yard_id: yard.id },
      });
      const category = await prisma.financialCategory.create({
        data: { tenant_id: demoTenantId, kind: "HISTORICO", name: `Recebimento E2E J4 ${suffix}` },
        select: { id: true },
      });
      const now = new Date();
      const title = (document: string, amount: number) => prisma.financialTitle.create({
        data: {
          tenant_id: demoTenantId, yard_id: yard.id, account_id: account.id, direction: "receivable",
          party_type: "customer", party_name: customer, document, amount, issue_date: now, due_date: now,
          competencia: new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(now),
        },
        select: { id: true },
      });
      const firstTitle = await title(installment, 100);
      const chequeTitle = await title(chequeInstallment, 70);
      return { yard, account, category, firstTitle, chequeTitle };
    } finally {
      await prisma.$disconnect();
    }
  });

  await page.goto("/finance");
  await page.locator("summary", { hasText: "Mais ações" }).click();
  await expect(page.getByRole("group", { name: "Atalhos do Financeiro" })).toBeVisible();
  const token = await page.evaluate((key) => {
    const stored = localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as { accessToken: string }).accessToken : null;
  }, authSessionStorageKey);
  expect(Boolean(token), "sessão autenticada do preparo E2E").toBe(true);
  const headers = { Authorization: `Bearer ${token}` };
  const sessionId = await test.step("Abre a gaveta do pátio com R$ 100", async () => {
    const response = await page.request.post(`${apiBaseUrl}/financial-cash-sessions/open`, {
      headers, data: { yard_id: yard.id, account_id: account.id, opening_amount: 100 },
    });
    expect(response.status()).toBe(201);
    const body = await response.json() as { data: { id: string } };
    return body.data.id;
  });

  const batch = await test.step("Registra uma parcela em dinheiro e Pix e a outra em cheque", async () => {
    await page.reload();
    await page.locator("summary", { hasText: "Mais ações" }).click();
    await page.getByRole("group", { name: "Atalhos do Financeiro" }).getByRole("button", { name: "Baixa agrupada" }).click();
    const modal = page.getByRole("dialog", { name: "Baixa agrupada" });
    await modal.getByRole("combobox", { name: /^Pátio/ }).selectOption(yard.id);
    await modal.getByRole("checkbox", { name: `Marcar ${installment} · ${customer}` }).check();
    await modal.getByRole("checkbox", { name: `Marcar ${chequeInstallment} · ${customer}` }).check();
    await modal.getByRole("button", { name: "Continuar" }).click();
    await modal.getByLabel("Conta que recebeu").selectOption(account.id);
    await modal.getByLabel("Histórico bancário").selectOption(category.id);
    await modal.locator(`tr[data-row-key="${firstTitle.id}"]`).click();
    await modal.getByLabel("Como esta parcela é paga").selectOption("dividir");
    await modal.getByLabel("Primeiro valor (R$)").fill("60,00");
    await modal.getByLabel("Primeiro meio").selectOption("cash");
    await modal.getByLabel("Segundo meio").selectOption("pix");

    await modal.locator(`tr[data-row-key="${chequeTitle.id}"]`).click();
    await modal.getByLabel("Como esta parcela é paga").selectOption("cheque");
    await modal.getByLabel("Número do cheque").fill(suffix);
    await modal.getByLabel("Banco", { exact: true }).fill("001");
    await modal.getByLabel("Liquidação").selectOption("sight");
    const posted = page.waitForResponse((response) =>
      response.url() === `${apiBaseUrl}/financial-title-settlement-batches` && response.request().method() === "POST");
    await modal.getByRole("button", { name: "Confirmar baixa" }).click();
    const response = await posted;
    expect(response.status()).toBe(201);
    await expect(modal.getByRole("status").filter({ hasText: `Baixa registrada em ${yard.name}.` })).toBeVisible();
    const { data } = await response.json() as { data: { id: string; status: string; chequeIds: string[]; entryIds: string[] } };
    expect(data.status).toBe("pending_cheque");
    expect(data.entryIds).toHaveLength(2);
    expect(data.chequeIds).toHaveLength(1);
    return data;
  });

  await test.step("Confere os três meios no lote e o cheque ainda pendente", async () => {
    const response = await page.request.get(`${apiBaseUrl}/financial-title-settlement-batches/${batch.id}`, { headers });
    expect(response.status()).toBe(200);
    expect((await response.json()).data).toMatchObject({
      id: batch.id, yardId: yard.id, total: 170,
      lines: expect.arrayContaining([
        expect.objectContaining({ financialTitleId: firstTitle.id, paymentMethod: "cash", amount: 60 }),
        expect.objectContaining({ financialTitleId: firstTitle.id, paymentMethod: "pix", amount: 40 }),
        expect.objectContaining({ financialTitleId: chequeTitle.id, paymentMethod: "check", amount: 70, chequeStatus: "registered" }),
      ]),
    });
  });

  await test.step("Lança R$ 5 e fecha a gaveta em R$ 165, sem diferença", async () => {
    const movement = await page.request.post(`${apiBaseUrl}/financial-entries`, {
      headers, data: { yard_id: yard.id, account_id: account.id, direction: "in", payment_method: "cash", amount: 5 },
    });
    expect(movement.status()).toBe(201);
    const closed = await page.request.post(`${apiBaseUrl}/financial-cash-sessions/${sessionId}/close`, {
      headers, data: { counted_amount: 165 },
    });
    expect(closed.status()).toBe(200);
    expect((await closed.json()).data).toMatchObject({ status: "closed", expected_amount: 165, difference_amount: 0 });
  });

  await test.step("Extrato conserva o lote e só carimba a gaveta nas entradas em dinheiro", async () => {
    const response = await page.request.get(`${apiBaseUrl}/financial-accounts/${account.id}/statement`, { headers });
    expect(response.status()).toBe(200);
    const { data } = await response.json() as { data: { items: { entry: Record<string, unknown> }[] } };
    const entries = data.items.map(({ entry }) => entry);
    expect(entries).toHaveLength(3);
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ settlement_batch_id: batch.id, paymentMethod: "cash", amount: 60, cashSessionId: sessionId }),
      expect.objectContaining({ settlement_batch_id: batch.id, paymentMethod: "pix", amount: 40, cashSessionId: null }),
      expect.objectContaining({ settlement_batch_id: null, paymentMethod: "cash", amount: 5, cashSessionId: sessionId }),
    ]));
  });
});

test.describe("entrada pela tela", () => {
  test.use({ storageState: emptyStorageState });

  test("login real cria sessao, credenciais invalidas exibem erro e rota protegida exige auth", async ({ page }) => {
  await page.goto("/administrator/checklists");
  await expect(page).toHaveURL(/\/login$/);

  const invalid = await entrarPelaTela(page, DEMO_EMAIL, "senha-invalida");
  expect(invalid.status()).toBe(401);
  await expect(page.getByText(/e-mail ou senha inválidos/i)).toBeVisible();

  await resetDemoAuthState();
  const valid = await entrarPelaTelaComSegundoFator(page, DEMO_EMAIL, DEMO_PASSWORD);
  expect(valid.status()).toBe(200);
  await expect(page).toHaveURL(/\/select-context$/);

  const session = await page.evaluate(() => window.localStorage.getItem("erp-techsolutions.auth-session"));
  expect(session).toContain(DEMO_EMAIL);
  expect(session).toContain("accessToken");
  expect(session).toContain("refreshToken");
  });

  // B-LEG-M11-05F (E3-2b) — o percurso do 2º fator PELA INTERFACE: cadastro do autenticador, código e
  // entrada direta, sem códigos de reserva. Parte do estado sem cadastro.
  test("segundo fator: cadastro do autenticador pela tela e entrada direta sem códigos de reserva", async ({ page }) => {
  await resetDemoAuthState();

  const login = await entrarPelaTela(page, DEMO_EMAIL, DEMO_PASSWORD);
  expect(login.status()).toBe(401);
  await expect(page.getByText("Proteja sua conta", { exact: true })).toBeVisible();

  for (const width of [924, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await test.info().attach(`d01-cadastro-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
  await page.getByRole("button", { name: "Não consigo ler o QR", exact: true }).click();
  const secret = (await page.locator(".ps-login__form code").first().innerText()).replace(/\s+/g, "");
  expect(secret.length).toBeGreaterThan(0);
  await page.locator(".ps-login__input").fill(generateTotp(secret).code);

  const confirmacao = page.waitForResponse(
    (response) => response.url().endsWith("/api/v1/auth/mfa/challenge/confirm") && response.request().method() === "POST",
  );
  const corpoDaConfirmacao = await guardarCorpoDaConfirmacao(page);
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  const confirmado = await confirmacao;
  expect(confirmado.status()).toBe(200);
  expect(corpoDaConfirmacao()).toMatchObject({ data: { recovery_codes: [] } });
  await expect(page.getByText("Guarde seus códigos", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Guardei meus códigos")).toHaveCount(0);

  await expect(page).toHaveURL(/\/select-context$/);
  guardarSegredoTotp(DEMO_EMAIL, secret);
  await escolherOrganizacaoDemo(page);
  await page.goto("/minhas-configuracoes");
  await page.getByRole("button", { name: "Segurança", exact: true }).click();
  await expect(page.getByText("Nenhum código de reserva", { exact: true })).toBeVisible();
  for (const width of [924, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await test.info().attach(`d01-seguranca-sem-codigos-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
  await page.getByRole("button", { name: "Criar códigos de reserva", exact: true }).click();
  await page.getByLabel("Senha atual", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByLabel("Código do aplicativo", { exact: true }).fill(generateTotp(secret).code);
  const criacao = page.waitForResponse((response) => response.url().endsWith("/api/v1/auth/mfa/recovery-codes") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Criar códigos", exact: true }).click();
  expect((await criacao).status()).toBe(200);
  await expect(page.locator(".cfg-codigos li")).toHaveCount(10);
  await page.getByRole("checkbox", { name: "Guardei os códigos em um lugar seguro", exact: true }).check();
  await page.getByRole("button", { name: "Concluir", exact: true }).click();
  await expect(page.getByText("10 códigos de reserva", { exact: true })).toBeVisible();
  for (const width of [924, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await test.info().attach(`d01-seguranca-com-codigos-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
  // O pedido consumiu este TOTP; o próximo teste começa com um cadastro novo, sem depender dos 30 segundos.
  await resetDemoAuthState();
  });
});

test("tenant admin ve Checklists, Configuracoes e Notificacoes no menu, ativa contexto e nao entra no console da plataforma", async ({ page }) => {
  const navigationResponse = page.waitForResponse((response) => response.url().includes("/api/v1/navigation/menu"));
  await page.goto("/dashboard");
  await navigationResponse;

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("link", { name: "Checklists", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Configurações", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Notificações", exact: true })).toBeVisible();
  await expect(page.getByText("Console da Plataforma")).toHaveCount(0);

  await page.goto("/platform/tenants");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByText("Console da Plataforma")).toHaveCount(0);
});

test("tenant admin acessa inbox interna de notificacoes sem depender de seed", async ({ page }) => {
  await loginAndActivateContext(page);

  await page.getByRole("link", { name: "Notificações", exact: true }).click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(page.getByRole("heading", { name: "Notificações", exact: true })).toBeVisible();
  await expect(page.getByText("Avisos e eventos operacionais do seu usuário na organização.", { exact: true })).toBeVisible();
});

// J-MAPAS-10 PR-2 — reescrita para a TELA REAL. A versão anterior era da era pré-Ω1 (esperava
// "Mapa placeholder", o painel de despacho dentro do mapa e o título antigo da tela de Despachos)
// e já estava defasada ANTES do PR-1; como esta spec NÃO roda no CI, ninguém a via quebrar.
// A tela de hoje (D-DONO-0101-REDE-E-MAPA) é: palco com o mapa e caixas móveis (Recebidas, Atendimento,
// Técnicos, Veículos e Despacho), legenda-FILTRO no rodapé com o hint
// "Esc limpa a seleção…", e ZERO chip passivo no topo-esquerdo (diretiva do dono).
test("Mapa Operacional renderiza o palco, as caixas móveis e a legenda-filtro (sem chips passivos)", async ({ page }) => {
  await loginAndActivateContext(page);

  await page.goto("/operations/map");
  await expect(page).toHaveURL(/\/operations\/map$/);
  // O título da tela é acessível (o heading visual do shell vive na topbar) — existe no DOM/a11y.
  await expect(page.getByRole("heading", { name: "Mapa Operacional" })).toBeAttached();
  // Palco full-bleed: o mapa é o palco inteiro e tudo o mais flutua sobre ele.
  await expect(page.locator(".opmap-stage")).toBeVisible();
  await expect(page.locator(".opmap-stage__map")).toBeVisible();

  // Caixas móveis, com a barra que as abre e restaura.
  await expect(page.getByRole("toolbar", { name: "Caixas do mapa" })).toBeVisible();
  for (const name of ["Recebidas", "Atendimento", "Técnicos"]) {
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  }

  // Legenda-FILTRO no rodapé: 8 itens + hint verbatim. Clicar num item alterna a camada.
  await expect(page.getByText("Esc limpa a seleção · arraste uma OS até um técnico para alocar")).toBeAttached();
  const legendItem = page.getByRole("button", { name: /Disponível/ }).first();
  await expect(legendItem).toBeVisible();
  await legendItem.click();
  await expect(legendItem).toHaveAttribute("aria-pressed", "false");

  // Diretiva do dono (2026-08-06): os chips passivos do topo-esquerdo SAÍRAM.
  await expect(page.locator(".opmap-chips")).toHaveCount(0);
  await expect(page.getByText(/Atualização periódica|Fonte: /)).toHaveCount(0);

  // Estado honesto (D-007): ou há chamados reais na fila, ou o vazio.
  const received = page.getByRole("region", { name: "Recebidas", exact: true });
  await expect(received.getByRole("list", { name: "Chamados recebidos" }).or(received.getByText("Nenhum chamado", { exact: true }))).toBeVisible();
  const team = page.getByRole("region", { name: "Técnicos", exact: true });
  await expect(team.getByRole("list", { name: "Técnicos de campo" }).or(team.getByText("Nenhum técnico", { exact: false }))).toBeVisible();
});

// B-SAN3-10-E2E-CI (F3, §4.2 linha 5) — a tela virou "Despachos AO VIVO". As quatro propriedades seguem: a lista é a
// que a API devolveu, os indicadores batem com ela, "Novo despacho" aparece a quem tem a permissão e a busca filtra.
// Limite declarado: a semente não tem técnico de campo e o despacho exige um; num banco novo a lista real é vazia.
test("Despachos AO VIVO lista o que a API devolve, mostra indicadores, oferece Novo despacho e a busca filtra", async ({ page }) => {
  await loginAndActivateContext(page);

  const listResponse = page.waitForResponse(
    (response) => /\/api\/v1\/operations\/dispatches(\?|$)/.test(response.url()) && response.request().method() === "GET",
  );
  await page.goto("/operations/dispatches");
  await expect(page).toHaveURL(/\/operations\/dispatches$/);
  const response = await listResponse;
  expect(response.status()).toBe(200);
  const total = await dispatchCountOf(response);

  await expect(page.getByRole("heading", { level: 1, name: /^Despachos\s*AO VIVO$/ })).toBeVisible();
  await expect(page.getByText("Dados demonstrativos", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: /^Filtrar/ }).click();
  for (const indicator of ["Todos", "Aguardando saída", "Em trânsito", "Em atendimento", "Concluídos", "Cancelados", "Urgentes"]) {
    await expect(page.getByRole("button", { name: new RegExp(`^${indicator} · \\d+$`) })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: `Todos · ${total}`, exact: true })).toBeVisible();

  const rows = page.locator("[data-despacho]");
  await expect(rows).toHaveCount(total);
  await expect(page.getByText("Nenhum despacho encontrado", { exact: true })).toHaveCount(total === 0 ? 1 : 0);
  await expect(page.getByRole("button", { name: "Novo despacho", exact: true })).toBeVisible();

  // A busca da lista fica na barra lateral: o termo escolhido ali filtra os despachos.
  await searchInSidebar(page, "e2e-busca-sem-correspondencia");
  await page.getByRole("option", { name: "Buscar “e2e-busca-sem-correspondencia” em Despachos" }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.getByText("Nenhum despacho encontrado", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Limpar busca", exact: true }).click();
  await expect(rows).toHaveCount(total);
});

// B-SAN3-01 (P-008) — os três casos abaixo substituem o antigo "renderiza lista, criacao e detalhe com fallback
// seguro", que EXIGIA a OS inventada (`OS-000101`) e usava âncoras de telas legadas sem rota. A propriedade em
// teste é a reação da WEB à recusa do servidor; por isso as recusas são forçadas com `page.route` (o contrato do
// backend tem a própria suíte). Ator: `admin.demo@example.com`, papel `tenant_admin` (tem `work_orders:read` e
// `work_orders:create` no catálogo — CE-G2). Resíduo declarado: E2 deixa uma OS `E2E-SAN3-01 <timestamp>` no
// tenant demo (cancelar exige decisão financeira e não é o objeto do teste; `B-SAN3-10` decide a limpeza).

const WORK_ORDER_LIST_PAGE_SIZE = 20;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

test("E1 — lista honesta: o que a tela mostra é o que a API devolveu", async ({ page }) => {
  await loginAndActivateContext(page);
  await ensureWorkOrderId(page);

  // A tela faz consultas separadas para os indicadores. Compare a lista principal sem filtros.
  const listResponse = page.waitForResponse(isUnfilteredWorkOrderList);
  await page.goto("/work-orders");
  await expect(page).toHaveURL(/\/work-orders$/);
  const response = await listResponse;
  expect(response.status()).toBe(200);
  const codes = await workOrderCodesOf(response);

  await expect(page.getByRole("heading", { name: "Ordens de Serviço" })).toBeVisible();
  expect(codes.length).toBeGreaterThan(0);
  const rows = page.locator("tbody tr[data-row-key]");
  await expect(rows).toHaveCount(Math.min(codes.length, WORK_ORDER_LIST_PAGE_SIZE));
  const rendered = await rows.locator(".aparos-code").allTextContents();
  for (const code of rendered) expect(codes).toContain(code.trim());
  if (codes.length <= WORK_ORDER_LIST_PAGE_SIZE) expect(new Set(rendered.map((c) => c.trim()))).toEqual(new Set(codes));
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator('[data-state="error"]')).toHaveCount(0);

  // Busca real, na barra lateral: acha a OS pelo código e abre a janela dela; ao fechar, o resumo fica aberto na lista.
  await searchInSidebar(page, codes[0]);
  await page.getByRole("option", { name: new RegExp(`^${codes[0]}\\b`) }).first().click();
  const orderWindow = page.getByRole("dialog", { name: "Ordem de serviço" });
  await expect(orderWindow.getByText(codes[0]).first()).toBeVisible();
  await orderWindow.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(orderWindow).toHaveCount(0);
  const expandedRow = page.locator('tbody tr[data-row-key][aria-expanded="true"]');
  await expect(expandedRow).toHaveCount(1);
  await expect(expandedRow).toContainText(codes[0]);
});

test("E2 — create recusado preserva o digitado e não navega; aceito navega para a OS real", async ({ page }) => {
  await loginAndActivateContext(page);

  await page.goto("/work-orders/new");
  await expect(page.getByRole("heading", { name: /Inserir chamado/i })).toBeVisible();
  const title = `E2E-SAN3-01 ${Date.now()}`;
  const description = "Descrição digitada pelo operador durante o E2E.";
  const titleField = page.getByLabel(/^T[ií]tulo$/);
  // Pelo nome acessível, não por getByLabel: a <textarea> controlada vive DENTRO do <label> (WorkOrderForm.tsx) e o
  // React copia o valor para o texto dela, então o texto do rótulo vira "Descricao<digitado>" e o getByLabel ancorado
  // deixa de casar depois do preenchimento; o nome acessível continua "Descricao".
  const descriptionField = page.getByRole("textbox", { name: /^Descri[çc][ãa]o$/ });
  await titleField.fill(title);
  await descriptionField.fill(description);
  await fillCallRequirements(page);

  // Recusa forçada do servidor (422 destination_required): a web NÃO pode navegar nem perder o digitado.
  await page.route("**/api/v1/work-orders", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "WORK_ORDER_UNPROCESSABLE", reason: "destination_required", message: "" } }),
    });
  });
  await page.getByRole("button", { name: "Salvar OS" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/work-orders\/new$/);
  await expect(titleField).toHaveValue(title);
  await expect(descriptionField).toHaveValue(description);
  await expect(page.getByRole("button", { name: "Salvar OS" })).toBeEnabled();
  await expect(page.getByRole("alert")).not.toContainText(/destination_required|WORK_ORDER_UNPROCESSABLE|422/);
  await page.unroute("**/api/v1/work-orders");

  // Aceito de verdade: navega para a OS REAL, e o detalhe dela responde 200 (nada navegou para OS inexistente).
  const created = page.waitForResponse((response) => /\/api\/v1\/work-orders$/.test(response.url()) && response.request().method() === "POST");
  const detailLoaded = page.waitForResponse(
    (response) => new RegExp(`/api/v1/work-orders/${UUID_RE.source}$`).test(response.url()) && response.request().method() === "GET",
  );
  await page.getByRole("button", { name: "Salvar OS" }).click();
  const createResponse = await created;
  expect(createResponse.status()).toBe(201);
  const createdBody = (await createResponse.json()) as { data?: { id?: string } };
  const id = createdBody.data?.id ?? "";
  expect(id).toMatch(UUID_RE);
  await expect(page).toHaveURL(new RegExp(`/work-orders/${id}$`));
  const detailResponse = await detailLoaded;
  expect(detailResponse.url()).toMatch(new RegExp(`/work-orders/${id}$`));
  expect(detailResponse.status()).toBe(200);
  await expect(page.getByText(title)).toBeVisible();
});

test("E3 — detalhe inexistente e detalhe com erro são estados, não dados", async ({ page }) => {
  await loginAndActivateContext(page);

  // 404 REAL do backend (uuid válido que não existe): estado "não encontrada", sem cabeçalho de OS nem abas.
  await page.goto("/work-orders/00000000-0000-4000-8000-000000000000");
  await expect(page.locator('[data-state="not-found"]')).toBeVisible();
  await expect(page.getByText(/OS-\d/)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Seções da ordem de serviço" })).toHaveCount(0);

  // 500 forçado no detalhe de uma OS real: estado de erro com "Tentar novamente"; depois do retry a OS real aparece.
  const id = await ensureWorkOrderId(page);
  const detailUrl = `**/api/v1/work-orders/${id}`;
  await page.route(detailUrl, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL_ERROR", reason: "internal_error", message: "" } }) });
  });
  await page.goto(`/work-orders/${id}`);
  await expect(page.locator('[data-state="error"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
  await expect(page.getByText(/OS-\d/)).toHaveCount(0);
  await page.unroute(detailUrl);

  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(page.locator('[data-state="error"]')).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Seções da ordem de serviço" })).toBeVisible();
});

async function searchInSidebar(page: Page, term: string): Promise<void> {
  await page.getByRole("button", { name: "Buscar ou ir para…" }).click();
  await page.getByRole("combobox", { name: "Buscar destino" }).fill(term);
}

async function dispatchCountOf(response: { json(): Promise<unknown> }): Promise<number> {
  const body = (await response.json()) as unknown[] | { items?: unknown[]; data?: unknown[] | { items?: unknown[] } };
  if (Array.isArray(body)) return body.length;
  const items = Array.isArray(body.items) ? body.items : Array.isArray(body.data) ? body.data : Array.isArray(body.data?.items) ? body.data.items : [];
  return items.length;
}

function isUnfilteredWorkOrderList(response: { url(): string; request(): { method(): string } }): boolean {
  const url = new URL(response.url());
  // A lista é lida por inteiro, em páginas de 100: vale a primeira página, sem nenhum filtro.
  return response.request().method() === "GET" && url.pathname === "/api/v1/work-orders"
    && url.searchParams.toString() === "limit=100&offset=0";
}

async function workOrderCodesOf(response: { json(): Promise<unknown> }): Promise<string[]> {
  const body = (await response.json()) as { items?: Array<{ code?: unknown }>; data?: Array<{ code?: unknown }> | { items?: Array<{ code?: unknown }> } };
  const items = Array.isArray(body.items) ? body.items : Array.isArray(body.data) ? body.data : Array.isArray(body.data?.items) ? body.data.items : [];
  return items.map((item) => item.code).filter((code): code is string => typeof code === "string");
}

/** Id de uma OS real do tenant demo: a primeira da lista, ou uma criada pela própria UI (prefixo E2E-SAN3-01). */
async function ensureWorkOrderId(page: Page): Promise<string> {
  const listResponse = page.waitForResponse(isUnfilteredWorkOrderList);
  await page.goto("/work-orders");
  const body = (await (await listResponse).json()) as { items?: Array<{ id?: unknown }> };
  const first = body.items?.find((item) => typeof item.id === "string" && UUID_RE.test(item.id));
  if (first && typeof first.id === "string") return first.id;

  await page.goto("/work-orders/new");
  await page.getByLabel(/^T[ií]tulo$/).fill(`E2E-SAN3-01 ${Date.now()} (E3)`);
  await fillCallRequirements(page);
  const created = page.waitForResponse((response) => /\/api\/v1\/work-orders$/.test(response.url()) && response.request().method() === "POST");
  await page.getByRole("button", { name: "Salvar OS" }).click();
  const createdBody = (await (await created).json()) as { data?: { id?: string } };
  const id = createdBody.data?.id ?? "";
  expect(id).toMatch(UUID_RE);
  return id;
}

// O chamado só é aberto com a origem e com proprietário, placa, modelo e cor do veículo.
async function fillCallRequirements(page: Page): Promise<void> {
  await page.getByRole("radio", { name: "Sim", exact: true }).check(); // F25: a OS sem serviço cadastrado pergunta se é de veículo
  await page.getByRole("combobox", { name: "Origem do chamado", exact: true }).selectOption("presencial");
  await page.getByRole("textbox", { name: "Nome do cliente", exact: true }).fill("Cliente Sintético E2E");
  await page.getByRole("textbox", { name: /^Placa do veículo/ }).fill("ABC1D23");
  await page.getByRole("textbox", { name: "Modelo do veículo", exact: true }).fill("Modelo Sintético");
  await page.getByRole("textbox", { name: "Cor do veículo", exact: true }).fill("Prata");
}

test.describe("administrador da plataforma pela tela", () => {
  test.use({ storageState: emptyStorageState });

  // B-SAN3-10-E2E-CI (F3, §4.2 linha 9) — desde o #111 o menu do console é uma lista fixa no navegador
  // (`PlatformLayout.tsx`, `PLATFORM_NAV`); "o menu vem do servidor" saiu do teste e ficou na pendência
  // P-WEB-PLATAFORMA-MENU-FIXO. A permissão de cada rota segue no servidor: a tela Organizações só carrega com 200.
  test("administrador da plataforma entra no console, a tela Organizacoes carrega da API e ele navega ao Cloud Billing", async ({ page }) => {
  const overviewResponse = page.waitForResponse(
    (response) => /\/api\/v1\/platform\/overview(\?|$)/.test(response.url()) && response.request().method() === "GET",
  );
  const login = await entrarPelaTelaComSegundoFator(page, PLATFORM_EMAIL, PLATFORM_PASSWORD);
  expect(login.status()).toBe(200);

  await expect(page).toHaveURL(/\/platform\/tenants$/);
  const session = await page.evaluate(() => window.localStorage.getItem("erp-techsolutions.auth-session"));
  expect(session).toContain(PLATFORM_EMAIL);
  expect(session).toContain("accessToken");
  expect(session).toContain("refreshToken");

  expect((await overviewResponse).status()).toBe(200);
  await expect(page.getByText("Cadastros e situação das organizações clientes, filiais de cada grupo", { exact: true })).toBeVisible();
  await expect(page.getByRole("row", { expanded: false }).filter({ hasText: DEMO_ORGANIZATION })).toBeVisible();

  const menu = page.getByRole("navigation");
  for (const item of ["Visão Geral", "Organizações", "Custo da nuvem", "Saúde do Sistema"]) {
    await expect(menu.getByRole("link", { name: item, exact: true })).toBeVisible();
  }

  await menu.getByRole("link", { name: "Custo da nuvem", exact: true }).click();
  await expect(page).toHaveURL(/\/platform\/cloud-billing$/);
  await expect(page.getByRole("combobox", { name: "Mês de referência" })).toBeVisible();
  await expect(page.getByText("Acesso não permitido", { exact: true })).toHaveCount(0);
  // Emenda 2.3: o estado que a tela mostra no e2e presente, e os 2 erros de carga da tela nova (#567) ausentes. Num banco
  // novo é o vazio do mês, medido no e2e local; o nome do mês muda com a data, por isso a regex. A positiva vem antes:
  // uma ausência se satisfaz durante o esqueleto de carregamento (medido), e só depois dela as ausências provam algo.
  await expect(page.getByRole("status").filter({ hasText: /^Nenhum custo nem assinatura em \S/ })).toBeVisible();
  await expect(page.getByText("Não foi possível carregar o custo e a margem", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/^Não foi possível montar a visão de /)).toHaveCount(0);
  });
});

// CHECKLIST P1 PR-02a — a tela virou "Modelos de Checklist" no desenho do protótipo do dono
// (as âncoras antigas "Checklists do tenant"/"Preview de schema" já estavam defasadas da tela).
test("PR-02a Checklists abre a aba Montagem com a lista e o novo checklist sem quebrar", async ({ page }) => {
  await loginAndActivateContext(page);

  // D-DONO-2912-CHECKLISTS-UMA-TELA — uma entrada no menu; a montagem é a segunda aba da mesma tela.
  await page.getByRole("link", { name: "Checklists", exact: true }).click();
  await page.getByRole("navigation", { name: "Checklists", exact: true }).getByRole("link", { name: "Montagem", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/checklists\?aba=montagem$/);
  await expect(page.getByRole("heading", { level: 1, name: "Checklists", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Novo", exact: true })).toBeVisible();
});

// B-SAN3-10-E2E-CI (F3, §4.2 linha 11) — o link do menu chama-se "Checklists". As três propriedades seguem: a lista dos
// publicados abre, uma execução começa e concluir com obrigatório em branco é recusado.
test("Checklists lista os publicados, inicia uma execucao e recusa concluir com obrigatorio em branco", async ({ page }) => {
  await loginAndActivateContext(page);

  await page.getByRole("link", { name: "Checklists", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/checklists$/);
  await expect(page.getByRole("heading", { level: 1, name: "Checklists", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Checklists", exact: true }).getByRole("link", { name: "Vistorias", exact: true })).toHaveAttribute("aria-current", "page");

  // A janela "Iniciar vistoria" lista só os publicados; escolher um deles começa a execução.
  await page.getByRole("button", { name: "Iniciar", exact: true }).click();
  const publicados = page.getByRole("dialog", { name: "Iniciar vistoria" }).getByRole("list", { name: "Checklists publicados" });
  await publicados.getByRole("button", { name: /^E2E Coleta obrigatoria/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/operations/checklists/${e2eChecklistId}/run$`));
  await expect(page.getByRole("heading", { level: 1, name: "E2E Coleta obrigatoria", exact: true })).toBeVisible();

  // Coleta pela web é exceção: nada se cria nem se preenche antes da justificativa.
  const justificativa = page.getByRole("dialog", { name: "Vistoria pela web: por que não foi feita no local?" });
  await expect(justificativa).toBeVisible();
  await expect(page.getByRole("button", { name: "Concluir checklist", exact: true })).toHaveCount(0);
  await justificativa.getByRole("textbox", { name: /Justificativa/ }).fill("Aparelho sem bateria no local da coleta.");
  await justificativa.getByRole("button", { name: "Registrar e preencher", exact: true }).click();
  await expect(page).toHaveURL(/\/operations\/checklists\/vistoria\/[^/]+$/);
  await expect(page.getByText("Feita pela web", { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("Progresso de preenchimento")).toBeVisible();

  await page.getByRole("button", { name: "Concluir checklist", exact: true }).click();
  await expect(page.getByText("Preencha o campo obrigatório Tipo de veiculo.", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Checklist concluído com sucesso.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Concluir checklist", exact: true })).toBeEnabled();
});

// B-SAN3-10-E2E-CI (F3, Emenda 2.2, nova linha 12 do §4.2) — desde o #169 a página mostra os parâmetros que o servidor
// manda, agrupados por categoria. Localiza só por papel e texto visível. Não afirma a ausência de outras categorias.
test("Configuracoes mostra os grupos que o servidor manda e oferece os 3 temas pelos rotulos", async ({ page }) => {
  await loginAndActivateContext(page);

  const settingsResponse = page.waitForResponse(
    (response) => /\/api\/v1\/tenant-settings(\?|$)/.test(response.url()) && response.request().method() === "GET",
  );
  await page.getByRole("link", { name: "Configurações", exact: true }).click();
  await expect(page).toHaveURL(/\/administrator\/settings$/);
  expect((await settingsResponse).status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Configurações", exact: true })).toBeVisible();

  const groups: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["Geral", ["Fuso horário", "Moeda", "Razão social"]],
    ["Aparência", ["Tema visual"]],
  ];
  for (const [group, labels] of groups) {
    await expect(page.getByRole("heading", { level: 2, name: group, exact: true })).toBeVisible();
    for (const label of labels) {
      const field = page.getByLabel(label);
      await expect(field).toBeVisible();
      expect(await groupOfField(page, field), `${label} fica no grupo ${group}`).toBe(group);
    }
  }

  const theme = page.getByRole("combobox", { name: /Tema visual/ });
  for (const label of [
    "Enterprise Blue — corporativo e limpo",
    "Tech Dark — técnico e de alto contraste",
    "Green Operations — operacional e prático",
  ]) {
    await expect(theme.getByRole("option", { name: label, exact: true })).toHaveCount(1);
  }
  for (const technicalValue of ["enterprise_blue", "tech_dark", "green_operations"]) {
    await expect(theme.getByRole("option", { name: technicalValue, exact: true })).toHaveCount(0);
  }
});

/** O título de nível 2 que vem logo antes do campo, na ordem do documento: é o grupo em que a tela o mostra. */
async function groupOfField(page: Page, field: Locator): Promise<string> {
  const headings = await page.getByRole("heading", { level: 2 }).elementHandles();
  return field.evaluate((target, candidates) => {
    let group = "";
    for (const heading of candidates) {
      if (heading.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING) group = heading.textContent?.trim() ?? "";
    }
    return group;
  }, headings);
}

test.describe("logout com sessão própria", () => {
  test.use({ storageState: emptyStorageState });

  test("logout real revoga sessao local e volta ao login", async ({ page }) => {
  const login = await entrarPelaTelaComSegundoFator(page, DEMO_EMAIL, DEMO_PASSWORD);
  expect(login.status()).toBe(200);
  await escolherOrganizacaoDemo(page);
  const refreshToken = await page.evaluate(() => {
    const raw = window.localStorage.getItem("erp-techsolutions.auth-session");
    return raw ? (JSON.parse(raw) as { refreshToken?: string }).refreshToken ?? "" : "";
  });
  expect(refreshToken).not.toBe("");

  const logoutResponse = page.waitForResponse(
    (response) => response.url().endsWith("/api/v1/auth/logout") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Sair" }).click();
  expect((await logoutResponse).status()).toBe(200);

  await expect(page).toHaveURL(/\/login$/);
  const session = await page.evaluate(() => window.localStorage.getItem("erp-techsolutions.auth-session"));
  expect(session).toBeNull();
  const refresh = await page.request.post(`${apiBaseUrl}/auth/refresh`, { data: { refreshToken } });
  expect(refresh.status()).toBe(401);
  });
});

async function loginAndActivateContext(page: Page): Promise<void> {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function resetDemoAuthState(): Promise<void> {
  const prisma = createE2ePrisma();

  try {
    await prisma.localAuthCredential.updateMany({
      where: {
        tenant_id: demoTenantId,
        email: DEMO_EMAIL,
      },
      data: {
        failed_attempts: 0,
        locked_until: null,
      },
    });
    // B-LEG-M11-05F (E3-2b): o cadastro de 2º fator do usuário demo também volta ao estado inicial.
    await resetSecondFactorEnrollment(demoTenantId, DEMO_EMAIL);
    esquecerSegredoTotp(DEMO_EMAIL);
  } finally {
    await prisma.$disconnect();
  }
}

async function upsertChecklistComponent(
  prisma: PrismaClient,
  tenantId: string,
  input: {
    id: string;
    component_key: string;
    type: string;
    label: string;
    required: boolean;
    order_index: number;
    config: Prisma.InputJsonValue;
  },
): Promise<void> {
  await prisma.checklistTemplateComponent.upsert({
    where: {
      tenant_id_id: {
        tenant_id: tenantId,
        id: input.id,
      },
    },
    create: {
      ...input,
      tenant_id: tenantId,
      template_id: e2eChecklistId,
      validation_rules: {},
      visibility_rules: {},
    },
    update: {
      component_key: input.component_key,
      type: input.type,
      label: input.label,
      required: input.required,
      order_index: input.order_index,
      config: input.config,
      validation_rules: {},
      visibility_rules: {},
    },
  });
}
