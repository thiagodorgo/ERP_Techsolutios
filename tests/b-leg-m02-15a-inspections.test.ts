// B-LEG-M02-15a — Arquivo 1 (sem banco): planejador PURO das vistorias históricas (E3.4).
// T-A16 (tabelas e colunas do projetor = catálogo = esquema-esperado.csv), T-A15 (espera com o
// código de D7, nenhuma data rolada), T-A15v (asserções do T-01 preservadas: duas formas de data,
// épocas, itens S/N/A, km, sentido e instantes no fuso de origem) e T-A12h (hash canônico).
// Fixtures geradas a partir do catálogo exportado, sem dado de pessoa; snapshotDate fixo em
// "2026-12-01"; nenhum teste lê o relógio, usa sleep, repetição por tentativa, skip ou ordem.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { YARD_CHECKLIST_SOURCE_TABLES } from "../src/modules/checklists/yard-checklist.catalog.js";
import {
  LEGACY_M02_TABLE_SPECS,
  legacyM02PayloadHash,
  planLegacyM02Projection,
  type LegacyM02SourceRow,
  type PlannedLegacyM02Row,
} from "../src/modules/legacy-import/importers/m02.js";

const SNAPSHOT_DATE = "2026-12-01";

const SPEC_BY_TABLE = new Map(LEGACY_M02_TABLE_SPECS.map((spec) => [spec.name, spec]));
const COLUMNS_BY_TABLE = new Map(YARD_CHECKLIST_SOURCE_TABLES.map((source) => [source.table, source.columns]));

/** Linha sintética com TODAS as colunas do catálogo presentes (null onde o caso não preenche). */
function baseRow(table: string, overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const spec = SPEC_BY_TABLE.get(table);
  assert.ok(spec, `spec de ${table}`);
  const row: Record<string, unknown> = {};
  for (const column of spec!.columns) row[column] = null;
  row[spec!.keyColumn] = "1";
  row[spec!.vehicleColumn] = "100";
  return { ...row, ...overrides };
}

function planRows(tables: readonly { name: string; rows: readonly LegacyM02SourceRow[] }[]): PlannedLegacyM02Row[] {
  return planLegacyM02Projection({ snapshotDate: SNAPSHOT_DATE, tables }).rows;
}

function planOne(table: string, overrides: Readonly<Record<string, unknown>> = {}): PlannedLegacyM02Row {
  const rows = planRows([{ name: table, rows: [baseRow(table, overrides)] }]);
  assert.equal(rows.length, 1);
  return rows[0]!;
}

function issueOf(row: PlannedLegacyM02Row, code: string, issueClass?: string) {
  return row.issues.find((issue) => issue.code === code && (issueClass === undefined || issue.issueClass === issueClass));
}

// ── T-A16 — o conjunto de tabelas e colunas do projetor é o catálogo e o CSV do estudo ──

test("B-LEG-M02-15a T-A16: tabelas e colunas do projetor = catálogo = esquema-esperado.csv (6 tabelas, 348 colunas)", () => {
  assert.equal(LEGACY_M02_TABLE_SPECS.length, 6);
  assert.equal(YARD_CHECKLIST_SOURCE_TABLES.length, 6);
  for (const source of YARD_CHECKLIST_SOURCE_TABLES) {
    const spec = SPEC_BY_TABLE.get(source.table);
    assert.ok(spec, `projetor tem a tabela ${source.table}`);
    assert.deepEqual([...spec!.columns], [...source.columns], `colunas de ${source.table} = catálogo`);
    assert.equal(spec!.vehicleInspectionType, source.vehicleInspectionType);
  }

  const csvPath = fileURLToPath(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url));
  const csvRows = readFileSync(csvPath, "utf8")
    .replaceAll("\r\n", "\n")
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split(";"))
    .filter(([table]) => SPEC_BY_TABLE.has(table));
  const csvByTable = new Map<string, Set<string>>();
  for (const [table, column] of csvRows) {
    if (!csvByTable.has(table)) csvByTable.set(table, new Set());
    csvByTable.get(table)!.add(column);
  }
  assert.equal(csvByTable.size, 6);
  let totalColumns = 0;
  for (const [table, columns] of csvByTable) {
    totalColumns += columns.size;
    assert.deepEqual([...SPEC_BY_TABLE.get(table)!.columns].sort(), [...columns].sort(), `${table} = CSV`);
  }
  assert.equal(totalColumns, 348);
});

test("B-LEG-M02-15 A11: o inventário classifica cada coluna M02 do esquema esperado", () => {
  const schema = readFileSync(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8");
  const expected = schema.trim().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"))
    .filter(([, , module]) => module === "M02")
    .map(([table, column]) => `${table}.${column}`);
  assert.equal(expected.length, 401);

  const inventory = readFileSync(new URL("../docs/migracao-legado/m02-inventario-colunas.md", import.meta.url), "utf8");
  const documented: string[] = [];
  let table: string | undefined;
  let satellites = false;
  for (const line of inventory.split(/\r?\n/)) {
    if (line.startsWith("##")) {
      table = /^### `(\w+)` \(\d+\)$/.exec(line)?.[1];
      if (line.startsWith("## Fotos de veículos (")) table = "veiculos_fotos";
      satellites = line.startsWith("## Colunas satélite (");
    }
    const entry = /^\| `([\w.]+)` \| ([^|]*)\|/.exec(line);
    if ((!table && !satellites) || !entry) continue;
    const key = table ? `${table}.${entry[1]}` : entry[1]!;
    assert.match(key, /^\w+\.\w+$/, "origem qualificada por tabela");
    assert.ok(entry[2]!.trim(), `${key} precisa de destino ou justificativa`);
    documented.push(key);
  }

  assert.deepEqual(documented.sort(), expected.sort());
  assert.equal(documented.filter((key) => SPEC_BY_TABLE.has(key.split(".")[0]!)).length, 341);
  assert.equal(documented.filter((key) => key.startsWith("veiculos_fotos.")).length, 42);
  assert.equal(documented.filter((key) => {
    const table = key.split(".")[0]!;
    return table !== "veiculos_fotos" && !SPEC_BY_TABLE.has(table);
  }).length, 18);
});

test("B-LEG-M02-15a T-A16: vistoria (vev_*) e vistoriareboque planejam; vistoriaveiculo e vistoriacarreta são recusadas", () => {
  const antiga = planOne("vistoria", { vev_es: "E", vev_data_vistoria: "2023-04-10" });
  assert.ok(antiga.run, "vistoria planeja run candidata");
  assert.equal(antiga.vehicleInspectionType, "CAR");
  assert.equal(antiga.businessDate, "2023-04-10");

  const reboque = planOne("vistoriareboque", { vi_es: "S", vi_data: "10/04/2023" });
  assert.ok(reboque.run, "vistoriareboque planeja run candidata");
  assert.equal(reboque.vehicleInspectionType, "TRAILER");

  assert.throws(
    () => planRows([{ name: "vistoriaveiculo", rows: [baseRow("vistoria1")] }]),
    /legacy_m02_unknown_table:vistoriaveiculo/,
  );
  assert.throws(
    () => planRows([{ name: "vistoriacarreta", rows: [baseRow("vistoria1")] }]),
    /legacy_m02_unknown_table:vistoriacarreta/,
  );
});

test("B-LEG-M02-15a T-A16: coluna fora do catálogo, coluna faltando e chave vazia são recusadas antes de qualquer escrita", () => {
  assert.throws(
    () => planOne("vistoria1", { vi_coluna_inventada: "x" }),
    /legacy_row_unexpected_columns:vistoria1:vi_coluna_inventada/,
  );

  const partial = baseRow("vistoria1");
  delete partial.vi_obs;
  assert.throws(() => planRows([{ name: "vistoria1", rows: [partial] }]), /legacy_row_missing_columns:vistoria1:vi_obs/);

  assert.throws(() => planOne("vistoria1", { vi_id: "" }), /legacy_m02_source_key_missing:vistoria1/);
  assert.throws(() => planOne("vistoria1", { vi_id: null }), /legacy_m02_source_key_missing:vistoria1/);
  assert.throws(() => planOne("vistoria", { vev_id: "   " }), /legacy_m02_source_key_missing:vistoria/);
});

// ── T-A15 — tudo que a régua não comprova vai à espera com o código de D7, sem data rolada ──

test("B-LEG-M02-15a T-A15: data impossível, formato desconhecido, depois do original, hora, km, item e sentido → espera", () => {
  const dateCases: [string, string][] = [
    ["2023-02-31", "impossible_calendar"],
    ["31/02/2023", "impossible_calendar"],
    ["29/02/2023", "impossible_calendar"],
    ["2023-05-10 14:30:00", "malformed"],
    ["20230231", "malformed"],
    ["1/4/2023", "malformed"],
    ["0000-00-00", "impossible_calendar"],
    ["", "absent"],
    ["2027-01-01", "implausible"],
  ];
  for (const [value, issueClass] of dateCases) {
    const row = planOne("vistoria1", { vi_es: "E", vi_data: value });
    assert.equal(row.run, null, `data=${JSON.stringify(value)} não gera run`);
    const issue = issueOf(row, "DATE_IMPOSSIBLE");
    assert.ok(issue, `data=${JSON.stringify(value)} → DATE_IMPOSSIBLE`);
    assert.equal(issue!.column, "vi_data");
    assert.equal(issue!.issueClass, issueClass, `data=${JSON.stringify(value)}`);
    assert.equal(row.businessDate, null, `data=${JSON.stringify(value)} não rola para outro dia`);
    assert.equal(row.epoch, "undetermined");
  }

  const horaInvalida = planOne("vistoria1", { vi_es: "E", vi_data: "10/04/2023", vi_hora: "25:99" });
  assert.equal(horaInvalida.run, null);
  const horaIssue = issueOf(horaInvalida, "DATE_IMPOSSIBLE", "time_malformed");
  assert.ok(horaIssue, "hora 25:99 → time_malformed");
  assert.equal(horaIssue!.column, "vi_hora");

  // Horário inexistente (começo do horário de verão de 2018-11-04): sem hora carrega no primeiro instante
  // do dia; com 00:30 (hora do vão) segue para a espera.
  {
    const semHora = planOne("vistoria1", { vi_es: "E", vi_data: "2018-11-04", vi_hora: null });
    assert.equal(semHora.run?.startedAt, "2018-11-04T03:00:00.000Z", "2018-11-04 sem hora carrega no primeiro instante do dia");
    assert.equal(issueOf(semHora, "DATE_IMPOSSIBLE", "nonexistent_local_time"), undefined, "sem hora não gera nonexistent_local_time");
    assert.equal(semHora.businessDate, "2018-11-04", "a data civil válida fica no acervo");
  }
  {
    const dst = planOne("vistoria1", { vi_es: "E", vi_data: "2018-11-04", vi_hora: "00:30" });
    assert.equal(dst.run, null, "2018-11-04 hora=00:30 não gera run");
    assert.ok(
      issueOf(dst, "DATE_IMPOSSIBLE", "nonexistent_local_time"),
      "2018-11-04 hora=00:30 → nonexistent_local_time",
    );
    assert.equal(dst.businessDate, "2018-11-04", "a data civil válida fica no acervo");
  }

  for (const km of ["12.7", "1e3", "abc", "-5"]) {
    const row = planOne("vistoria1", { vi_es: "E", vi_data: "10/04/2023", vi_km: km });
    assert.equal(row.run, null, `km=${km} não gera run`);
    const issue = row.issues.find((candidate) => candidate.code === "UNKNOWN_CODE" && candidate.column === "vi_km");
    assert.ok(issue, `km=${km} → UNKNOWN_CODE em vi_km`);
    assert.equal(issue!.issueClass, "malformed");
  }

  const itemFora = planOne("vistoria1", { vi_es: "E", vi_data: "10/04/2023", vi_estepe: "B" });
  assert.equal(itemFora.run, null);
  const itemIssue = issueOf(itemFora, "UNKNOWN_CODE", "not_in_vocabulary");
  assert.ok(itemIssue, "item B → not_in_vocabulary");
  assert.equal(itemIssue!.column, "vi_estepe");

  for (const [sentido, issueClass] of [["", "absent"], ["M", "not_in_vocabulary"]] as const) {
    const row = planOne("vistoria1", { vi_es: sentido, vi_data: "10/04/2023" });
    assert.equal(row.run, null, `sentido=${JSON.stringify(sentido)} não gera run`);
    assert.equal(row.direction, null);
    const issue = row.issues.find((candidate) => candidate.code === "UNKNOWN_CODE" && candidate.column === "vi_es");
    assert.ok(issue, `sentido=${JSON.stringify(sentido)} → UNKNOWN_CODE em vi_es`);
    assert.equal(issue!.issueClass, issueClass);
  }

  // O motivo da pendência cita coluna e classe, nunca o texto livre da linha.
  const motivo = planOne("vistoria1", { vi_es: "E", vi_data: "31/02/2023", vi_obs: "TEXTO LIVRE SINTETICO" });
  for (const issue of motivo.issues) {
    assert.match(`${issue.column}:${issue.issueClass}`, /^[a-z0-9_]+:[a-z_]+$/);
  }
});

// ── T-A15v — asserções do T-01 preservadas (colunas reais do catálogo; motivo segue o D7) ──

test("B-LEG-M02-15a T-A15v: T-01 preservado — de-para, épocas, S/N/A, km, sentido, duas formas e instantes no fuso de origem", () => {
  // Caso 1 do T-01: vistoria1, 15/03/2022, sentido E, km 12345.
  const row = planOne("vistoria1", { vi_es: "E", vi_data: "15/03/2022", vi_km: "12345" });
  assert.ok(row.run, "linha válida gera run candidata");
  assert.equal(row.sourceTable, "vistoria1");
  assert.equal(row.sourceKey, "1");
  assert.equal(row.vehicleInspectionType, "CAR");
  assert.equal(row.direction, "E");
  assert.equal(row.epoch, "y2022");
  assert.equal(row.businessDate, "2022-03-15");
  assert.equal(row.run!.answers.find((answer) => answer.componentKey === "vistoria1.vi_km")?.value, "12345");

  // Itens S/N/A: coluna preenchida vira resposta com a letra pura; vazia ou nula não vira resposta.
  const itens = planOne("vistoria1", {
    vi_es: "E",
    vi_data: "15/03/2022",
    vi_pneus_dianteiros: "S",
    vi_pneus_traseiros: "N",
    vi_estepe: "A",
    vi_extintor: "",
    vi_triangulo: null,
  });
  const valores = new Map(itens.run!.answers.map((answer) => [answer.componentKey, answer.value]));
  assert.equal(valores.get("vistoria1.vi_pneus_dianteiros"), "S");
  assert.equal(valores.get("vistoria1.vi_pneus_traseiros"), "N");
  assert.equal(valores.get("vistoria1.vi_estepe"), "A");
  assert.equal(valores.has("vistoria1.vi_extintor"), false, "coluna vazia não vira resposta");
  assert.equal(valores.has("vistoria1.vi_triangulo"), false, "coluna nula não vira resposta");

  // Tabela de épocas do T-01 inteira.
  const epochCases: [string, string][] = [
    ["01/01/2019", "pre_2020"],
    ["31/12/2020", "y2020"],
    ["15/06/2021", "y2021"],
    ["01/01/2022", "y2022"],
    ["31/12/2023", "y2023"],
    ["15/03/2024", "y2024"],
    ["01/12/2025", "y2025"],
  ];
  for (const [data, epoch] of epochCases) {
    const planned = planOne("vistoria1", { vi_es: "E", vi_data: data });
    assert.ok(planned.run, `data=${data} → run candidata`);
    assert.equal(planned.epoch, epoch, `data=${data} → ${epoch}`);
  }

  // Data nula, indefinida e vazia → espera (como no T-01), com o motivo do D7.
  for (const data of [null, undefined, ""]) {
    const held = planOne("vistoria1", { vi_es: "E", vi_data: data });
    assert.equal(held.run, null, `data=${JSON.stringify(data)} → espera`);
    assert.equal(held.epoch, "undetermined");
    assert.ok(issueOf(held, "DATE_IMPOSSIBLE", "absent"), `data=${JSON.stringify(data)} → DATE_IMPOSSIBLE/absent`);
  }

  // 2026 em diante: válida com época undetermined (E3.2-D4), com run.
  const futura = planOne("vistoria1", { vi_es: "E", vi_data: "2026-03-10" });
  assert.ok(futura.run);
  assert.equal(futura.epoch, "undetermined");

  // As duas formas valem nas 6 tabelas (na coluna de data de cada uma).
  for (const spec of LEGACY_M02_TABLE_SPECS) {
    for (const date of ["2023-04-10", "10/04/2023"]) {
      const planned = planOne(spec.name, { [spec.directionColumn]: "E", [spec.dateColumn]: date });
      assert.ok(planned.run, `${spec.name} ${date} → run candidata`);
      assert.equal(planned.businessDate, "2023-04-10");
    }
    const comZeros = planOne(spec.name, { [spec.directionColumn]: "E", [spec.dateColumn]: "2023-04-10 00:00:00" });
    assert.ok(comZeros.run, `${spec.name} 2023-04-10 00:00:00 → run candidata`);
  }

  // Instantes pela régua do M01 (fuso America/Sao_Paulo), nunca meia-noite UTC.
  const comHora = planOne("vistoria1", { vi_es: "E", vi_data: "10/04/2023", vi_hora: "14:30" });
  assert.equal(comHora.run!.startedAt, "2023-04-10T17:30:00.000Z");
  assert.equal(comHora.run!.completedAt, "2023-04-10T17:30:00.000Z");
  assert.equal(comHora.run!.role, "custody_yard");

  const semHora = planOne("vistoria1", { vi_es: "E", vi_data: "10/04/2023" });
  assert.equal(semHora.run!.startedAt, "2023-04-10T03:00:00.000Z");

  const dstValida = planOne("vistoria1", { vi_es: "E", vi_data: "2018-11-04", vi_hora: "01:30" });
  assert.equal(dstValida.run!.startedAt, "2018-11-04T03:30:00.000Z");

  const saida = planOne("vistoria", { vev_es: "S", vev_data_vistoria: "2023-04-10" });
  assert.equal(saida.run!.role, "custody_exit");

  // A data em São Paulo de todo instante é a data do legado.
  const civilEmSaoPaulo = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  for (const planned of [comHora, semHora, dstValida, saida]) {
    assert.equal(civilEmSaoPaulo.format(new Date(planned.run!.startedAt)), planned.businessDate);
  }
});

// ── T-A12h — hash canônico do payload ──

test("B-LEG-M02-15a T-A12h: hash do payload não depende da ordem das chaves; mudar uma coluna muda o hash", () => {
  const original = baseRow("vistoria1", { vi_es: "E", vi_data: "10/04/2023", vi_obs: "TEXTO SINTETICO" });
  const reordenada: Record<string, unknown> = {};
  for (const column of [...COLUMNS_BY_TABLE.get("vistoria1")!].reverse()) reordenada[column] = original[column];

  const [rowA] = planRows([{ name: "vistoria1", rows: [original] }]);
  const [rowB] = planRows([{ name: "vistoria1", rows: [reordenada] }]);
  assert.equal(rowA!.integritySha256, rowB!.integritySha256, "ordem das chaves não muda o hash");
  assert.equal(rowA!.integritySha256, legacyM02PayloadHash(rowA!.payload));
  assert.match(rowA!.integritySha256, /^[0-9a-f]{64}$/);

  const [mudada] = planRows([
    { name: "vistoria1", rows: [baseRow("vistoria1", { vi_es: "E", vi_data: "10/04/2023", vi_obs: "OUTRO TEXTO" })] },
  ]);
  assert.notEqual(mudada!.integritySha256, rowA!.integritySha256, "mudar uma coluna muda o hash");

  // O payload tem exatamente as colunas do catálogo, com o valor como veio.
  assert.deepEqual(Object.keys(rowA!.payload).sort(), [...COLUMNS_BY_TABLE.get("vistoria1")!].sort());
  assert.equal(rowA!.payload.vi_obs, "TEXTO SINTETICO");
  assert.equal(rowA!.payload.vi_es, "E");
});
