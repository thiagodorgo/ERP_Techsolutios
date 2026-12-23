import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";

import { panelFocusFromSearchParams } from "../src/modules/patios/processes/pages/ProcessosPage";

// B-LEG-M01-02 (VOLTA da conferência cl-14) — a lista de Processos manda a PÁGINA, a ORDENAÇÃO e os filtros ao
// servidor, e as colunas opcionais ficam lembradas por usuário. Estes testes ficam vermelhos se a tela voltar a
// mandar offset 0 (F1), se o serviço web deixar de enviar o offset (F2) ou a ordenação, ou se a escolha de colunas
// de um usuário vazar para outro.

function installStorage() {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
    clear: () => storage.clear(),
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage, addEventListener() {}, removeEventListener() {} } });
  return storage;
}

const storage = installStorage();

test("painel → lista: período profundo preserva data de entrada e chip removível", () => {
  const focus = panelFocusFromSearchParams(new URLSearchParams("origem=painel&periodo_de=2026-02-01&periodo_ate=2026-02-28&periodo_campo=entrada"));
  assert.deepEqual(focus, {
    key: "panel-deeplink",
    label: "Entradas escolhidas no painel",
    filters: { periodStart: "2026-02-01", periodEnd: "2026-02-28", periodField: "entry" },
  });
  assert.equal(panelFocusFromSearchParams(new URLSearchParams("periodo_de=2026-02-01")), null);
});

const baseState = {
  queue: "all",
  status: "all",
  yardId: "",
  vehicleTypeId: "",
  search: "",
  authority: "",
  periodStart: "",
  periodEnd: "",
  sort: null,
  page: 1,
  pageSize: 25,
} as const;

test("lista (F1): a página escolhida vira offset do servidor", async () => {
  const { buildProcessListFilters } = await import("../src/modules/patios/processes/processes.list");
  const page5 = buildProcessListFilters({ ...baseState, page: 5 });
  assert.equal(page5.limit, 25);
  assert.equal(page5.offset, 100, "página 5 de 25 = offset 100 (a página 101+ é alcançável)");
  assert.equal(buildProcessListFilters({ ...baseState, page: 1 }).offset, 0);
});

test("lista (F2): o serviço web envia limit e offset ao servidor", async () => {
  const { buildQuery } = await import("../src/modules/patios/processes/processes.service");
  const query = new URLSearchParams(buildQuery({ queue: "released", search: "ZZZ-9Z99", limit: 25, offset: 100 }).slice(1));
  assert.equal(query.get("limit"), "25");
  assert.equal(query.get("offset"), "100");
  assert.equal(query.get("queue"), "released");
  assert.equal(query.get("search"), "ZZZ-9Z99");
});

test("B-LEG-M01-03: filtro de tipo chega ao backend como vehicle_type_id", async () => {
  const { buildProcessListFilters } = await import("../src/modules/patios/processes/processes.list");
  const { buildQuery } = await import("../src/modules/patios/processes/processes.service");
  const vehicleTypeId = "550e8400-e29b-41d4-a716-446655440000";
  const filters = buildProcessListFilters({ ...baseState, vehicleTypeId });
  assert.equal(new URLSearchParams(buildQuery(filters).slice(1)).get("vehicle_type_id"), vehicleTypeId);
});

test("lista: ordenação por coluna vai ao servidor (sort_by/sort_dir), não fica na página carregada", async () => {
  const { buildProcessListFilters } = await import("../src/modules/patios/processes/processes.list");
  const { buildQuery } = await import("../src/modules/patios/processes/processes.service");
  const filters = buildProcessListFilters({ ...baseState, sort: { key: "brand", dir: "desc" }, page: 2 });
  assert.equal(filters.sortBy, "vehicle_brand");
  assert.equal(filters.sortDir, "desc");
  const query = new URLSearchParams(buildQuery(filters).slice(1));
  assert.equal(query.get("sort_by"), "vehicle_brand");
  assert.equal(query.get("sort_dir"), "desc");
  assert.equal(query.get("offset"), "25");

  // Coluna sem campo ordenável no servidor (Saída, Ent.) não manda ordenação nenhuma.
  const unsortable = buildProcessListFilters({ ...baseState, sort: { key: "releasedAt", dir: "asc" } });
  assert.equal(unsortable.sortBy, undefined);
  assert.equal(new URLSearchParams(buildQuery(unsortable).slice(1)).get("sort_by"), null);
});

test("lista (F3): o aviso da janela de 3 meses vale só para Liberados sem período", async () => {
  const { showReleasedWindowNotice, queueFromSearchParam } = await import("../src/modules/patios/processes/processes.list");
  assert.equal(showReleasedWindowNotice("released", "", ""), true);
  assert.equal(showReleasedWindowNotice("released", "2026-01-01", ""), false);
  assert.equal(showReleasedWindowNotice("in_yard", "", ""), false);
  assert.equal(queueFromSearchParam("liberados"), "released");
  assert.equal(queueFromSearchParam("em-patio"), "in_yard");
  assert.equal(queueFromSearchParam("qualquer"), "all");
});

test("colunas: a escolha fica guardada por organização E usuário — outro usuário não herda", async () => {
  storage.clear();
  const { columnPrefsStorageKey, readColumnPrefs, resolveVisibleColumns, writeScreenColumns } = await import("../src/components/dense-list");
  const { PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS, PROCESS_LIST_SCREEN_KEY } = await import("../src/modules/patios/processes/processes.list");

  const keyA = columnPrefsStorageKey("org-1", "usuario-a");
  const keyB = columnPrefsStorageKey("org-1", "usuario-b");
  assert.notEqual(keyA, keyB);
  assert.equal(columnPrefsStorageKey("org-1", null), null, "sem usuário não há chave");

  assert.equal(writeScreenColumns(keyA, PROCESS_LIST_SCREEN_KEY, ["chassis", "brand"]), true);
  const forA = resolveVisibleColumns(readColumnPrefs(keyA), PROCESS_LIST_SCREEN_KEY, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS);
  assert.deepEqual(forA, ["vehicle", "chassis", "brand", "actions"], "a escolha do usuário A, com as travadas");
  const forB = resolveVisibleColumns(readColumnPrefs(keyB), PROCESS_LIST_SCREEN_KEY, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS);
  assert.deepEqual(forB, ["vehicle", ...PROCESS_DEFAULT_COLUMNS, "actions"], "o usuário B fica no padrão");
});

test("colunas: travadas nunca somem; lixo guardado é descartado", async () => {
  storage.clear();
  const { resolveVisibleColumns, sanitizeColumnPrefs, toggleColumn } = await import("../src/components/dense-list");
  const { PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS, PROCESS_LIST_SCREEN_KEY } = await import("../src/modules/patios/processes/processes.list");

  const visible = resolveVisibleColumns({}, PROCESS_LIST_SCREEN_KEY, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS);
  assert.deepEqual(toggleColumn(visible, PROCESS_COLUMN_OPTIONS, "vehicle"), visible, "identificação é travada");
  assert.ok(!toggleColumn(visible, PROCESS_COLUMN_OPTIONS, "brand").includes("brand"));
  assert.ok(toggleColumn(visible, PROCESS_COLUMN_OPTIONS, "chassis").includes("chassis"));
  assert.deepEqual(toggleColumn([], PROCESS_COLUMN_OPTIONS, "brand"), ["vehicle", "brand", "actions"], "mesmo de um estado sem as travadas, elas voltam");

  const clean = sanitizeColumnPrefs({ [PROCESS_LIST_SCREEN_KEY]: ["brand", 42, "<script>", "brand"], "Tela Ruim": ["brand"], outra: "x" });
  assert.deepEqual(clean, { [PROCESS_LIST_SCREEN_KEY]: ["brand"] });
  const fromJunk = resolveVisibleColumns({ [PROCESS_LIST_SCREEN_KEY]: ["coluna-que-nao-existe"] }, PROCESS_LIST_SCREEN_KEY, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS);
  assert.deepEqual(fromJunk, ["vehicle", "actions"]);
});

test("colunas: o seletor da biblioteca lista as opcionais com o estado de cada uma, incluindo documento de remoção", async () => {
  const { ColumnSelector } = await import("../src/components/dense-list");
  const { PROCESS_ALTERNATE_COLUMNS, PROCESS_COLUMN_OPTIONS, PROCESS_DEFAULT_COLUMNS } = await import("../src/modules/patios/processes/processes.list");
  const html = renderToString(
    <ColumnSelector
      options={PROCESS_COLUMN_OPTIONS}
      visible={["vehicle", "brand", "actions"]}
      onToggle={() => undefined}
      presets={[{ label: "Visão principal", columns: PROCESS_DEFAULT_COLUMNS }, { label: "Visão alternativa", columns: PROCESS_ALTERNATE_COLUMNS }]}
      onPreset={() => undefined}
      defaultOpen
    />,
  );
  assert.match(html, /role="group" aria-label="Colunas visíveis"/);
  assert.match(html, /Saída/);
  assert.match(html, /Ent\./);
  assert.match(html, /N\. Chassi/);
  // B-LEG-M01-04 (04b): o Lacre chegou ao seletor como coluna opcional (passo 2 do C3 do plano).
  assert.match(html, /Lacre/, "coluna Lacre opcional (B-LEG-M01-04)");
  assert.match(html, /Documento de remoção/, "coluna de remoção pertence ao B-LEG-M01-03");
  assert.match(html, /Visão alternativa/, "aceite 010 (visão alternativa) é entregue no B-LEG-M01-03");
  assert.doesNotMatch(html, /Identificação/, "travada não aparece no seletor");
  assert.equal((html.match(/checked=""/g) ?? []).length, 1, "só Fabricante está marcada");
});

test("colunas: Lacre entrou no B-LEG-M01-04; documento de remoção entrou no bloco de destino (E-M01-02)", async () => {
  const mod = await import("../src/modules/patios/processes/processes.list");
  const keys = mod.PROCESS_COLUMN_OPTIONS.map((column) => column.key);
  assert.ok(keys.includes("seal"), "Lacre implementado no B-LEG-M01-04 (fatia 04b)");
  assert.ok(keys.includes("removalDocument"), "Documento de remoção foi implementado no B-LEG-M01-03");
  assert.deepEqual(mod.PROCESS_ALTERNATE_COLUMNS, ["chassis", "removalDocument"], "aceite 010: visão alternativa mostra chassi e documento de remoção");
});
