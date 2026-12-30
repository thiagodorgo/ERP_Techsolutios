import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { DenseTable } from "../src/components/dense-list";
import { buildReleaseQueueColumns, ReleaseQueueDetail, ReleaseQueueRows } from "../src/modules/patios/release/release-queue.columns";
import { releaseQueueQuery } from "../src/modules/patios/release/release-queue-output.service";
import type { ProcessListItem } from "../src/modules/patios/processes/processes.types";

function installBrowserTestGlobals() {
  const storage = new Map<string, string>();
  const listeners = new Map<string, Set<EventListener>>();

  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  };
  const windowStub = {
    localStorage,
    addEventListener: (event: string, listener: EventListener) => {
      const eventListeners = listeners.get(event) ?? new Set<EventListener>();
      eventListeners.add(listener);
      listeners.set(event, eventListeners);
    },
    removeEventListener: (event: string, listener: EventListener) => {
      listeners.get(event)?.delete(listener);
    },
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach((listener) => listener(event));
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, "window", { configurable: true, value: windowStub });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { getElementById: () => null, createElement: () => ({ click() {}, set href(_v: string) {}, set download(_v: string) {} }) },
  });

  return { clear: () => storage.clear(), localStorage };
}

const browser = installBrowserTestGlobals();

const TENANT_ID = "ten-industrial-01";
const BRANCH_ID = "fil-sp-01";

const RELEASE_ROW = {
  id: "processo-liberacao-01",
  vehiclePlate: "ABC1D23",
  vehicleChassis: "9BWZZZ377VT004251",
  vehicleBrand: "Volkswagen",
  vehicleModel: "Gol",
  vehicleColor: "Prata",
  ownerDisplayName: "P••••• S••••••",
  removalDocumentNumber: "REM-0042",
  sealNumber: "LAC-77",
  restrictionAlerts: [{ type: "JUDICIAL", typeLabel: "Judicial", reason: "Restrição sintética" }],
  financialInstitutionId: null,
  financialInstitutionName: null,
  vehicleUnidentified: false,
  yardId: "yard-01",
  profileId: "authority-01",
  status: "RELEASE_IN_PROGRESS",
  statusLabel: "Liberação em andamento",
  enteredAt: "2026-12-19T12:00:00.000Z",
  frozenAt: null,
  originAuthority: "Autoridade Municipal",
  custodySeqHead: 1,
  createdAt: "2026-12-19T12:00:00.000Z",
} as unknown as ProcessListItem;

function seedContext(permissions: readonly string[], enabledModules: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: BRANCH_ID,
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules,
      scope: "branch",
    }),
  );
}

async function renderLiberacoes(
  permissions: readonly string[],
  { enabledModules = ["dashboard", "work-orders", "patios"], email = "gestor.web@techsolutions.example" }: {
    enabledModules?: readonly string[];
    email?: string;
  } = {},
): Promise<string> {
  process.env.VITE_USE_MOCKS = "true";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { LiberacoesPage } = await import("../src/modules/patios/release/pages/LiberacoesPage");

  setStoredSessionPermissions(mockSessionForEmail(email), permissions);
  seedContext(permissions, enabledModules);

  return renderToString(
    <MemoryRouter initialEntries={["/patios/liberacoes"]}>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <LiberacoesPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

test("liberações: cabeçalho, toggle de elegíveis e busca apenas na barra lateral", async () => {
  const html = await renderLiberacoes(["impound:read"]);
  assert.match(html, /Liberações/);
  assert.match(html, /Restituições e saídas para reparo em andamento/);
  assert.doesNotMatch(html, /type="search"|Buscar por placa ou autoridade/);
  assert.match(html, /Incluir processos elegíveis \(custódia ativa\)/);
});

test("liberações: estado vazio honesto (D-007) — modo mock não fabrica liberações", async () => {
  const html = await renderLiberacoes(["impound:read"]);
  assert.match(html, /Nenhuma liberação em andamento/);
  // D-007: nunca fabrica linhas de liberação.
  assert.doesNotMatch(html, /ABC-?1234|proc-1|rel-1/);
});

test("liberações: white-label — nunca 'tenant' nem 'polícia'; §allowlist não vaza tenant_id/branchId", async () => {
  const html = await renderLiberacoes(["impound:read"]);
  assert.doesNotMatch(html, /\btenant\b/i);
  assert.doesNotMatch(html, /pol[íi]cia/i);
  assert.doesNotMatch(html, new RegExp(TENANT_ID));
  assert.doesNotMatch(html, new RegExp(BRANCH_ID));
});

test("liberações: colunas operacionais do legado mostram os dados da linha na ordem definida", () => {
  const yards = new Map([["yard-01", "Pátio Centro"]]);
  const columns = buildReleaseQueueColumns(yards);
  const html = renderToString(
    <MemoryRouter>
      <DenseTable rows={[RELEASE_ROW]} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={RELEASE_ROW.id} renderDetail={(row) => <ReleaseQueueDetail process={row} yardNameById={yards} />} />
    </MemoryRouter>,
  );
  const headers = [
    "Identificação", "Lacre", "Fabricante", "Modelo", "Cor", "Proprietário", "Documento de remoção",
    "Situação", "Entrada", "Pátio", "Autoridade solicitante",
  ];
  let cursor = -1;
  for (const header of headers) {
    const next = html.indexOf(header);
    assert.ok(next > cursor, `${header} aparece na ordem definida`);
    cursor = next;
  }
  for (const value of ["ABC1D23", "LAC-77", "Volkswagen", "Gol", "Prata", "P••••• S••••••", "REM-0042", "Pátio Centro", "Autoridade Municipal", "Abrir dossiê"]) {
    assert.match(html, new RegExp(value));
  }
  assert.match(html, /Restrição ativa registrada/);
});

test("liberações: os filtros compartilham a consulta dos arquivos e o resultado preserva alerta e dossiê", () => {
  assert.deepEqual(Object.fromEntries(releaseQueueQuery({
    includeEligible: true, search: " rem-0042 ", yardId: "none", authority: "", restrictionType: "ANY",
  })), { include_eligible: "true", search: "rem-0042", yard_id: "none", authority: "", restriction_type: "ANY" });
  const yards = new Map([["yard-01", "Pátio Centro"]]);
  const columns = buildReleaseQueueColumns(yards);
  const html = renderToString(
    <MemoryRouter>
      <DenseTable rows={[RELEASE_ROW]} keyForRow={(row) => row.id} columns={columns} sort={null} onSort={() => undefined} expandedKey={RELEASE_ROW.id} renderDetail={(row) => <ReleaseQueueDetail process={row} yardNameById={yards} />} />
    </MemoryRouter>,
  );
  assert.match(html, /Restrição ativa registrada/);
  assert.match(html, /Abrir dossiê/);
});

test("liberações: em celular (A-01) a fila tem cartões com identificação, colunas principais e abrir dossiê de 44px", () => {
  const yards = new Map([["yard-01", "Pátio Centro"]]);
  const html = renderToString(
    <MemoryRouter>
      <ReleaseQueueRows rows={[RELEASE_ROW]} columns={buildReleaseQueueColumns(yards)} yardNameById={yards} sort={null} onSort={() => undefined} />
    </MemoryRouter>,
  );
  // A tabela segue para o desktop; o app.css esconde `.ui-table-wrap` abaixo de 768px e mostra `.work-orders-mobile-list`.
  assert.match(html, /class="ui-table-wrap patio-lista__quadro"/);
  const start = html.search(/class="work-orders-mobile-list liberacoes__lista-celular"/);
  assert.ok(start >= 0, "a fila tem representação móvel (.work-orders-mobile-list)");
  const mobile = html.slice(start);
  assert.match(mobile, /data-release-mobile-card="processo-liberacao-01"/);
  for (const value of ["ABC1D23", "Volkswagen", "Gol", "Prata", "P••••• S••••••", "LAC-77", "REM-0042", "Pátio Centro", "Autoridade Municipal", "Liberação em andamento"]) {
    assert.match(mobile, new RegExp(value), `cartão móvel mostra ${value}`);
  }
  assert.match(mobile, /Restrição ativa registrada/);
  const link = /<a[^>]*href="\/patios\/processos\/processo-liberacao-01"[^>]*>/.exec(mobile)?.[0] ?? "";
  assert.match(link, /liberacoes__abrir-celular/);
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const touch = /\.liberacoes__abrir-celular\s*\{([^}]+)\}/.exec(css)?.[1] ?? "";
  assert.match(touch, /min-height:\s*44px/, "altura do alvo de toque do abrir dossiê ≥ 44px");
  assert.match(touch, /min-width:\s*44px/, "largura do alvo de toque do abrir dossiê ≥ 44px");
  assert.match(link, /aria-label="Abrir o dossiê do processo ABC1D23/);
  assert.match(mobile, /Abrir dossiê/);
  // Nunca o nome completo do proprietário nem identificador da organização no cartão.
  assert.doesNotMatch(mobile, new RegExp(TENANT_ID));
});

test("T-05F-LIB-UI-01 · planilha e impressão exigem as mesmas três permissões das rotas", async () => {
  const required = ["impound:read", "reports:read", "reports:export"];
  for (const missing of required) {
    const html = await renderLiberacoes(required.filter((permission) => permission !== missing));
    assert.doesNotMatch(html, /Baixar planilha|Imprimir fila/);
  }
  const disabled = await renderLiberacoes(required, { enabledModules: ["dashboard"] });
  assert.doesNotMatch(disabled, /Baixar planilha|Imprimir fila/);
  const platformWithoutExport = await renderLiberacoes(["impound:read", "reports:read"], { email: "plataforma@techsolutions.example" });
  assert.doesNotMatch(platformWithoutExport, /Baixar planilha|Imprimir fila/);
  const html = await renderLiberacoes(required);
  assert.match(html, /Baixar planilha/);
  assert.match(html, /Imprimir fila/);
});

test("T-05F-LIB-UI-03 · ações da fila ficam no cabeçalho e o total tem plural correto", async () => {
  const html = await renderLiberacoes(["impound:read", "reports:read", "reports:export"]);
  const header = /<header class="pat-page-header">.*?<\/header>/.exec(html)?.[0] ?? "";
  assert.match(header, /Incluir processos elegíveis/);
  assert.match(header, /Baixar planilha/);
  assert.match(header, /Imprimir fila/);
  assert.match(header, /Restituições e saídas para reparo em andamento\./);
  assert.doesNotMatch(header, /—/);
  assert.match(html, /0 registros/);
  assert.doesNotMatch(html, /registro\(s\)/);
});

test("T-05F-LIB-UI-02 · as duas saídas enviam o filtro inteiro ao servidor, sem a página da lista", async () => {
  const { downloadReleaseQueue } = await import("../src/modules/patios/release/release-queue-output.service");
  const requests: URL[] = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://erp.test");
    requests.push(url);
    const format = url.searchParams.get("format");
    return new Response("arquivo de teste", {
      headers: { "content-type": format === "print" ? "text/html" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    });
  };

  try {
    const filters = { includeEligible: true, yardId: "none", authority: "", status: "ACTIVE_CUSTODY", restrictionType: "ANY", search: " TST1A23 " } as const;
    for (const format of ["xlsx", "print"] as const) {
      const file = await downloadReleaseQueue(filters, format, {}, new AbortController().signal);
      assert.equal(file.fileName, format === "print" ? "liberacoes.html" : "liberacoes.xlsx");
    }
    assert.deepEqual(requests.map((url) => url.pathname), ["/api/v1/reports/release-queue/export", "/api/v1/reports/release-queue/export"]);
    assert.deepEqual(requests.map((url) => Object.fromEntries(url.searchParams)), ["xlsx", "print"].map((format) => ({
      format, include_eligible: "true", yard_id: "none", authority: "", status: "ACTIVE_CUSTODY", restriction_type: "ANY", search: "TST1A23",
    })));
  } finally {
    globalThis.fetch = previousFetch;
  }
});
