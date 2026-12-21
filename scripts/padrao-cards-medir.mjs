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
const APPEARANCE_REGISTRY = path.join(ROOT, "frontend/src/modules/appearance/appearance.registry.ts");
const FILTRO = process.env.PADRAO_CARDS_FILTRO?.trim();
const DIAGNOSTICO = process.env.PADRAO_CARDS_DIAGNOSTICO === "1";

if (!BASE || !OUT) {
  console.error("uso: node scripts/padrao-cards-medir.mjs <URL do vite> <pasta de saída>");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });

const manifestoCompleto = JSON.parse(readFileSync(FIXTURE, "utf8"));
const { rotas_retiradas: _rotasRetiradas, ...manifesto } = manifestoCompleto;
const appearanceScreenKeys = [
  ...readFileSync(APPEARANCE_REGISTRY, "utf8").matchAll(/\bkey:\s*"([^"]+)"/g),
].map((match) => match[1]);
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
  if (FILTRO && !alvo.alvo.url.includes(FILTRO) && !alvo.arquivo.includes(FILTRO)) continue;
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
const financialSummary = {
  receivable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  payable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  settledThisMonth: { competencia: "2026-12", inflow: 0, outflow: 0 },
  cash: { totalBalance: 0, accountCount: 0, currency: "BRL" },
  cheques: {
    pendingReceivedCount: 0, pendingReceivedAmount: 0, pendingIssuedCount: 0,
    pendingIssuedAmount: 0, linkedPendingCount: 0, linkedPendingAmount: 0,
  },
  cashFlow: [],
  recentTitles: [],
};
const fiscalDocumentsPage = {
  items: [],
  summary: {
    total: 0,
    byStatus: { DRAFT: 0, PROCESSING: 0, UNKNOWN: 0, CONFIRMED: 0, REJECTED: 0, CANCELLING: 0, CANCELLED: 0 },
    stuck: 0,
    totalAmount: "0.00",
  },
  pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
};
const dashboardSummary = {
  occupancy: [{ yardId: "patio-medicao", yardName: "Pátio de medição", totalSpots: 10, occupiedSpots: 4, freeSpots: 6, blockedSpots: 0 }],
  totalProcesses: 1,
  processesByPhase: { RECEPTION: 0, CUSTODY: 1, RELEASE: 0, AUCTION: 0, CLOSED: 0 },
  overdueNotifications: 0,
  releaseQueueDepth: 0,
  openLots: 0,
  auctionRevenue: { currentMonthTotal: "0.00", grandTotal: "0.00", byBeneficiary: [] },
  deadlineAlerts: [],
  statistics: {
    periodStart: "2026-11-01",
    periodEnd: "2026-12-20",
    indicators: [
      { key: "apprehended", label: "Apreendidos", count: 1, percent: "100.00", enabled: true },
      { key: "released", label: "Liberados", count: 0, percent: "0.00", enabled: true },
      { key: "renajud", label: "Renajud", count: 0, percent: "0.00", enabled: true },
      { key: "theft", label: "Furto/Roubo", count: 0, percent: "0.00", enabled: true },
      { key: "financial_pending", label: "Pendências Financeiras", count: 0, percent: "0.00", enabled: true },
    ],
    analyticalList: [],
    monthlySeries: [],
    legacyCards: { totalEntries12m: 1, currentMonthEntries: 1, inYard: 1, retired: 0 },
    twelveMonthEntries: Array.from({ length: 12 }, (_, index) => ({
      month: `2026-${String(index + 1).padStart(2, "0")}`,
      entries: index === 11 ? 1 : 0,
    })),
  },
};
const inspectionReview = {
  items: [],
  pagination: { limit: 25, offset: 0, total: 0 },
  filter: "all",
  summary: { total: 0, withoutEntryPhotos: 0, inspectionIncomplete: 0, withoutRemovalDocument: 0, complete: 0 },
  byYard: [],
  truncated: false,
  generatedAt: "2026-12-20T12:00:00.000Z",
};
const notificationQueue = {
  items: [], total: 0, page: 1, pageSize: 25,
  counts: { overdue: 0, dueSoon: 0, due8To14: 0, due15To21: 0, dueAfter21: 0, all: 0 },
};
const notificationTrail = {
  items: [], total: 0, page: 1, pageSize: 25,
  counts: { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 },
};
const yard = {
  id: "patio-medicao", name: "Pátio de medição", address: "Rua de medição, 1",
  capacityHint: 10, timezone: "America/Sao_Paulo", active: true,
};
const groupOrganizations = ["grupo-1", "grupo-2"].map((id, index) => ({
  id,
  name: `Pátio ${index + 1}`,
  finance: true,
  operations: true,
  staff: true,
}));

function respostaPara(endpoint) {
  if (endpoint === "/api/v1/financial-summary") return { data: financialSummary };
  if (endpoint === "/api/v1/fiscal/documents") return { data: fiscalDocumentsPage };
  if (endpoint === "/api/v1/patios/dashboard/summary") return { data: dashboardSummary };
  if (endpoint === "/api/v1/impound-inspection-review") return inspectionReview;
  if (endpoint === "/api/v1/impound-notifications/to-notify") return notificationQueue;
  if (endpoint === "/api/v1/impound-notifications") return notificationTrail;
  if (endpoint === "/api/v1/impound-presentations") return { items: [], total: 0 };
  if (endpoint === "/api/v1/yards") return { data: [yard], pagination: { limit: 100, offset: 0, total: 1 } };
  if (endpoint === "/api/v1/users") return { items: [], pagination: { limit: 200, offset: 0, total: 0 } };
  if (endpoint === "/api/v1/roles") return { data: [{ role: "tenant_admin", permissions: ["users.read", "users.manage", "roles.manage"] }] };
  if (endpoint === "/api/v1/sessions/access-history") return { items: [], pagination: { limit: 200, offset: 0, total: 0 } };
  if (endpoint === "/api/v1/tenant/checklists") return { data: [] };
  if (endpoint === "/api/v1/tenant/checklist-components") return { data: [] };
  if (endpoint === "/api/v1/group-panel/scope") {
    return { data: { inGroup: true, overLimit: false, omittedCount: 0, organizations: groupOrganizations } };
  }
  if (endpoint === "/api/v1/group-panel/summary") {
    return {
      data: {
        generatedAt: "2026-12-20T12:00:00.000Z",
        coverage: { complete: false, included: 0, failed: ["grupo-1", "grupo-2"], reason: "erro_de_leitura", withoutAccess: [] },
        consolidated: null,
        organizations: groupOrganizations.map(({ id, name }) => ({
          id, name, finance: { status: "erro" }, operations: { status: "erro" }, staff: { status: "erro" },
        })),
      },
    };
  }
  if (endpoint === "/api/v1/legacy-archive/records") return { data: [], meta: { next_cursor: null, total: 0 } };
  if (endpoint === "/api/v1/legacy-archive/summary") {
    return {
      data: {
        screen: "people",
        sources: [],
        people: {
          users: { total: 0, test: 0, bySituation: { ativo: 0, inativo: 0, apagado: 0, oculto: 0 }, lastImportedAt: null },
          profiles: { total: 0 },
          byProfile: [],
          destination: {},
          accessByMonth: [],
        },
      },
    };
  }
  if (endpoint === "/api/v1/parties/registry/preferences") return { data: {} };
  if (endpoint === "/api/v1/parties/registry") {
    return {
      data: {
        rows: [], total: 0, page: 1, pageSize: 25,
        summary: { active: 0, noDocument: 0, noAddress: 0, withProcess: 0 },
        byKind: {}, registrationsByMonth: [],
      },
    };
  }
  if (endpoint === "/api/v1/parties/duplicates") {
    return { data: { rows: [], total: 0, page: 1, pageSize: 25, pending: 0, truncated: false } };
  }
  if (endpoint === "/api/v1/parties/merges") return { data: [] };
  if (endpoint === "/api/v1/parties/external-lookups/me") {
    return { data: { availability: "AVAILABLE", dailyLimit: 10, usedToday: 1, remainingToday: 9, resetsAt: "2026-12-21T03:00:00.000Z" } };
  }
  if (endpoint === "/api/v1/impound-processes/demo") {
    return {
      data: {
        id: "demo", vehiclePlate: "ABC1D23", profileId: "perfil-medicao", status: "IN_YARD",
        yardId: "patio-medicao", branchId: "patio-medicao", branchName: "Pátio de medição",
        enteredAt: "2026-12-20T12:00:00.000Z", originAuthority: "Autoridade de medição",
        custodySeqHead: 1, createdAt: "2026-12-20T12:00:00.000Z", updatedAt: "2026-12-20T12:00:00.000Z",
      },
    };
  }
  if (endpoint === "/api/v1/impound-processes/demo/external-vehicle-lookups") {
    return {
      data: {
        items: [{
          id: "consulta-1", occurredAt: "2026-12-20T12:00:00.000Z", status: "FOUND",
          vehicleApplication: "NO_EMPTY_FIELD", filledFields: [],
          vehicle: { brand: "Marca", model: "Modelo", color: "Branco", year: 2026, chassis: null, renavam: null },
          restrictions: [], observedAt: "2026-12-20T12:00:00.000Z", performedBy: { name: "Operador" },
        }],
        nextCursor: null,
      },
    };
  }
  if (endpoint === "/api/v1/impound-processes/demo/charges/statement") {
    return {
      data: {
        processId: "demo", currency: "BRL", lines: [], subtotals: [], total: "0.00", paidTotal: "0.00",
        balance: "0.00", asOfSource: "now", projectedLines: null, projectedTotal: null, projectedBalance: null,
        projectionBlocked: null, cap: null, asOf: "2026-12-20T12:00:00.000Z", reconciliationPending: false,
        overAccruedDailies: 0,
      },
    };
  }
  if (endpoint === "/api/v1/impound-processes/demo/checklist-runs") {
    // Contrato de 12 chaves do resumo (B-SAN3-11): as 3 chaves de versão são obrigatórias, mesmo nulas.
    return {
      data: {
        items: [{
          id: "run-medicao-1", templateId: "modelo-medicao", templateName: "Checklist do guincho",
          templateVersion: 1, role: "driver", status: "completed",
          relatedEntityType: "impound_process", relatedEntityId: "demo",
          startedAt: "2026-12-20T11:00:00.000Z", completedAt: "2026-12-20T11:30:00.000Z",
          reopenedFromRunId: null, supersededByRunId: null, currentRunId: null,
        }],
      },
    };
  }
  if (endpoint === "/api/v1/impound-processes/demo/inspection/versions") {
    // Contrato §3.6.4: sem correção ainda = `currentVersion: 1` e `items: []`.
    return { data: { currentVersion: 1, items: [] } };
  }
  if (endpoint.startsWith("/api/v1/impound-processes/demo/")) return { data: [] };
  if (endpoint === "/api/v1/impound-processes") return { data: [], pagination: { limit: 25, offset: 0, total: 0 } };
  if (endpoint === "/api/v1/impound-processes/exit-aggregates") return { data: [] };
  return respostaGenerica;
}

async function recolherSidebar(page) {
  const botao = page.getByRole("button", { name: "Recolher menu", exact: true });
  try {
    await botao.waitFor({ state: "visible", timeout: 5_000 });
    const conteudo = page.locator(".ps-conteudo");
    let anterior = await conteudo.evaluate((elemento) => elemento.getBoundingClientRect().width);
    await botao.click({ timeout: 5_000 });
    await page.waitForFunction(
      ({ seletor, largura }) => {
        const elemento = document.querySelector(seletor);
        return elemento instanceof HTMLElement && Math.abs(elemento.getBoundingClientRect().width - largura) > 1;
      },
      { seletor: ".ps-conteudo", largura: anterior },
      { timeout: 5_000 },
    );
    for (let tentativa = 0; tentativa < 10; tentativa += 1) {
      await page.waitForTimeout(50);
      const atual = await conteudo.evaluate((elemento) => elemento.getBoundingClientRect().width);
      if (Math.abs(atual - anterior) <= 0.5) return;
      anterior = atual;
    }
  } catch {
    console.log(`SIDEBAR_NAO_MONTADA | ${page.url()}`);
  }
}

function faixa(largura) {
  if (largura <= 560) return 3;
  if (largura <= 900) return 2;
  if (largura <= 1180) return 1;
  return 0;
}

// Itens 1 a 7 do §3.5 sobre uma linha medida (a exceção de EXCECOES_CSS fica fora só do item 3, E-4).
function avaliarLinha(medida, width) {
  const motivos = [];
  if (medida.cards === 0) return { ok: false, motivos: ["sem-cards"], modificador: "?", menor: 0, maior: 0 };
  const modificador = medida.classes.find((c) => /^pat-kpi-row--/.test(c))?.replace("pat-kpi-row--", "") ?? "?";
  const menor = Math.min(...medida.larguras);
  const maior = Math.max(...medida.larguras);
  if (maior - menor > 1) motivos.push("1-larguras-diferentes");
  const colunas = Math.max(1, medida.colunas);
  for (let i = 0; i < medida.topos.length; i += 1) {
    const inicio = Math.floor(i / colunas) * colunas;
    if (Math.abs(medida.topos[i] - medida.topos[inicio]) > 1) { motivos.push("2-topo-na-fileira"); break; }
  }
  if (!medida.excecao && maior > TETO_PX + 0.5) motivos.push("3-teto");
  if (menor < 130) motivos.push("4-piso");
  let colunasOk = true;
  if (/^[2-6]$/.test(modificador)) {
    colunasOk = medida.colunas === Math.min(medida.cards, TABELA[modificador][faixa(width)]);
  } else if (modificador === "auto") {
    colunasOk = medida.colunas >= 1 && (width > 560 || medida.cards < 2 || medida.colunas === 2);
  } else {
    colunasOk = false;
  }
  if (!colunasOk) motivos.push("5-colunas");
  if (medida.scrollWidth > medida.clientWidth + 1) motivos.push("6-transborda");
  if (medida.cards >= 2 && medida.colunas < 2) motivos.push("7-uma-coluna");
  return { ok: motivos.length === 0, motivos, modificador, menor, maior };
}

function linhaDeMedida(medida, r) {
  return `${r.modificador} | cards=${medida.cards} | colunas=${medida.colunas} | largura=${r.menor.toFixed(1)}-${r.maior.toFixed(1)} | topo=${medida.tops.join(",")}${medida.excecao ? " | excecao" : ""} | ${r.ok ? "OK" : `FALHA ${r.motivos.join(",")}`}`;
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
      const context = await browser.newContext({
        viewport: { width, height },
        locale: "pt-BR",
        timezoneId: "America/Sao_Paulo",
        serviceWorkers: "block",
      });
      await context.addInitScript(({ sessionValue, contextValue, appearance }) => {
        localStorage.setItem("erp-techsolutions.auth-session", JSON.stringify(sessionValue));
        localStorage.setItem("erp-techsolutions.active-context", JSON.stringify(contextValue));
        if (appearance) {
          localStorage.setItem(
            `techsol.aparencia.${contextValue.tenantId}.${sessionValue.user.id}`,
            JSON.stringify(Object.fromEntries(appearance.keys.map((key) => [key, appearance.value]))),
          );
        }
      }, {
        sessionValue: session,
        contextValue: activeContext,
        appearance: grupo.aparencia ? { keys: appearanceScreenKeys, value: grupo.aparencia } : null,
      });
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
        await route.fulfill(json(respostaPara(endpoint)));
      });
      await page.goto(`${BASE}${grupo.alvo.url}${grupo.alvo.busca ?? ""}`, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await page.waitForTimeout(300);
      if (width <= 768) {
        await recolherSidebar(page);
      }
      for (const passo of grupo.alvo.passos ?? []) {
        try {
          const botao = page.getByRole("button", { name: passo.clicar, exact: true });
          const controle = (await botao.count()) > 0
            ? botao
            : page.getByRole("tab", { name: passo.clicar, exact: true });
          await controle.click({ timeout: 5_000 });
        } catch {
          console.log(`PASSO_NAO_EXECUTADO | ${grupo.alvo.url} | ${passo.clicar}`);
        }
      }
      await page.waitForTimeout(grupo.alvo.estado === "carregando" ? 400 : 700);
      // Estabiliza: espera (até 10 s) cada âncora do alvo aparecer numa linha de cards — o 1º acesso a uma rota
      // compila o pedaço da tela no Vite e passava do tempo fixo. Não muda o critério: âncora que não vem continua falha.
      await page.waitForFunction(
        (seletores) => {
          const linhas = [...document.querySelectorAll('[class~="pat-kpi-row"]')].map((row) => row.outerHTML);
          return seletores.every((seletor) => linhas.some((html) => html.includes(seletor)));
        },
        linhasAlvo.map((alvo) => alvo.seletor ?? alvo.ancora),
        { timeout: 10_000 },
      ).catch(() => undefined);
      await page.waitForTimeout(150);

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
          topos: rects.map((r) => r.top),
          clientWidth: row.clientWidth,
          scrollWidth: row.scrollWidth,
          excecao: excecoes.some((seletor) => row.matches(seletor)),
          // Linha fora da tela (ex.: o documento de impressão do dossiê, portal escondido até o @media print).
          visivel: row.getClientRects().length > 0 && row.getBoundingClientRect().width > 0,
        };
      }), EXCECOES_CSS);

      const medidasUsadas = new Set();
      for (const alvo of linhasAlvo) {
        const seletor = alvo.seletor ?? alvo.ancora;
        const todasCasadas = medidas.filter((m) => m.html.includes(seletor));
        const casadas = todasCasadas.filter((m) => m.visivel);
        const medida = casadas[0];
        const prefixo = `${alvo.arquivo}#L${alvo.linha_fonte} | ${width}x${height}`;
        if (!medida) {
          falhas += 1;
          console.log(`${prefixo} | ${todasCasadas.length ? "ancora-oculta" : "ancora-nao-medida"} | ${seletor} | FALHA`);
          if (DIAGNOSTICO) {
            console.log(
              `LINHAS_DOM | ${grupo.alvo.url} | ${medidas.map((item) => item.html.replace(/\s+/g, " ").slice(0, 360)).join(" || ") || "nenhuma"}`,
            );
          }
          continue;
        }
        if (casadas.length > 1) console.log(`SELETOR_AMBIGUO | ${prefixo} | ${seletor} | linhas=${casadas.length}`);
        medidasUsadas.add(medida);
        const resultado = avaliarLinha(medida, width);
        if (!resultado.ok) falhas += 1;
        console.log(`${prefixo} | ${linhaDeMedida(medida, resultado)}`);
      }
      // E-3/E-4: toda OUTRA linha de cards da página também passa pelos itens 1 a 7 (falha conta, sem somar combinação).
      for (const [indice, medida] of medidas.entries()) {
        if (medidasUsadas.has(medida)) continue;
        if (!medida.visivel) {
          console.log(`EXTRA ${grupo.alvo.url}#${indice} (${grupo.aparencia ?? "padrao"}) | ${width}x${height} | oculta | fora da tela, sem medida`);
          continue;
        }
        if (medida.cards === 0) {
          console.log(`EXTRA ${grupo.alvo.url}#${indice} (${grupo.aparencia ?? "padrao"}) | ${width}x${height} | vazia | sem cards para medir`);
          continue;
        }
        const resultado = avaliarLinha(medida, width);
        if (!resultado.ok) falhas += 1;
        console.log(`EXTRA ${grupo.alvo.url}#${indice} (${grupo.aparencia ?? "padrao"}) | ${width}x${height} | ${linhaDeMedida(medida, resultado)}`);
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
console.log(`RESUMO | arquivos=${censo.arquivos} linhas=${censo.total} excluidas=${excluidas} alvos=${chavesDeGrupo.size} janelas=6 combinacoes=${combinacoes} falhas=${falhas}${FILTRO ? ` filtro=${FILTRO}` : ""}`);
process.exitCode = falhas === 0 ? 0 : 1;
