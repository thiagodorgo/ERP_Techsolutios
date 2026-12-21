import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { ProcessReportPrint, MOVEMENT_PRINT_HEADERS, REMOVAL_PRINT_HEADERS } from "../src/modules/process-reports/components/ProcessReportPrint";
import { adaptProcessMovements } from "../src/modules/process-reports/process-reports.adapter";
import { ProcessMovementsContent } from "../src/modules/process-reports/pages/ProcessMovementsPage";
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
  assert.match(app, /path="\/relatorios\/remocoes"[\s\S]*?PermissionGuard permissions=\{\["reports:read", "reports:yard_removals"\]\}>[\s\S]*?<PermissionGuard permissions=\{\["screen:reports\.removals"\]\}>/);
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
  assert.match(html, /Abrir o dossiê do processo/);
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
  assert.match(renderMovements("ready", ["reports:export"]), /Exportar/);
});

function renderMovements(status: "loading" | "ready" | "empty" | "error" | "forbidden", permissions: string[], activeGroup: string | null = null, vehicleTypeId: string | null = null, expandedId: string | null = null, stale = false): string {
  return renderToString(<MemoryRouter><ProcessMovementsContent status={status} data={movements} stale={stale} permissions={permissions} activeGroup={activeGroup} selectedVehicleTypeId={vehicleTypeId} expandedId={expandedId} onGroup={() => undefined} onVehicleType={() => undefined} onExpand={() => undefined} onRetry={() => undefined} onPage={() => undefined} onExport={() => undefined} onPrint={() => undefined} /></MemoryRouter>);
}

function renderRemovals(status: "loading" | "ready" | "empty" | "error" | "forbidden", permissions: string[]): string {
  return renderToString(<MemoryRouter><RemovalsContent status={status} data={removals} stale={false} permissions={permissions} expandedId={null} onExpand={() => undefined} onRetry={() => undefined} onPage={() => undefined} onExport={() => undefined} onPrint={() => undefined} /></MemoryRouter>);
}
