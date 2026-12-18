// B-LEG-M06-01 (01c) — capturas da tela de Leilões (/patios/leiloes) no Edge headless (Playwright, canal msedge) contra um
// Vite PRÓPRIO em porta alta, em modo REAL (VITE_USE_MOCKS ausente = false), com TODA chamada /api/v1/** interceptada e
// respondida pelas fixtures do teste vivo (`tests/helpers/leiloes-aparencias.fixture.ts`). Rota sem fixture responde 599
// (falha fechada). Captura as 3 aparências aprovadas (A/B/C) a 1440x900.
//
// Uso (a partir de `frontend/`, para o tsx resolver as fixtures TS):
//   node --import tsx ../docs/revisoes/TELAS/B-APAR-capturas/capture-leiloes.mjs <base> <saída>
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(resolve(process.cwd(), "../package.json"));
const { chromium } = require("playwright");

const BASE = process.argv[2] ?? "http://127.0.0.1:5191";
const OUT = process.argv[3];
if (!OUT) throw new Error("informe a pasta de saída");
mkdirSync(OUT, { recursive: true });

const fx = await import(pathToFileURL(resolve(process.cwd(), "tests/helpers/leiloes-aparencias.fixture.ts")).href);
const { AUCTION_EVENTS, AUCTION_SUMMARY, AUCTION_FUNNEL, AUCTION_FUNNEL_PROCESSES, eventDetail, eventLots } = fx;

const TENANT = "org-leiloes-exemplo";
const PERMS = ["dashboard:read", "impound:read", "auction:manage"];

const log = [];
const note = (line) => {
  log.push(line);
  console.log(line);
};

const json = (status, body) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

function apiHandler(unknown) {
  return async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api\/v1/, "") + url.search;
    const method = route.request().method();
    const id = /^\/auction-events\/([^/?]+)/.exec(path)?.[1];
    if (/^\/auction-events\/summary$/.test(path)) return route.fulfill(json(200, AUCTION_SUMMARY));
    if (id && /\/lots(\?|$)/.test(path)) return route.fulfill(json(200, eventLots(id)));
    if (id && /^\/auction-events\/[^/?]+(\?|$)/.test(path)) return route.fulfill(json(200, eventDetail(id)));
    if (/^\/auction-events(\?|$)/.test(path)) return route.fulfill(json(200, { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length }));
    if (/^\/impound-processes\/auction-funnel(\?|$)/.test(path)) return route.fulfill(json(200, AUCTION_FUNNEL));
    if (/^\/impound-processes(\?|$)/.test(path)) return route.fulfill(json(200, AUCTION_FUNNEL_PROCESSES));
    unknown.add(`${method} ${path}`);
    return route.fulfill({ status: 599, contentType: "application/json", body: JSON.stringify({ error: { code: "FIXTURE_MISSING", message: "rota sem fixture" } }) });
  };
}

const browser = await chromium.launch({ channel: "msedge", headless: true });

async function open({ appearance, width, height, entry = "/patios/leiloes" }) {
  const unknown = new Set();
  const context = await browser.newContext({ viewport: { width, height }, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
  const page = await context.newPage();
  page.on("pageerror", (error) => note(`  [erro na página] ${error.message}`));
  await page.route(/\/api\/v1\//, apiHandler(unknown));
  await page.route(/:(3000|5173)\//, (route) => route.fulfill({ status: 599, body: "porta da demo bloqueada" }));
  await page.goto(`${BASE}/login`);
  await page.evaluate(
    async ({ appearance, TENANT, PERMS }) => {
      const auth = await import("/src/mocks/auth/context.ts");
      const session = { ...auth.mockSession, user: { ...auth.mockSession.user, name: "Mariana Costa", roles: ["Gestor Operacional"], permissions: PERMS } };
      localStorage.clear();
      localStorage.setItem("erp-techsolutions.auth-session", JSON.stringify(session));
      localStorage.setItem(
        "erp-techsolutions.active-context",
        JSON.stringify({ tenantId: TENANT, tenantName: "Pátio Exemplo Ltda", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions: PERMS, enabledModules: ["dashboard", "patios", "work-orders", "field_operations"], scope: "tenant" }),
      );
      localStorage.setItem(`techsol.aparencia.${TENANT}.${session.user.id}`, JSON.stringify({ leiloes: appearance }));
    },
    { appearance, TENANT, PERMS },
  );
  await page.goto(`${BASE}${entry}`);
  await page.waitForTimeout(1500);
  return { context, page, unknown };
}

async function shot(page, name, width, height, full = false) {
  const file = `${OUT}/app-leiloes-${name}-${width}x${height}.png`;
  await page.screenshot({ path: file, fullPage: full });
  note(`  captura ${file.split("/").pop()}`);
}

async function measure(page) {
  return page.evaluate(() => ({
    aparencia: document.querySelector("[data-aparencia]")?.getAttribute("data-aparencia") ?? null,
    indicadores: document.querySelectorAll("button.pat-kpi--clickable").length,
    linhas: document.querySelectorAll("tr.pat-ab-row[data-row-key]").length,
    semRolagemLateral: (document.scrollingElement ?? document.documentElement).scrollWidth <= (document.scrollingElement ?? document.documentElement).clientWidth,
  }));
}

for (const appearance of ["A", "B", "C"]) {
  const { context, page, unknown } = await open({ appearance, width: 1440, height: 900 });
  note(`${appearance} 1440x900 ${JSON.stringify(await measure(page))}`);
  await shot(page, appearance.toLowerCase(), 1440, 900, true);
  if (unknown.size) note(`  rotas sem fixture: ${[...unknown].join(", ")}`);
  await context.close();
}

// A: uma linha aberta (o detalhe embaixo) + a aba do funil
{
  const { context, page } = await open({ appearance: "A", width: 1440, height: 900 });
  await page.locator('tr.pat-ab-row[data-row-key="evt-draft"]').click();
  await page.waitForTimeout(500);
  await shot(page, "a-detalhe", 1440, 900, true);
  await context.close();
}
{
  const { context, page } = await open({ appearance: "A", width: 1440, height: 900, entry: "/patios/leiloes?aba=veiculos" });
  await shot(page, "a-funil", 1440, 900, true);
  await context.close();
}

await browser.close();
writeFileSync(`${OUT}/capturas-leiloes.log`, `${log.join("\n")}\n`);
