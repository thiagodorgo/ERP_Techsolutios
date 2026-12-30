import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { AuthProvider } from "../src/providers/AuthProvider";
import { TenantProvider } from "../src/providers/TenantProvider";
import { PermissionProvider } from "../src/providers/PermissionProvider";
import { AuditTenantPage } from "../src/modules/audit/pages/AuditTenantPage";

import { FinancialAdjustmentsPrint } from "../src/modules/audit/components/FinancialAdjustmentsPrint";
import { FinancialAdjustmentsView, type FinancialAdjustmentsViewProps } from "../src/modules/audit/components/FinancialAdjustmentsPanel";
import {
  adaptFinancialPage,
  buildFinancialPath,
  collectFinancialAdjustments,
  describePeriod,
  groupByCollaborator,
  type FetchFinancialPage,
  type FinancialAdjustment,
} from "../src/modules/audit/financial-adjustments";

const ANA = "0d130700-0000-4000-8000-00000000000a";
const BRUNO = "0d130700-0000-4000-8000-00000000000b";

function row(id: string, actorId: string, actorLabel: string, occurredAt: string, description = "Exclusão de lançamento financeiro"): FinancialAdjustment {
  return { id, actorId, actorLabel, occurredAt, description };
}

const ROWS = [
  row("e3", BRUNO, "Bruno Lima", "2026-12-20T15:00:00.000Z", "Estorno de lançamento financeiro"),
  row("e2", ANA, "Ana Souza", "2026-12-19T02:30:00.000Z", "Cancelamento de título financeiro"),
  row("e1", ANA, "Ana Souza", "2026-12-18T13:05:00.000Z"),
];

const html = (node: React.ReactElement) => renderToString(node).replace(/<!-- -->/g, "");

test("visão financeira exige audit.read na página de auditoria", () => {
  const previousWindow = globalThis.window;
  try {
    function renderPage(permissions: string[]) {
      const session = JSON.stringify({ user: { permissions, roles: [] } });
      globalThis.window = { localStorage: { getItem: (key: string) => key === "erp-techsolutions.auth-session" ? session : null } } as unknown as Window & typeof globalThis;
      return html(<MemoryRouter><AuthProvider><TenantProvider><PermissionProvider><AuditTenantPage /></PermissionProvider></TenantProvider></AuthProvider></MemoryRouter>);
    }
    assert.doesNotMatch(renderPage(["audit:read"]), /Exclusões, estornos e cancelamentos/);
    assert.doesNotMatch(renderPage(["platform:tenants:read"]), /Exclusões, estornos e cancelamentos/);
    assert.match(renderPage(["audit.read"]), /Exclusões, estornos e cancelamentos/);
    assert.match(renderPage(["platform:tenants:read", "audit.read"]), /Exclusões, estornos e cancelamentos/);
    const authorizedPage = renderPage(["audit.read"]);
    assert.match(authorizedPage, /aria-expanded="false" aria-controls="audit-filtros"/);
    assert.doesNotMatch(authorizedPage, /id="audit-filtros"/);
  } finally {
    globalThis.window = previousWindow;
  }
});

function pages(list: ReadonlyArray<{ rows: readonly FinancialAdjustment[]; total: number | null; nextOffset: number | null }>): { fetch: FetchFinancialPage; offsets: number[] } {
  const offsets: number[] = [];
  return {
    offsets,
    fetch: async (offset) => {
      offsets.push(offset);
      return list[offsets.length - 1];
    },
  };
}

test("soma duas páginas do filtro antes de imprimir", async () => {
  const { fetch, offsets } = pages([
    { rows: ROWS.slice(0, 2), total: 3, nextOffset: 200 },
    { rows: ROWS.slice(2), total: 3, nextOffset: null },
  ]);
  const result = await collectFinancialAdjustments(fetch);
  assert.deepEqual(offsets, [0, 200]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.ok && result.rows.map((item) => item.id), ["e3", "e2", "e1"]);
});

test("não imprime com contagem divergente, página faltando, falha ou filtro vazio", async () => {
  const cases: FetchFinancialPage[] = [
    // o total mudou entre as páginas
    pages([{ rows: ROWS.slice(0, 2), total: 3, nextOffset: 200 }, { rows: ROWS.slice(2), total: 4, nextOffset: null }]).fetch,
    // acabou antes de chegar ao total
    pages([{ rows: ROWS.slice(0, 2), total: 3, nextOffset: null }]).fetch,
    // registro repetido entre páginas (um ficou de fora)
    pages([{ rows: ROWS.slice(0, 2), total: 3, nextOffset: 200 }, { rows: ROWS.slice(1, 2), total: 3, nextOffset: null }]).fetch,
    // servidor sem contagem
    pages([{ rows: ROWS, total: null, nextOffset: null }]).fetch,
    // segunda página falha
    async (offset) => {
      if (offset > 0) throw new Error("rede");
      return { rows: ROWS.slice(0, 2), total: 3, nextOffset: 200 };
    },
    pages([{ rows: [], total: 0, nextOffset: null }]).fetch,
  ];
  for (const [index, fetch] of cases.entries()) {
    const result = await collectFinancialAdjustments(fetch);
    assert.equal(result.ok, false, `caso ${index}`);
    assert.ok(!result.ok && result.reason.length > 0);
  }
});

test("folha agrupada por colaborador, com data e hora de Brasília e contagens", () => {
  const groups = groupByCollaborator([...ROWS, row("x", "u1", "Usuário", "2026-12-01T10:00:00.000Z"), row("y", "u2", "Usuário", "2026-12-02T10:00:00.000Z")]);
  assert.deepEqual(groups.map((group) => [group.name, group.rows.map((item) => item.id)]), [
    ["Ana Souza", ["e1", "e2"]],
    ["Bruno Lima", ["e3"]],
    ["Usuário (1)", ["x"]],
    ["Usuário (2)", ["y"]],
  ]);

  const sheet = html(<FinancialAdjustmentsPrint organizationName="Pátio Modelo" from="2026-12-01" to="2026-12-27" collaborator={null} rows={ROWS} />);
  for (const piece of [
    "Pátio Modelo", "Relatório de exclusões, estornos e cancelamentos", "Período: de 01/12/2026 a 27/12/2026 · Colaborador: todos",
    "Colaborador: Ana Souza", "Colaborador: Bruno Lima", "18/12/2026", "10:05", "Total do colaborador: 2 registros", "Total do colaborador: 1 registro", "Total geral</strong>: 3 registros",
  ]) assert.ok(sheet.includes(piece), piece);
  assert.ok(sheet.indexOf("Ana Souza") < sheet.indexOf("Bruno Lima"));
  assert.ok(sheet.includes("23:30"), "02:30 UTC do dia 19 é 23:30 do dia 18 em Brasília");
  for (const technical of [ANA, BRUNO, "financial_", "e1", "tenant"]) assert.equal(sheet.includes(technical), false, technical);
  assert.equal(describePeriod("", ""), "todo o período registrado");
  assert.equal(describePeriod("2026-12-01", ""), "a partir de 01/12/2026");
});

test("o pedido leva a família financeira, o dia de Brasília e a página; o metadado não passa", () => {
  const url = new URL(buildFinancialPath({ actorId: ANA, from: "2026-12-01", to: "2026-12-27" }, 200, 200), "http://local");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    eventClass: "financial_adjustment", actorId: ANA, from: "2026-12-01T00:00:00.000-03:00", to: "2026-12-27T23:59:59.999-03:00", limit: "200", offset: "200",
  });
  const page = adaptFinancialPage({ data: [{ ...ROWS[0], metadata: { valor: 9 }, tenant_id: "t" }, { id: "sem-data" }], total: 2 });
  assert.deepEqual(page.rows, [ROWS[0]]);
  assert.equal(page.total, 2);
});

test("sem permissão não há botão de imprimir; com permissão há", async () => {
  const noop = () => undefined;
  const props: FinancialAdjustmentsViewProps = {
    status: "ready", rows: ROWS, total: 3, hasMore: false, canPrint: true, printBusy: false, printError: null, filtered: false,
    onPrint: noop, onLoadMore: noop, onRetry: noop, onFilterActor: noop,
  };
  assert.match(html(<FinancialAdjustmentsView {...props} />), />Imprimir<\/button>/);
  // linha do padrão do sistema: uma por registro, abre o detalhe, sem botão na linha
  assert.equal(html(<FinancialAdjustmentsView {...props} />).match(/<tr class="pat-ab-row" tabindex="0" aria-expanded="false"/gi)?.length, 3);
  assert.doesNotMatch(html(<FinancialAdjustmentsView {...props} canPrint={false} />), /Imprimir/);
  const forbidden = html(<FinancialAdjustmentsView {...props} status="forbidden" rows={[]} total={0} />);
  assert.ok(forbidden.includes("Acesso não permitido"));
  assert.doesNotMatch(forbidden, /<button[^>]*>.*Imprimir<\/button>/);

  const page = await readFile(new URL("../src/modules/audit/pages/AuditTenantPage.tsx", import.meta.url), "utf8");
  assert.match(page, /const canPrint = permissions\.includes\("audit\.read"\);/);
  assert.match(page, /canPrint=\{canPrint\}/);
});
