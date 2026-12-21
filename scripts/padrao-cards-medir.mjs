import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

import { TABELA, TETO_PX, EXCECOES_CSS, censoLinhas } from "./padrao-cards-census.mjs";
import { listarFontes } from "./padrao-telas-census.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");

const ROOT = path.resolve(import.meta.dirname, "..");
const BASE = process.argv[2]?.replace(/\/$/, "");
const OUT = process.argv[3] ? path.resolve(process.argv[3]) : null;
const JANELAS = [
  [1440, 900],
  [1280, 800],
  [924, 540],
  [760, 900],
  [390, 844],
  [360, 800],
];
const FIXTURE = path.join(ROOT, "tests/fixtures/padrao-cards-alvos.json");

if (!BASE || !OUT) {
  console.error("uso: node scripts/padrao-cards-medir.mjs <URL do vite> <pasta de saída>");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });

const manifestoCompleto = JSON.parse(readFileSync(FIXTURE, "utf8"));
const { rotas_retiradas: _rotasRetiradas, ...manifesto } = manifestoCompleto;
const fontes = listarFontes(ROOT)
  .filter((arquivo) => /\.tsx?$/.test(arquivo))
  .map((arquivo) => ({ arquivo: arquivo.replace(/\\/g, "/"), texto: readFileSync(path.join(ROOT, arquivo), "utf8") }));
const censo = censoLinhas(fontes);
const porArquivo = new Map();
for (const linha of censo.linhas) {
  if (!porArquivo.has(linha.arquivo)) porArquivo.set(linha.arquivo, []);
  porArquivo.get(linha.arquivo).push(linha);
}

const alvos = [];
let excluidas = 0;
for (const [arquivo, entrada] of Object.entries(manifesto)) {
  if (entrada.exclusao) {
    excluidas += porArquivo.get(arquivo)?.length ?? 0;
    continue;
  }
  for (const linha of entrada.linhas ?? []) {
    alvos.push({ arquivo, aparencia: entrada.aparencia, ...linha });
  }
}

const chavesDeGrupo = new Map();
for (const alvo of alvos) {
  const chave = JSON.stringify({ alvo: alvo.alvo, aparencia: alvo.aparencia ?? null });
  if (!chavesDeGrupo.has(chave)) chavesDeGrupo.set(chave, []);
  chavesDeGrupo.get(chave).push(alvo);
}

function permissoesDoFrontend() {
  const permissoes = new Set();
  const visitar = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const alvo = path.join(dir, item.name);
      if (item.isDirectory()) visitar(alvo);
      else if (/\.[jt]sx?$/.test(item.name)) {
        const texto = readFileSync(alvo, "utf8");
        for (const match of texto.matchAll(/["'`]([a-z][a-z0-9_.-]*:[a-z0-9_:.-]+)["'`]/gi)) permissoes.add(match[1]);
      }
    }
  };
  visitar(path.join(ROOT, "frontend/src"));
  return [...permissoes];
}

const permissions = permissoesDoFrontend();
const session = {
  provider: "mock",
  accessToken: "medicao-local",
  refreshToken: "medicao-local",
  tokenType: "Bearer",
  expiresAt: "2099-01-01T00:00:00.000Z",
  refreshExpiresAt: "2099-01-02T00:00:00.000Z",
  sessionId: "medicao-local",
  tenant: { id: "tenant-medicao", name: "Organização de medição" },
  user: {
    id: "usuario-medicao",
    name: "Usuário de medição",
    email: "medicao@example.invalid",
    cognitoSubject: "local|medicao",
    roles: ["Super Admin", "Administrador", "Gestor Operacional", "Operador Logistico", "Auditor"],
    backendRoles: ["SUPER_ADMIN", "ADMIN", "GESTOR", "OPERADOR", "AUDITOR"],
    permissions,
    status: "active",
  },
};
const activeContext = {
  tenantId: "tenant-medicao",
  tenantName: "Organização de medição",
  tenantStatus: "active",
  branchId: "patio-medicao",
  branchName: "Pátio de medição",
  role: "Administrador",
  permissions,
  enabledModules: [
    "dashboard", "registry", "finance", "master_data", "patios", "fleet", "work_orders", "audit", "dispatch",
    "legacy_archive", "users", "notifications", "auctions", "checklists", "operations",
  ],
  scope: "tenant",
};

const item = {
  id: "medicao-1",
  name: "Item de medição",
  title: "Item de medição",
  status: "active",
  active: true,
  total: 1,
  count: 1,
  value: 1,
  amount: 1,
  createdAt: "2026-12-20T12:00:00.000Z",
  updatedAt: "2026-12-20T12:00:00.000Z",
};
const respostaGenerica = {
  ...item,
  data: [item],
  items: [item],
  results: [item],
  rows: [item],
  records: [item],
  indicators: [item, { ...item, id: "medicao-2" }],
  statistics: { ...item, indicators: [item, { ...item, id: "medicao-2" }] },
  pagination: { limit: 50, offset: 0, page: 1, pageSize: 50, total: 1, totalPages: 1 },
};
const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

function faixa(largura) {
  if (largura <= 560) return 3;
  if (largura <= 900) return 2;
  if (largura <= 1180) return 1;
  return 0;
}

function nomeSeguro(valor) {
  return valor.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "raiz";
}

const browser = await chromium.launch({ headless: true });
let falhas = 0;
let combinacoes = 0;
const semDubla = new Set();

try {
  for (const [chave, linhasAlvo] of chavesDeGrupo) {
    const grupo = JSON.parse(chave);
    for (const [width, height] of JANELAS) {
      combinacoes += linhasAlvo.length;
      const context = await browser.newContext({ viewport: { width, height }, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
      await context.addInitScript(({ sessionValue, contextValue, appearance }) => {
        localStorage.setItem("erp-techsolutions.auth-session", JSON.stringify(sessionValue));
        localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(contextValue));
        if (appearance) {
          localStorage.setItem(
            `techsol.aparencia.${contextValue.tenantId}.${sessionValue.user.id}`,
            JSON.stringify({ patios: appearance, processos: appearance, finance: appearance }),
          );
        }
      }, { sessionValue: session, contextValue: activeContext, appearance: grupo.aparencia });
      const page = await context.newPage();
      const pendentes = [];
      page.on("pageerror", (erro) => {
        semDubla.add(`pageerror:${erro.message}`);
        console.log(`PAGEERROR | ${grupo.alvo.url} | ${erro.message}`);
      });
      await page.route(/\/api\/v1\//, async (route) => {
        const endpoint = new URL(route.request().url()).pathname;
        if (grupo.alvo.estado === "carregando") {
          pendentes.push(route);
          return;
        }
        semDubla.add(endpoint);
        await route.fulfill(json(respostaGenerica));
      });
      await page.goto(`${BASE}${grupo.alvo.url}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForTimeout(300);
      if (width <= 768) {
        await page.evaluate(() => {
          const botao = document.querySelector('button[aria-label="Recolher menu"]');
          if (botao instanceof HTMLButtonElement) botao.click();
        });
      }
      for (const passo of grupo.alvo.passos ?? []) {
        await page.getByRole("button", { name: passo.clicar, exact: true }).click({ timeout: 5_000 });
      }
      await page.waitForTimeout(grupo.alvo.estado === "carregando" ? 400 : 700);

      const medidas = await page.locator('[class~="pat-kpi-row"]').evaluateAll((rows, excecoes) => rows.map((row) => {
        const cards = [...row.children];
        const rects = cards.map((card) => card.getBoundingClientRect());
        const tops = [...new Set(rects.map((r) => Math.round(r.top)))];
        const primeiroTopo = rects[0]?.top ?? 0;
        const primeiraFileira = rects.filter((r) => Math.abs(r.top - primeiroTopo) <= 1);
        return {
          html: row.outerHTML,
          classes: [...row.classList],
          cards: cards.length,
          colunas: primeiraFileira.length,
          larguras: rects.map((r) => r.width),
          tops,
          clientWidth: row.clientWidth,
          scrollWidth: row.scrollWidth,
          excecao: excecoes.some((seletor) => row.matches(seletor)),
        };
      }), EXCECOES_CSS);

      for (const alvo of linhasAlvo) {
        const medida = medidas.find((m) => m.html.includes(alvo.ancora));
        const prefixo = `${alvo.arquivo}#L${alvo.linha_fonte} | ${width}x${height}`;
        if (!medida) {
          falhas += 1;
          console.log(`${prefixo} | ancora-nao-medida | ${alvo.ancora} | FALHA`);
          continue;
        }
        const modificador = medida.classes.find((c) => /^pat-kpi-row--/.test(c))?.replace("pat-kpi-row--", "") ?? "?";
        const menor = Math.min(...medida.larguras);
        const maior = Math.max(...medida.larguras);
        const iguais = maior - menor <= 1;
        const teto = medida.excecao || maior <= TETO_PX + 0.5;
        const piso = menor >= 130;
        const cabe = medida.scrollWidth <= medida.clientWidth + 1;
        const semUmaColuna = medida.cards < 2 || medida.colunas > 1;
        let colunasOk = true;
        if (/^[2-6]$/.test(modificador)) {
          colunasOk = medida.colunas === Math.min(medida.cards, TABELA[modificador][faixa(width)]);
        } else if (modificador === "auto") {
          colunasOk = medida.colunas >= 1 && (width > 560 || medida.cards < 2 || medida.colunas === 2);
        }
        const ok = iguais && teto && piso && cabe && semUmaColuna && colunasOk;
        if (!ok) falhas += 1;
        console.log(
          `${prefixo} | ${modificador} | cards=${medida.cards} | colunas=${medida.colunas} | largura=${menor.toFixed(1)}-${maior.toFixed(1)} | topo=${medida.tops.join(",")} | ${ok ? "OK" : "FALHA"}`,
        );
      }
      await page.screenshot({
        path: path.join(OUT, `${nomeSeguro(grupo.alvo.url)}-${grupo.aparencia ?? "padrao"}-${grupo.alvo.estado ?? "carregado"}-${width}x${height}.png`),
        fullPage: true,
      });
      for (const route of pendentes) await route.abort().catch(() => undefined);
      await context.close();
    }
  }
} finally {
  await browser.close();
}

console.log(`SEM_DUBLE | ${[...semDubla].sort().join(",")}`);
console.log(`RESUMO | arquivos=${censo.arquivos} linhas=${censo.total} excluidas=${excluidas} alvos=${chavesDeGrupo.size} janelas=6 combinacoes=${combinacoes} falhas=${falhas}`);
process.exitCode = falhas === 0 ? 0 : 1;
