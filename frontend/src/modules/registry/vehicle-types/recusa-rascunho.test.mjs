import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { collapseMobileSidebar, financeFixture, financePath, financePermissions, verifyFinance } from "../../finance/pages/views/financeiro-compacto.browser.mjs";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const vite = await createServer({
  root,
  envFile: false,
  cacheDir: process.env.ERP_BROWSER_CACHE,
  server: { host: "127.0.0.1", port: 0 },
});
let browser;
const example = "Rascunho digitado durante a edição";
const cases = [
  {
    path: "/cadastros/tipos-veiculo",
    endpoint: "/vehicle-types",
    item: { id: "tipo-1", name: "Automóvel urbano", description: "Descrição cadastrada", category: "CAR", isActive: true, createdAt: "2026-12-01T12:00:00Z" },
    permissions: ["vehicle_types:read", "vehicle_types:manage"],
    edit: /Editar/,
    input: "#vehicle-type-field-name",
    oldValue: "Descrição cadastrada",
    save: "Salvar alterações",
  },
  {
    path: "/cadastros/financeiras",
    endpoint: "/financial-institutions",
    item: { id: "financeira-1", name: "Banco Exemplo", aliases: ["Nome cadastrado"], isActive: true, isGlobal: false, processCount: 2, createdAt: "2026-12-03T12:00:00Z", createdByName: "Pessoa Exemplo" },
    permissions: ["financial_institutions:read", "financial_institutions:manage", "screen:registry.financialInstitutions"],
    edit: /Editar/,
    input: "#financial-institution-name",
    oldValue: "Nome cadastrado",
    save: "Salvar",
  },
  {
    path: "/cadastros/equipes",
    endpoint: "/teams",
    item: { id: "equipe-1", name: "Equipe de atendimento", notes: "Observações cadastradas", type: "operational", isActive: true, branchId: "filial-central", leaderUserId: "pessoa-equipe", members: [], createdAt: "2026-12-07T12:00:00Z" },
    permissions: ["teams:read", "teams:update"],
    edit: /Editar/,
    input: "#team-field-name",
    oldValue: "Observações cadastradas",
    save: "Salvar alterações",
  },
  {
    path: "/cadastros/filiais",
    endpoint: "/branches",
    item: { id: "filial-1", name: "Filial de atendimento", code: "FIL-01", kind: "FILIAL", status: "active", trade_name: "Nome cadastrado", tradeName: "Nome cadastrado", createdAt: "2026-12-05T12:00:00Z" },
    permissions: ["branches:read", "branches:update"],
    edit: /Editar/,
    input: "#branch-field-name",
    oldValue: "Nome cadastrado",
    save: "Salvar alterações",
  },
];

try {
  await vite.listen();
  browser = await chromium.launch();
  const origin = vite.resolvedUrls.local[0];
  const outcomes = [];
  for (const scenario of cases) {
    try {
      const page = await browser.newPage();
      try {
        await exercise(page, origin, scenario);
        outcomes.push({ endpoint: scenario.endpoint, pass: true });
      } finally {
        await page.close();
      }
    } catch (error) {
      outcomes.push({ endpoint: scenario.endpoint, pass: false, reason: error.message });
    }
  }
  const finance = await browser.newPage();
  try {
    await seed(finance, financePermissions, origin);
    await finance.route("**/api/v1/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.split("/api/v1")[1];
      await route.fulfill({ json: path === "/navigation/menu" ? navigation(financePermissions) : { data: financeFixture(path, url) } });
    });
    await verifyFinance(finance, origin);
    outcomes.push({ endpoint: financePath, pass: true });
  } catch (error) {
    outcomes.push({ endpoint: financePath, pass: false, reason: error.message });
  } finally {
    await finance.close();
  }
  try {
    const { ReleaseChecksCard } = await vite.ssrLoadModule("/src/modules/patios/processes/components/aparencias/processoDossie.shared.tsx");
    const card = renderToStaticMarkup(createElement(ReleaseChecksCard, { release: { checks: [] }, failed: false, status: "RELEASE_IN_PROGRESS" }));
    assert.match(card, /A liberação está aberta e o sistema ainda não apresentou as conferências\./);
    outcomes.push({ endpoint: "Liberação", pass: true });
  } catch (error) {
    outcomes.push({ endpoint: "Liberação", pass: false, reason: error.message });
  }
  for (const outcome of outcomes) console.log(JSON.stringify(outcome));
  if (process.env.ERP_CAPTURE_DIR) await captureScreens(browser, origin, process.env.ERP_CAPTURE_DIR);
  assert.equal(outcomes.filter((outcome) => !outcome.pass).length, 0);
} finally {
  await browser?.close();
  await vite.close();
}

async function exercise(page, origin, scenario) {
  let refused = false;
  const writes = [];
  await seed(page, scenario.permissions, origin);
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.split("/api/v1")[1];
    if (path === "/navigation/menu") return route.fulfill({ json: navigation(scenario.permissions) });
    if (path === scenario.endpoint && refused && request.method() === "GET") {
      return route.fulfill({ status: 403, json: { error: { code: "FORBIDDEN" } } });
    }
    if (path.startsWith(scenario.endpoint) && request.method() !== "GET") {
      writes.push({ method: request.method(), payload: request.postDataJSON() });
    }
    const data = path === scenario.endpoint
      ? { items: [scenario.item], pagination: { limit: 100, offset: 0, total: 1 } }
      : path.startsWith(`${scenario.endpoint}/`) ? scenario.item : [];
    await route.fulfill({ json: { data } });
  });

  await page.clock.install();
  await page.goto(new URL(scenario.path, origin).href);
  await page.getByRole("row", { name: new RegExp(scenario.item.name) }).click({ timeout: 10000 });
  await page.getByRole("button", { name: scenario.edit }).click({ timeout: 5000 });
  const dialog = page.getByRole("dialog");
  const name = dialog.locator(scenario.input);
  await name.fill(example, { timeout: 5000 });
  refused = true;
  await page.clock.fastForward(31000);
  await page.locator('[data-state="forbidden"]').waitFor({ state: "attached", timeout: 5000 });
  assert.equal(await dialog.count(), 1, "a atualização removeu a janela com o rascunho");
  assert.equal(await name.inputValue(), example);
  assert.equal(await dialog.getByRole("alert").count(), 1);
  assert.equal(await dialog.getByRole("button", { name: scenario.save, exact: true }).count(), 0, "Salvar apareceu depois da recusa");
  assert.equal(await name.evaluate((field) => field.readOnly), true, "O rascunho ficou editável depois da recusa");
  assert.equal(await dialog.locator("input, textarea").evaluateAll((fields, old) => fields.some((field) => field.value === old), scenario.oldValue), false);
  assert.equal(writes.length, 0);
  if (["/teams", "/branches"].includes(scenario.endpoint)) return;

  // A leitura volta com o mesmo usuário e o mesmo contexto. Só a digitação deve seguir no PATCH.
  refused = false;
  await page.clock.fastForward(31000);
  const save = dialog.getByRole("button", { name: scenario.save, exact: true });
  await save.waitFor({ timeout: 5000 });
  assert.equal(await name.inputValue(), example);
  await save.click();
  await dialog.waitFor({ state: "detached", timeout: 5000 });
  assert.deepEqual(writes, [{ method: "PATCH", payload: { name: example } }]);
}


async function seed(page, permissions, origin) {
  await page.route("**/*", (route) => new URL(route.request().url()).origin === new URL(origin).origin ? route.continue() : route.abort());
  const user = { id: "operador", name: "Pessoa Exemplo", roles: ["Administrador"], backendRoles: ["tenant_admin"], permissions: permissions };
  await page.addInitScript(({ user }) => {
    const expiration = new Date(Date.now() + 3600000).toISOString();
    localStorage.setItem("erp-techsolutions.auth-session", JSON.stringify({
      provider: "local", accessToken: "sessao-de-teste", refreshToken: "renovacao-de-teste", tokenType: "Bearer",
      expiresAt: expiration, refreshExpiresAt: expiration, sessionId: "sessao", tenant: { id: "org", name: "Organização Exemplo" }, user,
    }));
    localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
      tenantId: "org", tenantName: "Organização Exemplo", tenantStatus: "active", role: user.roles[0],
      permissions: user.permissions, enabledModules: ["cadastros", "patios", "finance"], scope: "tenant",
    }));
  }, { user });
}

function navigation(permissions) {
  return {
    data: [
      ["/cadastros/equipes", "Equipes"], ["/cadastros/filiais", "Filiais"], ["/cadastros/tipos-veiculo", "Tipos de Veículo"], ["/cadastros/financeiras", "Financeiras"],
      ["/finance", "Financeiro"], ["/patios/processos", "Processos"],
    ].map(([path, label], order) => ({ path, label, id: `opcao-${order}`, order, icon: "list", group: "tenant", status: "active", requiredPermissions: [] })),
    metadata: {
      allowedScreenPermissions: permissions.filter((permission) => permission.startsWith("screen:")),
      enabledModules: ["cadastros", "patios", "finance"],
    },
  };
}

async function captureScreens(browser, origin, output) {
  const { join } = await import("node:path");
  for (const scenario of cases) {
    const slug = scenario.path.split("/").at(-1);
    const extras = exampleRecords(scenario);
    for (const width of [1440, 924]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await seed(page, scenario.permissions, origin);
        await page.route("**/api/v1/**", async (route) => {
          const path = new URL(route.request().url()).pathname.split("/api/v1")[1];
          const data = path === scenario.endpoint
            ? { items: [scenario.item, ...extras], pagination: { total: 1 + extras.length, limit: 100, offset: 0 } }
            : path.startsWith(scenario.endpoint + "/") ? scenario.item : [];
          return route.fulfill({ json: path === "/navigation/menu" ? navigation(scenario.permissions) : { data } });
        });
        await page.goto(new URL(scenario.path, origin).href);
        const row = page.getByRole("row", { name: new RegExp(scenario.item.name) });
        await row.click({ timeout: 10000 });
        await page.getByRole("button", { name: scenario.edit }).waitFor({ timeout: 3000 });
        await evidence(page, slug, width, output);
        await page.getByRole("button", { name: scenario.edit }).click();
        await page.getByRole("dialog").locator(scenario.input).waitFor({ timeout: 4000 });
        await page.screenshot({ path: join(output, "ftelas-2812-" + slug + "-edicao-" + width + ".png") });
      } catch (error) {
        console.error(JSON.stringify({ capture: slug, width, error: error.message }));
      } finally {
        await page.close();
      }
    }
  }
  for (const width of [1440, 924, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 812 : 900 } });
    try {
      await seed(page, financePermissions, origin);
      await page.route("**/api/v1/**", async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname.split("/api/v1")[1];
        return route.fulfill({ json: path === "/navigation/menu" ? navigation(financePermissions) : { data: financeFixture(path, url) } });
      });
      await page.goto(new URL(financePath + "?aba=rec", origin).href);
      if (width === 390) await collapseMobileSidebar(page);
      await page.getByRole("row", { name: /FAT-110|Oficina Horizonte/ }).click({ timeout: 12000 });
      await evidence(page, "financeiro", width, output);
    } catch (error) {
      console.error(JSON.stringify({ capture: "financeiro", width, error: error.message }));
    } finally {
      await page.close();
    }
  }
  await captureReference(browser).catch((error) => console.error(JSON.stringify({ capture: "referencia-financeiro", error: error.message })));
  await captureRelease(browser, origin, output);
}

function exampleRecords({ endpoint, item }) {
  const names = endpoint === "/vehicle-types"
    ? ["Utilitário de carga", "Moto de serviço", "Caminhão leve", "Veículo de apoio"]
    : endpoint === "/financial-institutions"
      ? ["Crédito Horizonte", "Cooperativa Serra", "Banco Central de Exemplo", "União Financeira"]
      : endpoint === "/branches"
        ? ["Filial Norte", "Filial Sul", "Filial Leste", "Filial Oeste"]
        : ["Equipe volante", "Plantão da manhã", "Recepção", "Conferência de documentos"];
  return names.map((name, index) => ({
    ...item, id: item.id + "-" + index, name, isActive: index !== 2,
    ...(endpoint === "/vehicle-types" ? { category: ["TRUCK", "MOTORCYCLE", "TRUCK", "CAR"][index] } : {}),
    ...(endpoint === "/financial-institutions" ? { processCount: [4, 7, 0, 3][index], aliases: index === 1 ? ["Cooperativa Regional"] : [] } : {}),
    ...(endpoint === "/teams" ? { memberCount: [4, 2, 7, 3][index], type: index > 1 ? "administrative" : "operational" } : {}),
  }));
}

async function evidence(page, slug, width, output) {
  const { join } = await import("node:path");
  console.log(JSON.stringify({
    screen: slug, width,
    ...await page.evaluate(() => {
      const content = document.querySelector(".ps-conteudo__rolagem");
      const viewport = content?.getBoundingClientRect();
      const table = document.querySelector(".ps-conteudo .pat-ab-table")?.getBoundingClientRect();
      const heights = [...document.querySelectorAll(".pat-ab-row")].map((row) => row.getBoundingClientRect().height);
      return {
        active: [...document.querySelectorAll(".ps-sb [aria-current=page]")].map((item) => item.textContent?.trim()),
        horizontalOverflow: content ? content.scrollWidth - content.clientWidth : null,
        tableInside: table && viewport ? table.left >= viewport.left && table.right <= viewport.right : null,
        tableTop: table?.top,
        rowHeights: [...new Set(heights)],
        errors: document.querySelectorAll("[data-state=error]").length,
      };
    }),
  }));
  await page.screenshot({ path: join(output, "ftelas-2812-" + slug + "-" + width + ".png") });
}

async function captureRelease(browser, origin, output) {
  const id = "550e8400-e29b-41d4-a716-446655440000";
  const permissions = ["impound:read", "yard:read", "charging:read", "screen:patios.processes", "screen:patios.processDetail", "screen:impound_charges"];
  const processRecord = {
    id, vehiclePlate: "EXM2B01", vehicleBrand: "Marca Exemplo", vehicleModel: "Modelo Urbano",
    vehicleColor: "Prata", vehicleYear: 2021, status: "RELEASE_IN_PROGRESS",
    statusLabel: "Liberação em andamento", yardId: "patio-central", branchId: "filial-central",
    profileId: "perfil-exemplo", branchName: "Central", originAuthority: "Autoridade de Exemplo",
    incidentReportNumber: "BO-2026-0018", enteredAt: "2026-12-25T16:00:00Z",
    createdAt: "2026-12-25T16:00:00Z", updatedAt: "2026-12-30T09:45:00Z", legalRestrictions: [],
  };
  for (const width of [1440, 924]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await seed(page, permissions, origin);
      await page.route("**/api/v1/**", async (route) => {
        const path = new URL(route.request().url()).pathname.split("/api/v1")[1];
        const json = (data) => route.fulfill({ json: data });
        if (path === "/navigation/menu") return json(navigation(permissions));
        if (path === "/impound-processes/" + id) return json({ data: processRecord });
        if (path.endsWith("/release")) return json({ data: { id: "release-1", status: "IN_PROGRESS", kind: "STANDARD", processId: id }, checks: [] });
        if (path.endsWith("/statement")) return json({ data: { processId: id, currency: "BRL", lines: [], total: "180.00", paidTotal: "180.00", balance: "0.00" } });
        return json({ data: [], items: [], pagination: { total: 0, limit: 100, offset: 0 } });
      });
      await page.goto(new URL("/patios/processos/" + id, origin).href);
      await page.getByText("A liberação está aberta e o sistema ainda não apresentou as conferências.", { exact: true }).scrollIntoViewIfNeeded({ timeout: 12000 });
      await evidence(page, "liberacao", width, output);
    } catch (error) {
      console.error(JSON.stringify({ capture: "liberacao", width, error: error.message }));
    } finally {
      await page.close();
    }
  }
}

async function captureReference(browser) {
  if (!process.env.ERP_BROWSER_CACHE) return;
  const { dirname, join } = await import("node:path");
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route("http*/**", (route) => route.abort());
    const file = new URL("../../../../../docs/claude-code-handoff/screen-refs/financeiro-ab.reference.html", import.meta.url);
    await page.goto(file.href);
    const content = await page.locator(".app-content").boundingBox();
    if (!content) throw new Error("Área de referência do Financeiro indisponível.");
    const x = Math.ceil(content.x);
    const y = Math.max(0, Math.ceil(content.y));
    await page.screenshot({
      path: join(dirname(process.env.ERP_BROWSER_CACHE), "referencia-financeiro.png"),
      clip: { x, y, width: Math.min(Math.floor(content.width), 1440 - x), height: 900 - y },
    });
  } finally {
    await page.close();
  }
}
