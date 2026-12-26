// B-LEG-M01-12a — contrato de carga `m01_load@1` (T-01, T-02, T-03, T-05). Só memória: nenhum banco, nenhuma rede.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compileM01ColumnContract,
  compileM01StatusMap,
  composeM01SourceInstant,
  decideM01VehicleRow,
  M01_COLUMN_CSV_HEADER,
  M01_EXPECTED_CLASS_COUNTS,
  M01_HOLD_REASONS,
  M01_MODE_A_STATUS_CODES,
  M01_STATUS_CSV_HEADER,
  M01LoadContractError,
  nextM01CalendarDay,
  parseM01Delimited,
  parseM01LegacyDate,
  resolveM01ReentryEntryDate,
  splitM01RowByDestination,
  validateM01ColumnContract,
  type M01DecisionContext,
  type M01SchemaFields,
  type M01VehicleRow,
} from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { LEGACY_DICTIONARY_EXPECTED_COUNTS, LegacyDictionaryError } from "../src/modules/legacy-import/dictionaries/index.js";
import { LEGACY_IMPORT_ISSUE_CODES } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { IMPOUND_STATUSES } from "../src/modules/impound/impound.types.js";

const COLUMNS_CSV = "docs/migracao-legado/m01/colunas.csv";
const STATES_CSV = "docs/migracao-legado/m01/estados.csv";
const CONTRACT_MD = "docs/migracao-legado/m01/contrato.md";
const FIXTURE = "tests/fixtures/legacy-m01/m01-sintetico.json";

type FixtureVehicle = M01VehicleRow & { readonly expect: Record<string, unknown> };
type Fixture = {
  readonly actorTenantId: string;
  readonly ceiling: string;
  readonly yards: Record<string, string>;
  readonly testYards: string[];
  readonly branches: Record<string, string>;
  readonly vehicles: FixtureVehicle[];
};

const read = (file: string): string => readFileSync(file, "utf8");
const columnRows = (): Record<string, string>[] => parseM01Delimited(read(COLUMNS_CSV), M01_COLUMN_CSV_HEADER);
const statusRows = (): Record<string, string>[] => parseM01Delimited(read(STATES_CSV), M01_STATUS_CSV_HEADER);
const fixture = (): Fixture => JSON.parse(read(FIXTURE)) as Fixture;

function schemaFields(): M01SchemaFields {
  const fields = new Map<string, Set<string>>();
  let current: Set<string> | null = null;
  for (const line of read("prisma/schema.prisma").split(/\r?\n/)) {
    const model = /^model\s+(\w+)\s*\{/.exec(line);
    if (model) {
      current = new Set();
      fields.set(model[1]!, current);
      continue;
    }
    if (/^\}/.test(line)) {
      current = null;
      continue;
    }
    const field = /^\s+([a-z_][a-z0-9_]*)\s+\S/.exec(line);
    if (current && field) current.add(field[1]!);
  }
  return fields;
}

function context(fx: Fixture): M01DecisionContext {
  return {
    actorTenantId: fx.actorTenantId,
    statusMap: compileM01StatusMap(statusRows()),
    yardMap: new Map(Object.entries(fx.yards)),
    testYardKeys: new Set(fx.testYards),
    branchMap: new Map(Object.entries(fx.branches)),
    ceiling: fx.ceiling,
  };
}

test("T-01 colunas.csv cobre exatamente as 217 colunas do M01, 18 tabelas, classes 91/81/16/29, sem destino vazio", () => {
  const rows = columnRows();
  assert.equal(rows.length, 217);
  assert.equal(new Set(rows.map((row) => row.item_id)).size, 217);
  assert.equal(new Set(rows.map((row) => row.source_table)).size, 18);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.study_class!] = (counts[row.study_class!] ?? 0) + 1;
  assert.deepEqual(counts, { trabalho: 91, correspondencia: 81, historico: 16, sem_destino: 29 });
  assert.deepEqual({ ...M01_EXPECTED_CLASS_COUNTS }, { trabalho: 91, correspondencia: 81, historico: 16, sem_destino: 29 });
  // Todo destino "Modelo.campo" existe no schema da ref; destino de bloco ainda fora da main é `pending:` e bloqueia.
  assert.deepEqual(validateM01ColumnContract(rows, { schemaFields: schemaFields() }), []);
  const compiled = compileM01ColumnContract(rows, { schemaFields: schemaFields() });
  assert.equal(compiled.size, 217);
  for (const row of rows) {
    assert.ok(row.destination_kind!.split("|").includes("private_archive"), `${row.item_id} sem original preservado`);
    assert.notEqual(row.destination_field!.trim(), "", `${row.item_id} sem destino`);
  }
});

test("T-01 controle: tirar, duplicar ou esvaziar uma linha do CSV é erro de cobertura", () => {
  const rows = columnRows();
  const without = rows.filter((row) => row.item_id !== "veiculos.ve_status");
  assert.ok(validateM01ColumnContract(without).includes("missing_column:veiculos.ve_status"));
  assert.throws(() => compileM01ColumnContract(without), (error: unknown) => error instanceof M01LoadContractError
    && error.problems.includes("missing_column:veiculos.ve_status") && error.problems.includes("row_count:216"));
  const duplicated = [...rows, rows[0]!];
  assert.ok(validateM01ColumnContract(duplicated).includes(`duplicate:${rows[0]!.item_id}`));
  const emptied = rows.map((row) => (row.item_id === "patios.pa_s2p_token" ? { ...row, destination_kind: "", destination_field: "" } : row));
  const problems = validateM01ColumnContract(emptied);
  assert.ok(problems.includes("destination_empty:patios.pa_s2p_token"));
  assert.ok(problems.includes("destination_field_empty:patios.pa_s2p_token"));
  const dropped = rows.map((row) => (row.item_id === "veiculos.ve_veic_local_chave" ? { ...row, destination_kind: "structure_only" } : row));
  assert.ok(validateM01ColumnContract(dropped).includes("raw_not_preserved:veiculos.ve_veic_local_chave"));
  const ghostField = rows.map((row) => (row.item_id === "veiculos.ve_veic_lacre" ? { ...row, destination_field: "ImpoundProcess.campo_inexistente" } : row));
  assert.ok(validateM01ColumnContract(ghostField, { schemaFields: schemaFields() })
    .includes("schema_field_missing:veiculos.ve_veic_lacre:ImpoundProcess.campo_inexistente"));
});

test("T-02 estados.csv tem os 23 códigos do domínio, cruzado com LEGACY_DICTIONARY_EXPECTED_COUNTS.status_veiculos", () => {
  const rows = statusRows();
  assert.equal(rows.length, 23);
  assert.equal(rows.length, LEGACY_DICTIONARY_EXPECTED_COUNTS.status_veiculos);
  assert.deepEqual(rows.map((row) => Number(row.sv_id)), Array.from({ length: 23 }, (_, index) => index + 1));
  const map = compileM01StatusMap(rows);
  assert.equal(map.size, 23);
  for (const entry of map.values()) {
    if (entry.impoundStatus !== null) assert.ok((IMPOUND_STATUSES as readonly string[]).includes(entry.impoundStatus), entry.code);
    if (entry.holdReason !== null) assert.ok(entry.holdReason in M01_HOLD_REASONS, entry.code);
  }
  for (const issueCode of Object.values(M01_HOLD_REASONS)) assert.ok((LEGACY_IMPORT_ISSUE_CODES as readonly string[]).includes(issueCode));
  assert.deepEqual([...map.values()].filter((entry) => entry.modeA).map((entry) => entry.code).sort(), [...M01_MODE_A_STATUS_CODES].sort());
  // Os seis códigos do domínio sem ocorrência no dump de 18/11 ficam em reserva → espera.
  assert.deepEqual([...map.values()].filter((entry) => entry.holdReason === "codigo_sem_ocorrencia").map((entry) => entry.code), ["2", "3", "4", "14", "19", "22"]);
  // Controle: 22 linhas → o compilador de dicionário do PRODUTO lança erro de contagem.
  assert.throws(() => compileM01StatusMap(rows.slice(1)), (error: unknown) => error instanceof LegacyDictionaryError
    && /status_veiculos:expected_23_rows_received_22/.test(error.message));
  // Controle: um código fora do modo A declarado como trabalho viola a §8-D1 opção C.
  const forged = rows.map((row) => (row.sv_id === "21" ? { ...row, classe_com_saida: "trabalho", classe_sem_saida: "trabalho" } : row));
  assert.throws(() => compileM01StatusMap(forged), (error: unknown) => error instanceof M01LoadContractError
    && error.problems.includes("outside_a_rule:21"));
});

test("T-02 cada código atravessa o de-para: modo A → trabalho; fora do A com saída → histórico; sem saída/sem situação → espera", () => {
  const fx = fixture();
  const ctx = context(fx);
  const seen = new Set<string>();
  for (const vehicle of fx.vehicles) {
    const decision = decideM01VehicleRow(vehicle, ctx);
    for (const [key, expected] of Object.entries(vehicle.expect)) {
      assert.deepEqual((decision as Record<string, unknown>)[key], expected, `${vehicle.sourceKey}.${key}`);
    }
    assert.equal(decision.tenantId, fx.actorTenantId);
    if (typeof vehicle.status === "string" && /^\d+$/.test(vehicle.status)) seen.add(String(Number(vehicle.status)));
  }
  assert.equal([...seen].filter((code) => Number(code) >= 1 && Number(code) <= 23).length, 23);
  const byKey = new Map(fx.vehicles.map((vehicle) => [vehicle.sourceKey, decideM01VehicleRow(vehicle, ctx)]));
  assert.equal(byKey.get("V-05-S")!.kind, "hold", "saída física com situação aberta espera conferência");
  assert.equal(byKey.get("V-21-N")!.kind, "hold");
  assert.equal(byKey.get("V-NULO")!.kind, "hold");
});

test("T-03 datas inválidas/ausentes e pátio de teste não viram processo vivo; o retorno traz o motivo e preserva o original", () => {
  const fx = fixture();
  const ctx = context(fx);
  for (const key of ["V-ENTRADA-0000", "V-ENTRADA-1899", "V-ENTRADA-1970", "V-ENTRADA-VAZIA", "V-ENTRADA-30FEV", "V-ENTRADA-1434",
    "V-ENTRADA-9930", "V-ENTRADA-TEXTO", "V-ENTRADA-NULA", "V-PATIO-TESTE", "V-PATIO-TESTE-HIST"]) {
    const decision = decideM01VehicleRow(fx.vehicles.find((vehicle) => vehicle.sourceKey === key)!, ctx);
    assert.equal(decision.kind, "hold", key);
    if (decision.kind !== "hold") continue;
    assert.equal(decision.originalPreserved, true);
    assert.ok((LEGACY_IMPORT_ISSUE_CODES as readonly string[]).includes(decision.issueCode));
    assert.equal(decision.recordClass, key.startsWith("V-PATIO-TESTE") ? "test" : "historical");
  }
  assert.deepEqual(parseM01LegacyDate("0000-00-00", "2026-11-18"), { kind: "invalid", code: "impossible_calendar" });
  assert.deepEqual(parseM01LegacyDate("1970-01-01", "2026-11-18"), { kind: "invalid", code: "implausible" });
  assert.deepEqual(parseM01LegacyDate("2026-11-19", "2026-11-18"), { kind: "invalid", code: "implausible" });
  assert.deepEqual(parseM01LegacyDate(null, "2026-11-18"), { kind: "absent" });
  assert.deepEqual(parseM01LegacyDate("   ", "2026-11-18"), { kind: "absent" });
  assert.deepEqual(parseM01LegacyDate("2024-02-29", "2026-11-18"), { kind: "valid", civilDate: "2024-02-29" });
});

test("T-03 fuso de origem e virada de dia: a data civil não muda, o instante vai a UTC", () => {
  assert.deepEqual(composeM01SourceInstant("2026-03-10", "23:30"), {
    civilDate: "2026-03-10",
    instantUtc: "2026-03-11T02:30:00.000Z",
    timeSource: "legacy_time",
  });
  // Horário de verão antigo (UTC-2) — o fuso vem da base de fusos, nunca de deslocamento fixo.
  assert.equal(composeM01SourceInstant("2018-01-15", "10:00").instantUtc, "2018-01-15T12:00:00.000Z");
  assert.deepEqual(composeM01SourceInstant("2026-03-10", null), {
    civilDate: "2026-03-10",
    instantUtc: "2026-03-10T03:00:00.000Z",
    timeSource: "date_only",
  });
  const fx = fixture();
  const decision = decideM01VehicleRow({ ...fx.vehicles[0]!, status: "5", exitDate: null, entryTime: "23:59" }, context(fx));
  assert.equal(decision.kind, "work");
  if (decision.kind === "work") assert.deepEqual([decision.entry.civilDate, decision.entry.instantUtc], ["2026-03-10", "2026-03-11T02:59:00.000Z"]);
});

test("T-03 reentrada vinculada usa o dia seguinte à saída; data explícita prevalece; passagem duplicada vai à espera", () => {
  const ceiling = "2026-11-18";
  assert.deepEqual(resolveM01ReentryEntryDate({ explicitEntryDate: null, linkedPreviousPassages: [{ sourceKey: "V-A", exitDate: "2026-02-28" }], plateOnlyMatches: 0, ceiling }),
    { kind: "default_next_day", civilDate: "2026-03-01", previousSourceKey: "V-A" });
  assert.equal(nextM01CalendarDay("2024-02-28"), "2024-02-29");
  assert.equal(nextM01CalendarDay("2025-12-31"), "2026-01-01");
  assert.deepEqual(resolveM01ReentryEntryDate({ explicitEntryDate: "2026-03-05", linkedPreviousPassages: [{ sourceKey: "V-A", exitDate: "2026-02-28" }], plateOnlyMatches: 0, ceiling }),
    { kind: "explicit", civilDate: "2026-03-05" });
  assert.deepEqual(resolveM01ReentryEntryDate({ explicitEntryDate: "", linkedPreviousPassages: [], plateOnlyMatches: 0, ceiling }),
    { kind: "no_default", reason: "first_passage" });
  assert.deepEqual(resolveM01ReentryEntryDate({ explicitEntryDate: "", linkedPreviousPassages: [{ sourceKey: "V-A", exitDate: "0000-00-00" }], plateOnlyMatches: 0, ceiling }),
    { kind: "no_default", reason: "previous_exit_unknown" });
  assert.deepEqual(resolveM01ReentryEntryDate({ explicitEntryDate: null, linkedPreviousPassages: [{ sourceKey: "V-A", exitDate: "2026-01-02" }, { sourceKey: "V-B", exitDate: "2026-02-02" }], plateOnlyMatches: 0, ceiling }),
    { kind: "hold", reason: "vinculo_ambiguo" });
  // Placa isolada nunca é chave: só a placa casando não vincula.
  assert.deepEqual(resolveM01ReentryEntryDate({ explicitEntryDate: null, linkedPreviousPassages: [], plateOnlyMatches: 1, ceiling }),
    { kind: "hold", reason: "vinculo_ambiguo" });
});

test("T-05 contrato sem segredo, dado pessoal, caminho local ou host; coluna privada não sai em projeção pública", () => {
  const artifacts = [COLUMNS_CSV, STATES_CSV, CONTRACT_MD, FIXTURE, "src/modules/legacy-import/contracts/m01-load-contract.ts"]
    .map((file) => read(file)).join("\n");
  const windowsHome = new RegExp(["[A-Za-z]:", String.raw`[\\/]`, "Users", String.raw`[\\/]`].join(""), "i");
  assert.doesNotMatch(artifacts, windowsHome);
  assert.doesNotMatch(artifacts, /\bAKIA[0-9A-Z]{16}\b/);
  assert.doesNotMatch(artifacts, /-----BEGIN [A-Z ]*PRIVATE KEY-----/);
  assert.doesNotMatch(artifacts, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(artifacts, /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/);
  assert.doesNotMatch(artifacts, /\b(?:s3|gs):\/\//i);
  assert.doesNotMatch(artifacts, /https?:\/\//i);
  assert.doesNotMatch(artifacts, /\bpatiosul\b/i);

  const contract = compileM01ColumnContract(columnRows());
  const split = splitM01RowByDestination(contract, "patios", {
    pa_id: "PA-1",
    pa_descricao: "Pátio fictício",
    pa_s2p_token: "TOKEN-FICTICIO-NAO-EXPOR",
    pa_s2p_secretkey: "SEGREDO-FICTICIO-NAO-EXPOR",
    pa_url_cameras: "endereco-ficticio-de-camera",
    coluna_de_outro_modulo: "x",
  });
  assert.deepEqual(split.privateArchiveOnlyColumns, ["pa_s2p_secretkey", "pa_s2p_token", "pa_url_cameras"]);
  assert.deepEqual(split.outsideM01Columns, ["coluna_de_outro_modulo"]);
  const exposed = JSON.stringify(split);
  assert.doesNotMatch(exposed, /NAO-EXPOR|endereco-ficticio-de-camera/);
  assert.deepEqual(Object.keys(split.live).sort(), ["pa_descricao", "pa_id"]);
  const pii = splitM01RowByDestination(contract, "veiculos_adicional", { vea_comprador_email: "comprador-ficticio", vea_comprador_rg: "RG-FICTICIO" });
  assert.deepEqual(pii.live, {});
  assert.deepEqual(pii.privateArchiveOnlyColumns, ["vea_comprador_email", "vea_comprador_rg"]);
  assert.throws(() => splitM01RowByDestination(contract, "tabela_inexistente", {}), M01LoadContractError);

  // Organização vem do ator: nenhum campo da linha muda o tenant da decisão.
  const fx = fixture();
  const decision = decideM01VehicleRow({ ...fx.vehicles[0]!, companyKey: "22222222-2222-4222-8222-222222222222" }, context(fx));
  assert.equal(decision.tenantId, fx.actorTenantId);
});
