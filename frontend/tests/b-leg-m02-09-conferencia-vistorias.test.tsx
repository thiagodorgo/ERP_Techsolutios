import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// B-LEG-M02-09 — Conferência de vistorias (fila de fotos e vistorias). Dados SINTÉTICOS.

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
  },
});
Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: () => null } });

const ROW = {
  id: "11111111-1111-4111-8111-111111111111",
  vehiclePlate: "TST1A23",
  vehicleUnidentified: false,
  vehicleBrand: "Marca Teste",
  vehicleModel: "Modelo Teste",
  vehicleColor: "Cinza",
  vehicleTypeName: "Automóvel",
  yardId: "22222222-2222-4222-8222-222222222222",
  yardName: "Pátio Sintético",
  status: "ACTIVE_CUSTODY",
  statusLabel: "Em custódia",
  enteredAt: "2026-11-30T12:00:00.000Z",
  removalDocumentNumber: "TRV-0001",
  hasRemovalDocument: true,
  entryPhotos: {
    stored: 10,
    required: 11,
    present: 10,
    missingSets: [{ code: "REAR", label: "Traseira" }],
    presentSets: [{ code: "FRONT", label: "Frente" }],
  },
  exitPhotos: { stored: 0 },
  inspectionState: "pending",
  inspectionStateLabel: "Vistoria incompleta",
  intakeComplete: false,
  complete: false,
};

test("adaptador: lê o contrato e cai no neutro quando falta campo (nunca número inventado)", async () => {
  const { adaptInspectionReviewResponse } = await import("../src/modules/patios/inspection-review/inspection-review.adapter");
  const data = adaptInspectionReviewResponse({
    items: [ROW, { semId: true }, null],
    pagination: { limit: 25, offset: 0, total: 30 },
    filter: "all",
    summary: { total: 30, withoutEntryPhotos: 4, inspectionIncomplete: 4, withoutRemovalDocument: 0, complete: 26 },
    byYard: [{ yardId: ROW.yardId, yardName: "Pátio Sintético", total: 30, complete: 26 }],
    truncated: false,
    generatedAt: "2026-12-04T10:00:00.000Z",
  });
  assert.equal(data.items.length, 1, "linha sem id é descartada");
  assert.equal(data.items[0]?.entryPhotos.missingSets[0]?.label, "Traseira");
  assert.equal(data.total, 30);
  assert.equal(data.summary.withoutEntryPhotos, 4);
  assert.equal(data.byYard[0]?.complete, 26);

  const broken = adaptInspectionReviewResponse({ items: [{ id: "x", entryPhotos: { stored: "10", required: -1 } }], summary: "nada" });
  assert.equal(broken.items[0]?.entryPhotos.stored, 0);
  assert.equal(broken.items[0]?.entryPhotos.required, 0);
  assert.equal(broken.items[0]?.inspectionState, "missing");
  assert.equal(broken.items[0]?.hasRemovalDocument, false);
  assert.equal(broken.summary.total, 0);
  assert.equal(adaptInspectionReviewResponse("lixo").items.length, 0);
});

test("service: a consulta leva filtro, pátio, busca, ordem e página; padrão não manda ordem", async () => {
  const { buildInspectionReviewQuery } = await import("../src/modules/patios/inspection-review/inspection-review.service");
  const base = { filter: "all", yardId: null, search: "  ", sort: "pending", sortDir: "asc", limit: 25, offset: 0 } as const;
  assert.equal(buildInspectionReviewQuery(base), "?limit=25&offset=0");
  const full = new URLSearchParams(
    buildInspectionReviewQuery({ ...base, filter: "without_entry_photos", yardId: ROW.yardId, search: "TST", sort: "plate", sortDir: "desc", offset: 50 }).slice(1),
  );
  assert.equal(full.get("filter"), "without_entry_photos");
  assert.equal(full.get("yard_id"), ROW.yardId);
  assert.equal(full.get("search"), "TST");
  assert.equal(full.get("sort_by"), "plate");
  assert.equal(full.get("sort_dir"), "desc");
  assert.equal(full.get("offset"), "50");
});

test("lógica: filtro lembrado por organização E usuário; valor estranho volta para Todos", async () => {
  const { filterStorageKey, readRememberedFilter, rememberFilter } = await import(
    "../src/modules/patios/inspection-review/inspection-review.logic"
  );
  storage.clear();
  assert.equal(filterStorageKey("t1", null), null);
  const keyA = filterStorageKey("t1", "u1");
  const keyB = filterStorageKey("t1", "u2");
  assert.notEqual(keyA, keyB);
  rememberFilter(keyA, "without_entry_photos");
  assert.equal(readRememberedFilter(keyA), "without_entry_photos");
  assert.equal(readRememberedFilter(keyB), "all");
  rememberFilter(keyA, "all");
  assert.equal(storage.has(keyA as string), false);
  storage.set(keyB as string, "qualquer");
  assert.equal(readRememberedFilter(keyB), "all");
});

test("exportação: colunas em PT-BR, conjuntos que faltam por nome e fórmula neutralizada", async () => {
  const { adaptInspectionReviewRow } = await import("../src/modules/patios/inspection-review/inspection-review.adapter");
  const { INSPECTION_REVIEW_CSV_HEADER, inspectionReviewCsvRows } = await import(
    "../src/modules/patios/inspection-review/inspection-review.logic"
  );
  const row = adaptInspectionReviewRow({ ...ROW, vehiclePlate: "=CMD()" });
  assert.ok(row);
  const [line] = inspectionReviewCsvRows([row]);
  assert.equal(line?.length, INSPECTION_REVIEW_CSV_HEADER.length);
  assert.ok(line?.[0]?.startsWith("'"), "fórmula no início da célula é neutralizada");
  assert.ok(line?.includes("Traseira"));
  assert.ok(line?.includes("Anexado"));
  assert.doesNotMatch(INSPECTION_REVIEW_CSV_HEADER.join(" "), /tenant|status|id\b/i);
});

test("tela: rota protegida por impound:read, item no menu de Pátios e cores só por token", () => {
  const app = fs.readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/patios\/conferencia-vistorias"[\s\S]{0,200}impound:read/);
  const nav = fs.readFileSync(new URL("../src/layouts/appSidebarNav.ts", import.meta.url), "utf8");
  assert.match(nav, /Conferência de vistorias/);
  assert.match(nav, /"\/patios\/conferencia-vistorias"/);
  const page = fs.readFileSync(
    new URL("../src/modules/patios/inspection-review/pages/ConferenciaVistoriasPage.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(page, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, "nenhuma cor fora de token");
  assert.doesNotMatch(page, /\b(tenant|Tenant|TODO|PLANNED|WIP)\b(?![\w.]*[:(])/);
});

test("tela: abre em carregamento, com cabeçalho e indicadores, sem dado fabricado", async () => {
  process.env.VITE_USE_MOCKS = "true";
  storage.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ConferenciaVistoriasPage } = await import(
    "../src/modules/patios/inspection-review/pages/ConferenciaVistoriasPage"
  );
  const permissions = ["impound:read"];
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "tenant-synthetic",
      tenantName: "Organização Sintética",
      tenantStatus: "active",
      role: "Gestor Operacional",
      permissions,
      enabledModules: [],
      scope: "tenant",
    }),
  );
  const html = renderToString(
    <MemoryRouter>
      <AuthProvider>
        <TenantProvider>
          <PermissionProvider>
            <ConferenciaVistoriasPage />
          </PermissionProvider>
        </TenantProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
  assert.match(html, /Conferência de vistorias/);
  assert.match(html, /aria-busy="true"/);
  assert.doesNotMatch(html, /TST1A23|Pátio Sintético/);
});
