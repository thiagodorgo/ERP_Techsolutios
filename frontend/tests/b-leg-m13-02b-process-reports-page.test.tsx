import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { ProcessReportPrint, MOVEMENT_PRINT_HEADERS, REMOVAL_PRINT_HEADERS } from "../src/modules/process-reports/components/ProcessReportPrint";
import { adaptProcessMovements } from "../src/modules/process-reports/process-reports.adapter";
import { FiltersButton, ProcessMovementsContent } from "../src/modules/process-reports/pages/ProcessMovementsPage";
import { RemovalsContent } from "../src/modules/process-reports/pages/RemovalsPage";
import { buildProcessMovementsPath, canExportProcessReport } from "../src/modules/process-reports/process-reports.service";
import type { ProcessMovementsReport, RemovalsReport } from "../src/modules/process-reports/process-reports.types";
import { MVP_NAV_PATHS, buildSidebarNav, canAccessProcessReport, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";

const movements: ProcessMovementsReport = adaptProcessMovements({
  items: [{ id: "p-1", plate: "ABC1D23", brand: "Fiat", model: "Uno", drv: "DRV-1", ownerName: "Proprietário", status: "Em pátio", yardName: "Pátio A", enteredAt: "2026-12-01", exitedAt: null, vehicleTypeName: "Automóvel", sectorName: "Setor A", uopName: "UOP A", authorityName: "Delegacia A", origin: "PRF", entriesInPeriod: 2 }],
  pagination: { limit: 50, offset: 0, total: 1 },
  groups: { entered: 11, exited: 7, still_in_yard: 4, auction_exit: 2 },
  byVehicleType: [{ vehicleTypeId: "vt-1", name: "Automóvel", quantity: 4 }],
  totalVehicles: 24,
});
const removals: RemovalsReport = {
  items: [{ ...movements.items[0], driverName: "Condutor", uopName: "UOP A" }],
  pagination: { limit: 50, offset: 0, total: 1 },
  totalVehicles: 1,
};

test("Filtrar usa a mesma dimensão de letra dos botões pequenos", () => {
  const html = renderToString(<FiltersButton open={false} />);
  assert.match(html, /font-size:var\(--text-sm\)/);
});

test("T-02b-P1 menu, rota e esconde-fino pelo mesmo predicado", async () => {
  assert.equal(canAccessProcessReport(["reports:read", "screen:reports.processMovements"], "movements"), true);
  assert.equal(canAccessProcessReport(["reports:yard_in_out", "screen:reports.processMovements"], "movements"), true);
  assert.equal(canAccessProcessReport(["reports:read"], "movements"), false);
  assert.equal(canAccessProcessReport(["screen:reports.processMovements"], "movements"), false);
  const menu = [{ path: "/relatorios/entradas-saidas", status: "implemented" }, { path: "/relatorios/remocoes", status: "implemented" }];
  const hidden = computeHiddenNavPaths(menu, menu.map((item) => item.path), ["reports:read", "screen:reports.processMovements"]);
  assert.equal(hidden.has("/relatorios/entradas-saidas"), false);
  assert.equal(hidden.has("/relatorios/remocoes"), true);
  assert.equal(MVP_NAV_PATHS.has("/relatorios/entradas-saidas"), true);
  assert.equal(MVP_NAV_PATHS.has("/relatorios/remocoes"), true);
  for (const role of ["tenant_admin", "manager", "field_dispatcher"]) {
    const labels = buildSidebarNav([role]).map((group) => group.label);
    assert.equal(labels.indexOf("RELATÓRIOS"), labels.indexOf("PÁTIOS") + 1, role);
  }
  const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/relatorios\/entradas-saidas"[\s\S]*?PermissionGuard permissions=\{\["reports:read", "reports:yard_in_out"\]\}>[\s\S]*?<PermissionGuard permissions=\{\["screen:reports\.processMovements"\]\}>/);
  assert.match(app, /path="\/relatorios\/remocoes"\s+element=\{\s*<GovernedMenuRouteGuard path="\/relatorios\/remocoes">\s*<FinancialSharedReadRoute screen="removals"><RemovalsPage \/><\/FinancialSharedReadRoute>\s*<\/GovernedMenuRouteGuard>\s*\}/);
  assert.match(app, /screen === "removals" && canAccessProcessReport\(permissions, "removals"\)\) return children/);
  const removalsScreen = "screen:reports.removals";
  for (const permission of ["reports:read", "reports:yard_removals"]) {
    assert.equal(canAccessProcessReport([permission, removalsScreen], "removals"), true);
    assert.equal(canAccessProcessReport([permission], "removals"), false);
  }
  assert.equal(canAccessProcessReport([removalsScreen], "removals"), false);
});

test("T-02b-P2 filtros e números só do servidor", () => {
  assert.equal(buildProcessMovementsPath({ group: "still_in_yard", dateType: "entry", limit: 50, offset: 0 }), "/reports/process-movements?group=still_in_yard&limit=50&offset=0");
  assert.equal(buildProcessMovementsPath({ from: "2026-12-01", to: "2026-12-15", dateType: "entry", limit: 50, offset: 0 }), "/reports/process-movements?from=2026-12-01&to=2026-12-15&date_type=entry&limit=50&offset=0");
  const html = renderMovements("ready", ["reports:read"], "still_in_yard", "vt-1", "p-1");
  for (const value of ["11", "7", "4", "2"]) assert.match(html, new RegExp(`>${value}<`));
  assert.match(html, /4 · —/);
  assert.doesNotMatch(html, />100%</);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /Limpar filtro/);
  assert.doesNotMatch(html, /Abrir o dossiê do processo/);
  const withDossier = renderMovements("ready", ["reports:read", "impound:read"], "still_in_yard", "vt-1", "p-1");
  assert.match(withDossier, /Abrir o dossiê do processo/);
});

test("T-02b-P3 impressão no molde do sistema antigo", async () => {
  const source = await readFile(new URL("../../src/modules/reports/report.process.export.ts", import.meta.url), "utf8");
  const movementMatch = source.match(/export const MOVEMENT_HEADERS = \[([^\]]*)\] as const;/);
  const removalMatch = source.match(/export const REMOVAL_HEADERS: readonly string\[\] = \[\.\.\.MOVEMENT_HEADERS\.slice\(0, (\d+)\), ((?:"[^"]+", )+)\.\.\.MOVEMENT_HEADERS\.slice\((\d+)\)\];/);
  assert.ok(movementMatch && removalMatch, "forma de REMOVAL_HEADERS/MOVEMENT_HEADERS mudou no servidor: atualize T-ULT-07");
  const movement = [...movementMatch[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const middle = [...removalMatch[2].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const removal = [...movement.slice(0, Number(removalMatch[1])), ...middle, ...movement.slice(Number(removalMatch[3]))];
  assert.deepEqual([...MOVEMENT_PRINT_HEADERS], movement);
  assert.deepEqual([...REMOVAL_PRINT_HEADERS], removal);
  assert.deepEqual(removal, ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Condutor/Responsável", "UOP", "Pátio", "Entrada", "Saída"]);
  const html = renderToString(<ProcessReportPrint kind="movements" title="Entradas e saídas" rows={movements.items} byVehicleType={movements.byVehicleType} totalVehicles={movements.totalVehicles} />);
  for (const label of ["Tipo de Veículo", "Quant.", "%", "Total de Veículos"]) assert.match(html, new RegExp(label));
});

test("T-02b-P4 estados obrigatórios e exportação só com permissão", () => {
  for (const status of ["loading", "empty", "error", "forbidden"] as const) {
    const movementHtml = renderMovements(status, []);
    const removalHtml = renderRemovals(status, []);
    assert.match(movementHtml + removalHtml, status === "loading" ? /pat-skel/ : status === "empty" ? /Nenhum veículo com estes filtros/ : status === "error" ? /Tentar novamente/ : /Acesso não permitido/);
    if (status === "forbidden") {
      assert.match(movementHtml, /data-state="forbidden"[\s\S]*?Acesso não permitido/);
      assert.match(removalHtml, /data-state="forbidden"[\s\S]*?Acesso não permitido/);
    }
  }
  assert.match(renderMovements("ready", ["reports:read"], null, null, null, true), /Dados desatualizados/);
  assert.equal(canExportProcessReport([]), false);
  assert.doesNotMatch(renderMovements("ready", []), /Exportar/);
  assert.equal(canExportProcessReport(["reports:export"]), true);
  // A rota de exportação cobra as duas chaves; o papel leva o mesmo conjunto que o arquivo (G-02).
  assert.match(renderMovements("ready", ["reports:read", "reports:export"]), /Exportar[\s\S]*Imprimir no molde/);
  for (const only of [["reports:read"], ["reports:export"], ["reports:yard_in_out"], ["reports:yard_in_out", "reports:export"]]) assert.doesNotMatch(renderMovements("ready", only), /Exportar|Imprimir no molde/, only.join("+"));
});

function renderMovements(status: "loading" | "ready" | "empty" | "error" | "forbidden", permissions: string[], activeGroup: string | null = null, vehicleTypeId: string | null = null, expandedId: string | null = null, stale = false): string {
  return renderToString(<MemoryRouter><ProcessMovementsContent status={status} data={movements} stale={stale} permissions={permissions} activeGroup={activeGroup} selectedVehicleTypeId={vehicleTypeId} expandedId={expandedId} onGroup={() => undefined} onVehicleType={() => undefined} onExpand={() => undefined} onRetry={() => undefined} onPage={() => undefined} onExport={() => undefined} onPrint={() => undefined} period={PERIOD} /></MemoryRouter>);
}

function renderRemovals(status: "loading" | "ready" | "empty" | "error" | "forbidden", permissions: string[]): string {
  return renderToString(<MemoryRouter><RemovalsContent status={status} data={removals} stale={false} permissions={permissions} expandedId={null} onExpand={() => undefined} onRetry={() => undefined} onPage={() => undefined} onExport={() => undefined} onPrint={() => undefined} period={{ ...PERIOD, dateType: "entry" }} /></MemoryRouter>);
}

// ── Conserto do PR #1035 (fix1035-claude-1035): achados M1–M3 e S1–S2 do julgador j1035a-claude-1005 ──
// Cada teste nasce VERMELHO no head adf551c96. Os módulos entram por import dinâmico para que a falta de uma
// função derrube só o teste dela, não o arquivo.
const service = () => import("../src/modules/process-reports/process-reports.service") as Promise<Record<string, unknown>>;
const PERIOD = { preset: "30d", from: "2026-11-22", to: "2026-12-21", dateType: "auto" };

test("T-FIX-M1 Exportar ligado ao servidor: 202 da fila lido do envelope, erro visível e nenhuma página com Exportar morto", async () => {
  const mod = await service();
  assert.equal(typeof mod.readExportJobId, "function", "falta readExportJobId no service");
  const read = mod.readExportJobId as (input: unknown) => string | null;
  assert.equal(read({ data: { status: "queued", export_job_id: "job-1" } }), "job-1");
  assert.equal(read({ data: { status: "queued" } }), null);
  for (const page of ["ProcessMovementsPage", "RemovalsPage"]) {
    const source = await readFile(new URL(`../src/modules/process-reports/pages/${page}.tsx`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /onExport=\{\(\) => undefined\}/, `${page}: Exportar não faz nada`);
    assert.match(source, /downloadProcessReport|runExport/, `${page}: Exportar não chama o servidor`);
  }
  const html = renderToString(<MemoryRouter><ProcessMovementsContent {...movementProps("ready", ["reports:read", "reports:export"])} exportState={{ busy: false, error: "Não foi possível gerar o arquivo." }} /></MemoryRouter>);
  assert.match(html, /role="alert"[^>]*>[\s\S]*?Não foi possível gerar o arquivo\./);
});

test("T-FIX-M2 período no cabeçalho e Filtrar abre o card com data considerada, início e fim", async () => {
  const mod = await service();
  assert.equal(typeof mod.periodRange, "function", "falta periodRange no service");
  const range = mod.periodRange as (preset: string, today: string) => { from: string; to: string };
  assert.deepEqual(range("30d", "2026-12-21"), { from: "2026-11-22", to: "2026-12-21" });
  assert.deepEqual(range("7d", "2026-12-21"), { from: "2026-12-15", to: "2026-12-21" });
  assert.deepEqual(range("month", "2026-12-21"), { from: "2026-12-01", to: "2026-12-21" });
  assert.deepEqual(range("lastMonth", "2026-01-10"), { from: "2025-12-01", to: "2025-12-31" });
  const closed = renderToString(<MemoryRouter><ProcessMovementsContent {...movementProps("ready", ["reports:read"])} /></MemoryRouter>);
  assert.match(closed, /aria-label="Período"/, "sem seletor de período no cabeçalho");
  assert.match(closed, /aria-expanded="false" aria-controls="rel-filtros"/, "Filtrar precisa abrir e fechar o card");
  const open = renderToString(<MemoryRouter><ProcessMovementsContent {...movementProps("ready", ["reports:read"])} filtersOpen /></MemoryRouter>);
  assert.equal((open.match(/type="date"/g) ?? []).length, 2, "o card precisa de início e fim");
  assert.match(open, /Data considerada/);
  assert.match(open, /Automático pela situação/);
  const removalsOpen = renderToString(<MemoryRouter><RemovalsContent {...removalProps("ready", ["reports:read"])} filtersOpen /></MemoryRouter>);
  assert.equal((removalsOpen.match(/type="date"/g) ?? []).length, 2);
  const page = await readFile(new URL("../src/modules/process-reports/pages/ProcessMovementsPage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /dateType: "entry", limit/, "data fixa em entrada, sem período");
});

test("T-FIX-M3 impressão isolada do sistema e do conjunto filtrado inteiro", async () => {
  const html = renderToString(<MemoryRouter><ProcessMovementsContent {...movementProps("ready", ["reports:read"])} /></MemoryRouter>);
  assert.doesNotMatch(html, /Prévia de impressão/, "o documento de impressão não pode aparecer na tela");
  const removalHtml = renderToString(<MemoryRouter><RemovalsContent {...removalProps("ready", ["reports:read"])} /></MemoryRouter>);
  assert.doesNotMatch(removalHtml, /Prévia de impressão/);
  const mod = await service();
  assert.equal(typeof mod.collectReportPages, "function", "falta collectReportPages no service");
  const collect = mod.collectReportPages as (load: (offset: number, limit: number) => Promise<{ items: { id: string }[]; total: number }>) => Promise<{ id: string }[]>;
  const calls: string[] = [];
  const rows = await collect(async (offset, limit) => { calls.push(`${offset}/${limit}`); const n = Math.max(0, Math.min(limit, 450 - offset)); return { items: Array.from({ length: n }, (_, i) => ({ id: `r-${offset + i}` })), total: 450 }; });
  assert.deepEqual(calls, ["0/200", "200/200", "400/200"]);
  assert.equal(rows.length, 450);
  const print = await readFile(new URL("../src/modules/process-reports/components/ProcessReportPrint.tsx", import.meta.url), "utf8");
  assert.match(print, /createPortal/, "o documento precisa sair do shell (portal no body)");
  assert.match(print, /dossie-printing/, "a impressão precisa esconder o app inteiro (classe do padrão do dossiê)");
});

test("T-FIX-S1 chip de filtro com bloco ativo, que sai com um clique", () => {
  const html = renderToString(<MemoryRouter><ProcessMovementsContent {...movementProps("ready", ["reports:read"])} activeGroup="still_in_yard" /></MemoryRouter>);
  assert.match(html, /data-filtro-ativo[\s\S]*?Continuam no pátio no período/);
  assert.match(html, /aria-label="Limpar filtro"/);
});

test("T-FIX-S2 faixa de dados desatualizados nunca junto do erro ou do acesso não permitido", () => {
  for (const status of ["error", "forbidden"] as const) {
    const movement = renderToString(<MemoryRouter><ProcessMovementsContent {...movementProps(status, ["reports:read"])} stale /></MemoryRouter>);
    const removal = renderToString(<MemoryRouter><RemovalsContent {...removalProps(status, ["reports:read"])} stale /></MemoryRouter>);
    assert.doesNotMatch(movement, /Dados desatualizados/, `entradas e saídas: ${status}`);
    assert.doesNotMatch(removal, /Dados desatualizados/, `remoções: ${status}`);
  }
});

function movementProps(status: "loading" | "ready" | "empty" | "error" | "forbidden", permissions: string[]) {
  return { status, data: movements, stale: false, permissions, activeGroup: null, selectedVehicleTypeId: null, expandedId: null, onGroup: () => undefined, onVehicleType: () => undefined, onExpand: () => undefined, onRetry: () => undefined, onPage: () => undefined, onExport: () => undefined, onPrint: () => undefined, period: PERIOD } as React.ComponentProps<typeof ProcessMovementsContent>;
}
function removalProps(status: "loading" | "ready" | "empty" | "error" | "forbidden", permissions: string[]) {
  return { status, data: removals, stale: false, permissions, expandedId: null, onExpand: () => undefined, onRetry: () => undefined, onPage: () => undefined, onExport: () => undefined, onPrint: () => undefined, period: { ...PERIOD, dateType: "entry" } } as React.ComponentProps<typeof RemovalsContent>;
}

test("P-BOTOES-ENTRADAS-SAIDAS: ações usam o mesmo tamanho pequeno", () => {
  const html = renderMovements("ready", ["reports:read", "reports:export"], null, null, null);
  const buttons = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0]);
  for (const label of ["Exportar", "Imprimir"]) {
    const button = buttons.find((item) => item.includes(label));
    assert.ok(button, label);
    assert.match(button, /ui-button--sm/, label);
  }
});
