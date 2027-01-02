import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { MonthSeriesChart } from "../src/components/charts/MonthSeriesChart";
import { PainelPatiosView } from "../src/modules/patios/dashboard/components/PainelPatiosView";
import type { PainelPatiosViewProps } from "../src/modules/patios/dashboard/components/PainelPatiosView";
import type { PatiosDashboardSummary } from "../src/modules/patios/dashboard/dashboard.types";
import {
  adaptPatiosStatistics,
  buildStatisticsMonthPoints,
  buildStatisticsQuery,
  currentMonthPeriod,
  formatStatisticPercent,
  toggleIndicatorFilter,
  validateStatisticsPeriod,
} from "../src/modules/patios/dashboard/usePatiosStatistics";
import type { PatiosStatistics, PatiosStatisticsPeriod } from "../src/modules/patios/dashboard/usePatiosStatistics";
import { entryMonthProcessPath, legacyCardProcessPath } from "../src/modules/patios/dashboard/pages/PainelPatiosPage";

// Ω5P PR-20 — PainelPatiosPage (/patios/painel) era a ÚNICA das 13 telas de Pátios sem teste companheiro.
// PainelPatiosView é a presentational (props-driven, extraída de PainelPatiosPage — mesmo padrão de
// GuiaDebitos em patios-debitos.smoke.test.tsx), o que permite provar os 5 estados obrigatórios (§7) direto
// por props, sem depender de efeitos assíncronos que renderToString não executa.

const SUMMARY: PatiosDashboardSummary = {
  occupancy: [
    { yardId: "yard-1", yardName: "Pátio Central", totalSpots: 100, occupiedSpots: 62, freeSpots: 34, blockedSpots: 4 },
    { yardId: "yard-2", yardName: "Pátio Zona Sul", totalSpots: 50, occupiedSpots: 20, freeSpots: 30, blockedSpots: 0 },
  ],
  totalProcesses: 82,
  activeProcesses: 80,
  processesByPhase: { RECEPTION: 5, CUSTODY: 60, RELEASE: 10, AUCTION: 5, CLOSED: 2 },
  overdueNotifications: 7,
  releaseQueueDepth: 12,
  openLots: 3,
  auctionRevenue: {
    currentMonthTotal: "18500.00",
    grandTotal: "203400.50",
    byBeneficiary: [
      { beneficiaryKind: "REMOVAL_STORAGE", totalAmount: "9000.00" },
      { beneficiaryKind: "OWNER_BALANCE", totalAmount: "9500.00" },
    ],
  },
  deadlineAlerts: [
    { processId: "proc-1", kind: "OWNER_INITIAL", dueAt: "2026-06-01" }, // vencido
    { processId: "proc-2", kind: "AUCTION_EDICT", dueAt: "2027-01-15T12:00:00.000Z" },
  ],
};

function baseProps(overrides: Partial<PainelPatiosViewProps> = {}): PainelPatiosViewProps {
  return {
    summary: null,
    loading: false,
    error: null,
    denied: false,
    stale: false,
    updatedAt: null,
    onReload: () => {},
    // B-LEG-M13-06 (06b) — props novas, todas opcionais, com valores neutros: sem `period` o painel é o de hoje (T-18).
    statistics: null,
    statisticsLoading: false,
    statisticsError: null,
    activeIndicator: null,
    expandedProcessId: null,
    exporting: false,
    onPeriodChange: () => {},
    onPeriodSubmit: () => {},
    onIndicatorSelect: () => {},
    onRowSelect: () => {},
    onExport: () => {},
    onStatisticsReload: () => {},
    ...overrides,
  };
}

// B-LEG-M13-06 (06b) — massa do contrato da 06a (`toPatiosStatisticsDto`): 5 indicadores, 4 linhas, 2 meses.
const PERIOD: PatiosStatisticsPeriod = { startDate: "2026-11-01", endDate: "2026-12-10" };

const STATISTICS: PatiosStatistics = {
  periodStart: "2026-11-01",
  periodEnd: "2026-12-10",
  indicators: [
    { key: "apprehended", label: "Apreendidos", count: 4, percent: "100.00", enabled: true },
    { key: "released", label: "Liberados", count: 2, percent: "50.00", enabled: true },
    { key: "renajud", label: "Renajud", count: 1, percent: "25.00", enabled: true },
    { key: "theft", label: "Furto/Roubo", count: 0, percent: "0.00", enabled: true },
    { key: "financial_pending", label: "Pendências Financeiras", count: 3, percent: "75.00", enabled: true },
  ],
  analyticalList: [
    { processId: "p-0001", plate: "ABC1D23", entryDate: "2026-11-03", exitDate: "2026-11-20", debts: "0.00", blockCode: null, autoCount: null, theftFlag: false, renajudFlag: false, financingFlag: true, status: "RELEASED", vehicleType: "Automóvel", removalReason: "Art. 230, V do CTB" },
    { processId: "p-0002", plate: "XYZ9K88", entryDate: "2026-11-15", exitDate: null, debts: "1250.40", blockCode: "B-17", autoCount: null, theftFlag: false, renajudFlag: true, financingFlag: false, status: "ACTIVE_CUSTODY", vehicleType: "Motocicleta", removalReason: null },
    { processId: "p-0003", plate: "QWE4R56", entryDate: "2026-12-02", exitDate: null, debts: "380.00", blockCode: null, autoCount: null, theftFlag: false, renajudFlag: false, financingFlag: false, status: "ACTIVE_CUSTODY", vehicleType: null, removalReason: "Estacionamento irregular" },
    { processId: "p-0004", plate: "JKL7M89", entryDate: "2026-12-05", exitDate: "2026-12-08", debts: "0.00", blockCode: null, autoCount: null, theftFlag: false, renajudFlag: false, financingFlag: false, status: "RELEASED", vehicleType: "Automóvel", removalReason: null },
  ],
  monthlySeries: [
    { month: "2026-11", entries: 2, releases: 1 },
    { month: "2026-12", entries: 2, releases: 1 },
  ],
};

const LEGACY_STATISTICS = Object.assign({}, STATISTICS, {
  legacyCards: { totalEntries12m: 41, currentMonthEntries: 6, inYard: 17, retired: 24 },
  twelveMonthEntries: [
    { month: "2026-01", entries: 2 },
    { month: "2026-02", entries: 0 },
    { month: "2026-03", entries: 1 },
    { month: "2026-04", entries: 3 },
    { month: "2026-05", entries: 4 },
    { month: "2026-06", entries: 5 },
    { month: "2026-07", entries: 2 },
    { month: "2026-08", entries: 7 },
    { month: "2026-09", entries: 4 },
    { month: "2026-10", entries: 3 },
    { month: "2026-11", entries: 4 },
    { month: "2026-12", entries: 6 },
  ],
});

function renderStats(overrides: Partial<PainelPatiosViewProps> = {}): string {
  return renderPainel({ summary: SUMMARY, period: PERIOD, statistics: STATISTICS, ...overrides });
}

function countMatches(html: string, pattern: RegExp): number {
  return (html.match(new RegExp(pattern.source, "g")) ?? []).length;
}

function renderPainel(overrides: Partial<PainelPatiosViewProps> = {}): string {
  return renderToString(
    <MemoryRouter>
      <PainelPatiosView {...baseProps(overrides)} />
    </MemoryRouter>,
  );
}

test("cabeçalho + subtítulo (§11 page-header)", () => {
  const html = renderPainel();
  assert.match(html, /Painel gerencial/);
  assert.match(html, /Ocupação, processos por fase, fila de liberação, prazos e arrecadação de leilão/);
});

test("estado: loading/skeleton na 1ª carga (sem resumo ainda)", () => {
  const html = renderPainel({ loading: true, summary: null });
  assert.match(html, /ui-skeleton/);
  // no skeleton, nenhum indicador é fabricado — cards ficam ocultos, não com valores falsos.
  assert.doesNotMatch(html, /pat-kpi__value/);
});

test("estado: empty honesto (D-007) — sem resumo, sem carregar, sem erro", () => {
  const html = renderPainel();
  assert.match(html, /Sem indicadores para exibir/);
  assert.match(html, /Não há dados suficientes para compor o painel gerencial dos pátios agora/);
  // D-007: nunca fabrica número/indicador.
  assert.doesNotMatch(html, /pat-kpi__value/);
});

test("estado: error com retry", () => {
  const html = renderPainel({ error: "Não foi possível carregar o painel gerencial dos pátios." });
  assert.match(html, /Não foi possível carregar o painel/);
  assert.match(html, /data-state="error"/);
  assert.match(html, /Tentar de novo/);
});

test("estado: acesso não permitido (denied)", () => {
  const html = renderPainel({ denied: true });
  assert.match(html, /Acesso não permitido/);
  assert.match(html, /Seu perfil não possui permissão para visualizar o painel gerencial dos pátios/);
  // no gate de acesso negado, nenhum indicador nem tabela é exibido.
  assert.doesNotMatch(html, /pat-kpi__value/);
  assert.doesNotMatch(html, /Ocupação por pátio/);
});

test("estado: dados desatualizados (stale) — preserva o último resumo carregado", () => {
  const html = renderPainel({
    summary: SUMMARY,
    stale: true,
    updatedAt: new Date("2026-07-29"),
  });
  assert.match(html, /Dados desatualizados(?:<!-- -->)? — última atualização às/);
  assert.match(html, /data-state="stale"/);
  // continua mostrando os últimos indicadores carregados (não apaga a tela nem zera os cards).
  assert.match(html, /pat-kpi__value/);
  assert.match(html, />80</); // ativos do último resumo: 82 menos 2 encerrados (C-28)
});

test("falha na recarga: um aviso só — com dado na tela o de desatualizado, sem dado o de erro", () => {
  const html = renderPainel({ summary: SUMMARY, stale: true, error: "Falha de rede" });
  assert.equal(countMatches(html, /data-state="stale"/), 1);
  assert.doesNotMatch(html, /Não foi possível carregar o painel/);
  const semDado = renderPainel({ summary: null, stale: true, error: "Falha de rede" });
  assert.match(semDado, /Não foi possível carregar o painel/);
  assert.doesNotMatch(semDado, /data-state="stale"/);
});

test("gate de permissão: denied cobre tanto 403 quanto falta de impound:read (a UI só molda; backend é a autoridade)", () => {
  // O hook computa denied = denied(403) || !canRead — a view só recebe o booleano já resolvido.
  const html = renderPainel({ denied: true, summary: null, loading: false, error: null });
  assert.match(html, /Acesso não permitido/);
});

test("os 6 KPI cards renderizam com o resumo mockado (Ocupação/Processos/Fila/Prazos/Lotes/Arrecadação)", () => {
  const html = renderPainel({ summary: SUMMARY });

  assert.match(html, /Ocupação/);
  assert.match(html, /82 de 150 vagas/); // (62+20) ocupadas de (100+50) totais
  assert.match(html, /55%/); // Math.round(82/150*100)

  assert.match(html, /Processos ativos/);
  assert.match(html, />80</); // sem os 2 encerrados

  assert.match(html, /Fila de liberação/);
  assert.match(html, />12</);

  assert.match(html, /Prazos vencidos/);
  assert.match(html, />7</);

  assert.match(html, /Lotes abertos/);
  assert.match(html, />3</);

  assert.match(html, /Arrecadação do mês/);
  assert.match(html, /18\.500,00/);
  assert.match(html, /203\.400,50/);
});

test("tabelas: ocupação por pátio, processos por fase, arrecadação por beneficiário e próximos prazos", () => {
  const html = renderPainel({ summary: SUMMARY });
  assert.match(html, /Ocupação por pátio/);
  assert.match(html, /Pátio Central/);
  assert.match(html, /62.*?\/.*?100.*?ocupadas/);
  assert.match(html, /4\sbloqueada\(s\)/);

  assert.match(html, /Processos por fase/);
  assert.match(html, /Custódia/);

  assert.match(html, /Arrecadação de leilão por beneficiário/);
  assert.match(html, /Remoção e estada/);
  assert.match(html, /Saldo ao proprietário/);

  assert.match(html, /Próximos prazos/);
  assert.match(html, /Notificação inicial ao proprietário/);
  assert.match(html, / · vencido/);
});

test("ocupação: a barra mede as vagas do próprio pátio, não o maior pátio", () => {
  const yard = (yardId: string, totalSpots: number, occupiedSpots: number) => ({ yardId, yardName: yardId, totalSpots, occupiedSpots, freeSpots: totalSpots - occupiedSpots, blockedSpots: 0 });
  const html = renderPainel({ summary: { ...SUMMARY, occupancy: [yard("a", 4, 1), yard("b", 10, 10), yard("c", 0, 0)] } });
  const widths = [...html.matchAll(/data-alvo="[abc]"[\s\S]*?ui-proportion-bars__fill" style="width:([^;"]+)/g)].map((match) => match[1]);
  assert.deepEqual(widths, ["25%", "100%", "0%"]);
  assert.match(html, /class="ui-proportion-bars painel-patios__ocupacao"/);
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const columns = /\.painel-patios__ocupacao \.ui-proportion-bars__row \{[^}]*grid-template-columns: ([^;]+);/.exec(css)?.[1];
  assert.ok(columns, "a linha da ocupação tem colunas próprias");
  assert.doesNotMatch(columns, /auto|content/, "a largura do trilho não depende do texto da linha");
});

test("D-007: tabelas mostram empty honesto quando as listas do resumo vêm vazias (não inventa linha)", () => {
  const html = renderPainel({
    summary: {
      ...SUMMARY,
      occupancy: [],
      totalProcesses: 0,
      activeProcesses: 0,
      processesByPhase: { RECEPTION: 0, CUSTODY: 0, RELEASE: 0, AUCTION: 0, CLOSED: 0 },
      auctionRevenue: { currentMonthTotal: "0.00", grandTotal: "0.00", byBeneficiary: [] },
      deadlineAlerts: [],
    },
  });
  assert.match(html, /Nenhum pátio cadastrado/);
  assert.match(html, /Nenhum processo em custódia/);
  assert.match(html, /Sem arrecadação registrada/);
  assert.match(html, /Nenhum prazo pendente/);
});

test("linguagem white-label — nunca 'tenant' nem 'polícia' (§3)", () => {
  const html = renderPainel({ summary: SUMMARY, stale: true, updatedAt: new Date() });
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
});

test("sem andaime de dev na UI (§11) — nenhum PLANNED/TODO/código de tela ou rota como texto", () => {
  const html = renderPainel({ summary: SUMMARY, stale: true, error: "Falha", denied: true, updatedAt: new Date() });
  assert.doesNotMatch(html, /\bPLANNED\b/);
  assert.doesNotMatch(html, /\bTODO\b/);
  assert.doesNotMatch(html, /\bWIP\b/);
  assert.doesNotMatch(html, /\/patios\/dashboard\/summary/);
  assert.doesNotMatch(html, /P\d{2,}/); // código de tela ao estilo "P04..."

  const denied = renderPainel({ denied: true });
  assert.doesNotMatch(denied, /\bPLANNED\b/);
  assert.doesNotMatch(denied, /\/patios\/dashboard\/summary/);
});

// ── B-LEG-M13-06 (06b) — período, 5 indicadores que filtram, lista analítica, gráfico mensal e exportação ─────────
// O contrato é o da 06a (PR 783): a UI não soma nem refiltra; contagem, percentual, filtro e ordem vêm do servidor.

function cardButton(html: string, label: string): string | null {
  const match = html.match(new RegExp(`<button[^>]*class="pat-kpi pat-kpi--clickable"[^>]*aria-label="${label}[^"]*"[^>]*>`));
  return match ? match[0] : null;
}

test("período: seletor De/Até nasce no mês corrente e a query leva startDate e endDate", () => {
  assert.deepEqual(currentMonthPeriod(new Date(2026, 11, 11, 22, 30)), { startDate: "2026-12-01", endDate: "2026-12-11" });
  assert.deepEqual(currentMonthPeriod(new Date(2026, 0, 1, 0, 5)), { startDate: "2026-01-01", endDate: "2026-01-01" });

  const query = buildStatisticsQuery({ startDate: "2026-12-01", endDate: "2026-12-11" });
  assert.equal(query, "/patios/dashboard/summary?startDate=2026-12-01&endDate=2026-12-11&type=situation");
  // o tenant vem do ator autenticado: nenhum parâmetro de organização vai na query (E4.5)
  assert.doesNotMatch(query, /tenant/i);
  // a mesma regra do 400 do servidor, conferida antes de pedir: início ≤ fim, nada depois de hoje, as duas datas
  const today = new Date(2026, 11, 11, 10, 0);
  assert.equal(validateStatisticsPeriod({ startDate: "2026-12-01", endDate: "2026-12-11" }, today), null);
  assert.match(validateStatisticsPeriod({ startDate: "2026-12-05", endDate: "2026-12-01" }, today) ?? "", /data inicial não pode passar da final/);
  assert.match(validateStatisticsPeriod({ startDate: "2026-12-01", endDate: "2026-12-12" }, today) ?? "", /passar de hoje/);
  assert.match(validateStatisticsPeriod({ startDate: "", endDate: "2026-12-11" }, today) ?? "", /Informe as duas datas/);

  const html = renderPainel({ summary: SUMMARY, period: { startDate: "2026-12-01", endDate: "2026-12-11" } });
  assert.match(html, /<input[^>]*type="date"[^>]*value="2026-12-01"/);
  assert.match(html, /<input[^>]*type="date"[^>]*value="2026-12-11"/);
  assert.match(html, /aria-label="Início do período"/);
  assert.match(html, /aria-label="Fim do período"/);
  assert.match(html, /Atualizar/);
});

test("estatísticas: os 5 cards renderizam valor e percentual e são botões clicáveis", () => {
  const html = renderStats();
  // os 5 indicadores publicam aria-pressed (filtram); os 6 cartões de hoje só levam à lista do assunto
  assert.equal(countMatches(html, /class="pat-kpi pat-kpi--clickable"[^>]*aria-pressed=/), 5);
  for (const label of ["Apreendidos", "Liberados", "Renajud", "Furto/Roubo", "Pendências Financeiras"]) {
    assert.ok(cardButton(html, label), `o card ${label} tem de ser botão`);
    assert.match(html, new RegExp(`<div class="pat-kpi__label">${label}</div>`));
  }
  // valor = count do servidor; percentual formatado em pt-BR sobre os apreendidos
  assert.match(html, /<div class="pat-kpi__value">4<\/div>/);
  assert.match(html, /<div class="pat-kpi__value">2<\/div>/);
  assert.match(html, /50,00% dos apreendidos/);
  assert.match(html, /25,00% dos apreendidos/);
  assert.match(html, /0,00% dos apreendidos/);
  // nenhum card desativado (E2.3/E3.1): os três de restrição são ativos, com zero honesto
  assert.doesNotMatch(html, /<button[^>]*pat-kpi[^>]*disabled/);
  assert.equal(formatStatisticPercent(null), "—");
  assert.equal(formatStatisticPercent("12.50"), "12,50%");
});

test("filtro: card Apreendidos pressionado marca aria-pressed e a lista vem filtrada; segundo clique limpa", () => {
  assert.equal(toggleIndicatorFilter(null, "apprehended"), "apprehended");
  assert.equal(toggleIndicatorFilter("apprehended", "apprehended"), null);
  assert.equal(toggleIndicatorFilter("apprehended", "released"), "released");
  assert.equal(buildStatisticsQuery(PERIOD, "apprehended"), "/patios/dashboard/summary?startDate=2026-11-01&endDate=2026-12-10&type=situation&indicator=apprehended");

  const html = renderStats({ activeIndicator: "apprehended" });
  assert.match(cardButton(html, "Apreendidos") ?? "", /aria-pressed="true"/);
  for (const label of ["Liberados", "Renajud", "Furto/Roubo", "Pendências Financeiras"]) {
    assert.match(cardButton(html, label) ?? "", /aria-pressed="false"/);
  }
  // o filtro aparece acima da lista e sai com um clique (D-PADRAO-BLOCOS-CLICAVEIS)
  assert.match(html, /class="pat-filtro-chip"[^>]*><span>Filtro: Apreendidos/);
  assert.match(html, /aria-label="Limpar filtro"/);
  // a lista é a que o servidor mandou, na ordem do servidor
  const order = ["ABC1D23", "XYZ9K88", "QWE4R56", "JKL7M89"].map((plate) => html.indexOf(plate));
  assert.ok(order.every((index) => index > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);

  const idle = renderStats();
  assert.doesNotMatch(cardButton(idle, "Apreendidos") ?? "", /aria-pressed="true"/);
  assert.doesNotMatch(idle, /class="pat-filtro-chip"/);
});

test("lista analítica: 10 colunas, linha abre o detalhe inline e um detalhe por vez", () => {
  const html = renderStats({ expandedProcessId: "p-0002" });
  const headers = ["Placa", "Entrada", "Saída", "Débitos", "Bloqueio", "Qnt.Autos", "Furto/Roubo", "Situação", "Tipo Veículo", "Motivo da Remoção"];
  const positions = headers.map((header) => html.indexOf(`>${header}</th>`));
  assert.ok(positions.every((index) => index > 0), `faltou cabeçalho: ${headers.filter((_, i) => positions[i] < 0).join(", ")}`);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);

  // linha de uma altura que abre o detalhe logo abaixo; só um aberto
  assert.equal(countMatches(html, /data-detalhe-de="/), 1);
  assert.match(html, /data-detalhe-de="p-0002"/);
  assert.match(html, /aria-expanded="true"/);
  // células: data sem fuso, dinheiro em pt-BR, situação com rótulo, nulos viram "—" (D-007)
  assert.match(html, /03\/11\/2026/);
  assert.match(html, /1\.250,40/);
  assert.match(html, /Custódia ativa/);
  assert.doesNotMatch(html, /ACTIVE_CUSTODY/);
  assert.match(html, /B-17/);
  assert.match(html, />—</);

  const closed = renderStats();
  assert.equal(countMatches(closed, /data-detalhe-de="/), 0);
});

test("exportar: dropdown CSV/XLSX e o caminho do arquivo leva format, período e indicador", () => {
  const html = renderStats();
  assert.match(html, /Exportar CSV/);
  assert.match(html, /Exportar XLSX/);

  const csv = buildStatisticsQuery(PERIOD, "apprehended", "csv");
  const params = new URLSearchParams(csv.split("?")[1]);
  assert.ok(csv.startsWith("/patios/dashboard/summary?"));
  assert.equal(params.get("format"), "csv");
  assert.equal(params.get("startDate"), "2026-11-01");
  assert.equal(params.get("endDate"), "2026-12-10");
  assert.equal(params.get("indicator"), "apprehended");
  assert.equal(params.get("type"), "situation");
  assert.equal(new URLSearchParams(buildStatisticsQuery(PERIOD, null, "xlsx").split("?")[1]).get("format"), "xlsx");
  assert.equal(new URLSearchParams(buildStatisticsQuery(PERIOD, null, "xlsx").split("?")[1]).get("indicator"), null);

  // enquanto exporta, as duas opções ficam travadas (sem clique em dobro); sem permissão de exportar, elas somem
  const exportButtons = (markup: string) => markup.match(/<button[^>]*>(?:(?!<\/button>)[\s\S])*?Exportar (?:CSV|XLSX)<\/button>/g) ?? [];
  assert.equal(exportButtons(html).length, 2);
  assert.ok(exportButtons(html).every((button) => !/disabled=""/.test(button)));
  const busy = renderStats({ exporting: true });
  assert.equal(exportButtons(busy).filter((button) => /disabled=""/.test(button)).length, 2);
  assert.equal(exportButtons(renderStats({ onExport: undefined })).length, 0);
});

test("estados da estatística: skeleton, vazio honesto, erro com retry e acesso não permitido", () => {
  const loading = renderPainel({ summary: SUMMARY, period: PERIOD, statistics: null, statisticsLoading: true });
  assert.match(loading, /ui-skeleton/);
  assert.equal(countMatches(loading, /class="pat-kpi pat-kpi--clickable"[^>]*aria-pressed=/), 0);

  const empty = renderStats({ statistics: { ...STATISTICS, analyticalList: [] } });
  assert.match(empty, /Nenhum veículo no período/);
  assert.match(empty, /Ajuste o período ou o indicador/);

  const failed = renderPainel({ summary: SUMMARY, period: PERIOD, statistics: null, statisticsError: "Não foi possível carregar as estatísticas do período." });
  assert.match(failed, /Não foi possível carregar as estatísticas/);
  assert.equal(countMatches(failed, /Tentar de novo/), 1);

  const denied = renderStats({ denied: true });
  assert.match(denied, /Acesso não permitido/);
  assert.doesNotMatch(denied, /Estatísticas do período/);
  assert.doesNotMatch(denied, /pat-kpi--clickable/);
});

test("regressão: sem período o painel renderiza o markup de hoje; com período nenhum card fica desativado", () => {
  const todayProps = { summary: SUMMARY, loading: false, error: null, denied: false, stale: false, updatedAt: null, onReload: () => {} };
  const today = renderToString(
    <MemoryRouter>
      <PainelPatiosView {...todayProps} />
    </MemoryRouter>,
  );
  assert.equal(renderPainel({ summary: SUMMARY }), today);
  assert.match(today, /Painel gerencial/);
  assert.match(today, /Ocupação por pátio/);
  assert.doesNotMatch(today, /type="date"/);
  assert.doesNotMatch(today, /class="pat-kpi pat-kpi--clickable"[^>]*aria-pressed=/);
  assert.doesNotMatch(today, /Estatísticas do período/);
  assert.match(renderPainel(), /Sem indicadores para exibir/);

  const html = renderStats();
  assert.doesNotMatch(html, /opacity-50/);
  assert.doesNotMatch(html, /cursor-not-allowed/);
  assert.doesNotMatch(html, /<button[^>]*pat-kpi[^>]*disabled/);
  // o painel de hoje segue embaixo, inteiro
  assert.match(html, /Ocupação por pátio/);
  assert.match(html, /Processos ativos/);
});

test("gráfico: MonthSeriesChart recebe entradas e liberações por mês e a taxa de liberação no sublabel", () => {
  const points = buildStatisticsMonthPoints([
    { month: "2026-11", entries: 4, releases: 1 },
    { month: "2026-12", entries: 0, releases: 2 },
  ]);
  assert.equal(points.length, 2);
  assert.equal(points[0].key, "2026-11");
  assert.equal(points[0].label, "nov/26");
  assert.equal(points[0].a, 4);
  assert.equal(points[0].b, 1);
  assert.equal(points[0].sublabel, "25,0%");
  assert.equal(points[0].state, "ok");
  assert.match(points[0].ariaLabel, /Novembro de 2026: 4 entradas, 1 liberação/);
  // sem entradas a taxa não é fabricada (D-007)
  assert.equal(points[1].sublabel, "—");
  assert.equal(points[1].sublabelTone, "muted");
  assert.equal(points[1].label, "dez/26");

  const html = renderStats();
  assert.match(html, /class="ui-month-series ui-month-series--lines"/);
  assert.match(html, /data-mes="2026-11"/);
  assert.match(html, /data-mes="2026-12"/);
  assert.match(html, />nov\/26</);
  assert.match(html, /Entradas/);
  assert.match(html, /Liberações/);
  // contagem de veículo nunca aparece em reais no eixo
  const chartStart = html.indexOf("ui-month-series--lines");
  assert.doesNotMatch(html.slice(chartStart, html.indexOf("</svg>", chartStart)), /R\$/);
});

test("dashboard_visual_click_and_states · cartões legados e 12 meses vêm do servidor em ColumnBars", () => {
  const adapted = adaptPatiosStatistics({
    data: {
      statistics: {
        ...STATISTICS,
        legacyCards: LEGACY_STATISTICS.legacyCards,
        twelveMonthEntries: LEGACY_STATISTICS.twelveMonthEntries,
      },
    },
  });
  assert.deepEqual(Reflect.get(adapted ?? {}, "legacyCards"), LEGACY_STATISTICS.legacyCards);
  assert.deepEqual(Reflect.get(adapted ?? {}, "twelveMonthEntries"), LEGACY_STATISTICS.twelveMonthEntries);

  const html = renderStats({ statistics: LEGACY_STATISTICS });
  for (const label of ["Entradas em 12 meses", "Entradas no mês", "Em pátio", "Retirados"]) {
    assert.ok(cardButton(html, label), `o cartão legado ${label} precisa ser clicável`);
  }
  assert.match(html, /custódia ativa, em liberação ou apto a leilão/, "o cartão Em pátio diz o que conta");
  assert.match(html, /aria-label="Entradas de veículos nos últimos 12 meses"/);
  assert.equal(countMatches(html, /class="ui-column-bars__column"/), 12);
  assert.match(html, /Janeiro de 2026: 2 entradas/);
  assert.match(html, /Fevereiro de 2026: 0 entradas/);
  assert.match(html, /aria-pressed="false"/);
});

const COUNT_SCALE_POINTS = [
  { key: "2026-10", label: "out/26", sublabel: "40,0%", a: 5, b: 2, state: "ok" as const, ariaLabel: "Outubro: 5 entradas e 2 liberações" },
  { key: "2026-11", label: "nov/26", sublabel: "64,3%", a: 14, b: 9, state: "ok" as const, ariaLabel: "Novembro: 14 entradas e 9 liberações" },
  { key: "2026-12", label: "dez/26", sublabel: "40,0%", a: 5, b: 2, state: "ok" as const, ariaLabel: "Dezembro: 5 entradas e 2 liberações" },
] as const;

test("T-G1: escala count usa a metade superior e marcas inteiras", () => {
  const html = renderToString(
    <MonthSeriesChart mode="lines" points={COUNT_SCALE_POINTS} scale="count" currency="" ariaLabel="Contagem mensal" />,
  );
  const pointYs = [...html.matchAll(/<circle[^>]*\scy="([0-9.]+)"/g)].map((match) => Number(match[1]));
  assert.ok(pointYs.length > 0, "o gráfico deve renderizar os pontos das séries");
  assert.ok(Math.min(...pointYs) < 86, "o maior ponto deve ficar na metade superior da área do gráfico");
  const axisLabels = [...html.matchAll(/data-escala="">([^<]+)<\/text>/g)].map((match) => match[1]);
  assert.equal(axisLabels.length, 5);
  assert.ok(axisLabels.every((label) => !/mil|,/.test(label)), `marcas de contagem inválidas: ${axisLabels.join(" | ")}`);
});

test("T-G2: escala padrão preserva o piso monetário de mil", () => {
  const html = renderToString(<MonthSeriesChart mode="lines" points={COUNT_SCALE_POINTS} currency="" ariaLabel="Escala monetária padrão" />);
  assert.match(html, /data-escala="">\s*1,0 mil<\/text>/);
});

test("T-G3: painel usa escala count no gráfico mensal", () => {
  const html = renderStats({
    statistics: {
      ...STATISTICS,
      monthlySeries: [
        { month: "2026-10", entries: 5, releases: 2 },
        { month: "2026-11", entries: 14, releases: 9 },
        { month: "2026-12", entries: 5, releases: 2 },
      ],
    },
  });
  const chartStart = html.indexOf("ui-month-series--lines");
  const chartHtml = html.slice(chartStart, html.indexOf("</svg>", chartStart));
  assert.ok(chartStart >= 0, "o painel deve renderizar o gráfico mensal");
  assert.doesNotMatch(chartHtml, /mil|data-escala="">[^<]*,/);
});

test("Pendências Financeiras: card ativo com dica da união, zero honesto e filtro da união", () => {
  const html = renderStats();
  const card = cardButton(html, "Pendências Financeiras");
  assert.ok(card, "o card Pendências Financeiras tem de ser botão");
  assert.match(card ?? "", /aria-pressed="false"/);
  assert.match(card ?? "", /financiamento ou gravame, ou com débito em aberto/);
  assert.match(html, /Veículos com financiamento ou gravame, ou com débito em aberto, no fim do período\./);
  assert.match(html, /<div class="pat-kpi__value">3<\/div>/);
  assert.match(html, /75,00% dos apreendidos/);

  assert.equal(toggleIndicatorFilter(null, "financial_pending"), "financial_pending");
  const pressed = renderStats({ activeIndicator: "financial_pending" });
  assert.match(cardButton(pressed, "Pendências Financeiras") ?? "", /aria-pressed="true"/);
  assert.match(pressed, /class="pat-filtro-chip"[^>]*><span>Filtro: Pendências Financeiras/);

  const zero = renderStats({
    statistics: {
      ...STATISTICS,
      indicators: STATISTICS.indicators.map((indicator) => ({ ...indicator, count: 0, percent: null })),
      analyticalList: [],
    },
  });
  const zeroCard = cardButton(zero, "Pendências Financeiras");
  assert.ok(zeroCard, "com zero o card continua botão, sem disabled");
  assert.doesNotMatch(zeroCard ?? "", /disabled/);
  assert.match(zero, /<div class="pat-kpi__value">0<\/div>/);
  assert.match(zero, /<div class="pat-kpi__hint">—<\/div>/);
});

// N-951-1 (conferência do PR #951): o servidor recusa `type` com janela > 366 dias (400 `period_window_exceeded`,
// `parsePatiosStatisticsQuery`) e a tela aceita qualquer período até hoje. A query só manda `type=situation` quando a
// janela cabe em 366 dias; período maior volta ao pedido da main (sem `type`), que o servidor aceita, no painel e no CSV.
test("N-951-1: período maior que 366 dias não manda type (o servidor recusaria com 400)", () => {
  const long = { startDate: "2025-01-01", endDate: "2026-12-18" };
  for (const query of [buildStatisticsQuery(long), buildStatisticsQuery(long, "apprehended", "csv")]) {
    const params = new URLSearchParams(query.split("?")[1]);
    assert.equal(params.get("type"), null, query);
    assert.equal(params.get("startDate"), "2025-01-01");
    assert.equal(params.get("endDate"), "2026-12-18");
  }
  // borda: 366 dias ainda manda type; 367 não
  assert.equal(new URLSearchParams(buildStatisticsQuery({ startDate: "2025-01-01", endDate: "2026-01-02" }).split("?")[1]).get("type"), "situation");
  assert.equal(new URLSearchParams(buildStatisticsQuery({ startDate: "2025-01-01", endDate: "2026-01-03" }).split("?")[1]).get("type"), null);
});

// N-951-2 (conferência do PR #951): para onde leva o clique nos 4 cartões do legado e nas 12 colunas de entradas.
test("N-951-2: clique nos cartões e nas colunas leva à lista de processos com o filtro certo", () => {
  const now = new Date(2026, 11, 18, 10, 0);
  const months = [{ month: "2026-01" }, { month: "2026-06" }, { month: "2026-12" }];
  assert.equal(legacyCardProcessPath("inYard", months, now), "/patios/processos?fila=em-patio&origem=painel");
  assert.equal(legacyCardProcessPath("retired", months, now), "/patios/processos?fila=liberados&origem=painel");
  assert.equal(
    legacyCardProcessPath("totalEntries12m", months, now),
    "/patios/processos?origem=painel&periodo_de=2026-01-01&periodo_ate=2026-12-18&periodo_campo=entrada",
  );
  assert.equal(
    legacyCardProcessPath("currentMonthEntries", months, now),
    "/patios/processos?origem=painel&periodo_de=2026-12-01&periodo_ate=2026-12-18&periodo_campo=entrada",
  );
  // sem série de 12 meses, os cartões de entradas não navegam (nada fabricado)
  assert.equal(legacyCardProcessPath("totalEntries12m", [], now), null);
  assert.equal(legacyCardProcessPath("currentMonthEntries", [], now), null);
  // coluna de um mês fechado vai até o último dia; a do mês corrente, até hoje
  assert.equal(entryMonthProcessPath("2026-02", now), "/patios/processos?origem=painel&periodo_de=2026-02-01&periodo_ate=2026-02-28&periodo_campo=entrada");
  assert.equal(entryMonthProcessPath("2026-12", now), "/patios/processos?origem=painel&periodo_de=2026-12-01&periodo_ate=2026-12-18&periodo_campo=entrada");
});
