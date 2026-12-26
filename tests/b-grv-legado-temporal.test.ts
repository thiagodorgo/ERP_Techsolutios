// B-GRV-LEGADO-TEMPORAL — virada do horário de verão em datas date-only e horas do vão (2016–2018).
// Só memória: nenhum banco, nenhuma rede. Os instantes esperados são fixos no fuso explicitado por
// `Intl.DateTimeFormat(..., { timeZone: "America/Sao_Paulo" })`; nada depende do fuso da máquina.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compileM01StatusMap,
  composeM01SourceInstant,
  decideM01VehicleRow,
  M01_STATUS_CSV_HEADER,
  m01LegacyWallTimeExists,
  parseM01Delimited,
  type M01DecisionContext,
} from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { legacyCallInstant } from "../src/modules/legacy-import/importers/m09.js";
import { resolveLegacyWallClock } from "../src/modules/legacy-import/legacy-wall-clock.js";
import { parseLegacyArchiveFilters } from "../src/modules/legacy-archive/legacy-archive.validators.js";

const STATES_CSV = "docs/migracao-legado/m01/estados.csv";
const FIXTURE = "tests/fixtures/legacy-m01/m01-sintetico.json";

const read = (file: string): string => readFileSync(file, "utf8");

/** Data civil em São Paulo do instante — propriedade que nenhum teste deixa de medir. */
function spDate(instantUtc: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instantUtc));
}

type Fixture = {
  readonly actorTenantId: string;
  readonly ceiling: string;
  readonly yards: Record<string, string>;
  readonly testYards: string[];
  readonly branches: Record<string, string>;
  readonly vehicles: { readonly sourceKey: string; readonly status: unknown; readonly entryDate?: unknown; readonly entryTime?: unknown }[];
};

function fx(): Fixture {
  return JSON.parse(read(FIXTURE)) as Fixture;
}

function m01Context(): M01DecisionContext {
  const fixture = fx();
  return {
    actorTenantId: fixture.actorTenantId,
    statusMap: compileM01StatusMap(parseM01Delimited(read(STATES_CSV), M01_STATUS_CSV_HEADER)),
    yardMap: new Map(Object.entries(fixture.yards)),
    testYardKeys: new Set(fixture.testYards),
    branchMap: new Map(Object.entries(fixture.branches)),
    ceiling: fixture.ceiling,
  };
}

test("B-GRV-LEGADO-TEMPORAL T-01 data sem hora no começo do verão é o primeiro instante do dia (2016, 2017, 2018)", () => {
  for (const [civilDate, instantUtc] of [
    ["2016-10-16", "2016-10-16T03:00:00.000Z"],
    ["2017-10-15", "2017-10-15T03:00:00.000Z"],
    ["2018-11-04", "2018-11-04T03:00:00.000Z"],
  ] as const) {
    assert.deepEqual(composeM01SourceInstant(civilDate, null), {
      civilDate,
      instantUtc,
      timeSource: "date_only",
    });
    assert.equal(spDate(instantUtc), civilDate, "data em São Paulo é a data civil");
  }
});

test("B-GRV-LEGADO-TEMPORAL T-02 hora no vão é reconhecida e o instante fica no dia civil", () => {
  assert.equal(m01LegacyWallTimeExists("2018-11-04", "00:00"), false);
  assert.equal(m01LegacyWallTimeExists("2018-11-04", "00:30"), false);
  assert.equal(m01LegacyWallTimeExists("2018-11-04", "00:59"), false);
  assert.equal(m01LegacyWallTimeExists("2018-11-04", "01:00"), true);
  assert.equal(m01LegacyWallTimeExists("2018-11-04", null), true);
  assert.equal(m01LegacyWallTimeExists("2023-04-10", "14:30"), true);
  const gapped = resolveLegacyWallClock(2018, 11, 4, 0, 30, 0, "America/Sao_Paulo");
  assert.equal(gapped.exists, false);
  assert.equal(new Date(gapped.instantMs).toISOString(), "2018-11-04T03:30:00.000Z");
  assert.equal(spDate(new Date(gapped.instantMs).toISOString()), "2018-11-04");
});

test("B-GRV-LEGADO-TEMPORAL T-04 M01 entrada com hora inexistente vira data sem hora do mesmo dia", () => {
  const decision = decideM01VehicleRow(
    // Sem data de saída: situação aberta com saída registrada vai à espera antes de a entrada ser lida.
    { ...fx().vehicles[0], status: "5", entryDate: "2018-11-04", entryTime: "00:30", exitDate: null },
    m01Context(),
  );
  assert.equal(decision.kind, "work");
  if (decision.kind === "work") {
    assert.deepEqual(decision.entry, {
      civilDate: "2018-11-04",
      instantUtc: "2018-11-04T03:00:00.000Z",
      timeSource: "date_only",
    });
    assert.equal(spDate(decision.entry.instantUtc), "2018-11-04");
  }
});

test("B-GRV-LEGADO-TEMPORAL T-05 M09 chamada com hora inexistente vai à espera", () => {
  assert.equal(legacyCallInstant("2018-11-04", "00:30"), null);
  assert.equal(legacyCallInstant("2017-10-15", "00:00"), null);
  const firstInstant = legacyCallInstant("2018-11-04", "01:00");
  assert.equal(firstInstant?.toISOString(), "2018-11-04T03:00:00.000Z");
  assert.equal(spDate(firstInstant!.toISOString()), "2018-11-04");
});

test("B-GRV-LEGADO-TEMPORAL T-06 filtro do acervo usa o limite real do dia", () => {
  const from = parseLegacyArchiveFilters({ screen: "yard", source_table: "status_veiculos", business_date_from: "2018-11-04" });
  const to = parseLegacyArchiveFilters({ screen: "yard", source_table: "status_veiculos", business_date_to: "2018-11-03" });
  assert.equal(from.businessDateFrom?.toISOString(), "2018-11-04T03:00:00.000Z");
  assert.equal(to.businessDateTo?.toISOString(), "2018-11-04T03:00:00.000Z");
  assert.equal(spDate(from.businessDateFrom!.toISOString()), "2018-11-04");
  assert.equal(spDate(to.businessDateTo!.toISOString()), "2018-11-04");

  const summer = parseLegacyArchiveFilters({ screen: "yard", source_table: "status_veiculos", business_date_from: "2018-12-01" });
  assert.equal(summer.businessDateFrom?.toISOString(), "2018-12-01T02:00:00.000Z");
  assert.equal(spDate(summer.businessDateFrom!.toISOString()), "2018-12-01");

  const control = parseLegacyArchiveFilters({ screen: "yard", source_table: "status_veiculos", business_date_from: "2026-01-01" });
  assert.equal(control.businessDateFrom?.toISOString(), "2026-01-01T03:00:00.000Z");
  assert.equal(spDate(control.businessDateFrom!.toISOString()), "2026-01-01");
});

test("B-GRV-LEGADO-TEMPORAL T-07 fora do vão nada muda (controles e hora repetida do fim do verão)", () => {
  // 2023-04-10 (sem verão, UTC-3)
  assert.equal(composeM01SourceInstant("2023-04-10", null).instantUtc, "2023-04-10T03:00:00.000Z");
  assert.equal(legacyCallInstant("2023-04-10", "00:00")?.toISOString(), "2023-04-10T03:00:00.000Z");
  assert.equal(new Date(resolveLegacyWallClock(2023, 4, 10, 0, 0, 0, "America/Sao_Paulo").instantMs).toISOString(), "2023-04-10T03:00:00.000Z");

  // 2026-03-10 23:30 (virada de dia normal, sem verão)
  assert.equal(composeM01SourceInstant("2026-03-10", "23:30").instantUtc, "2026-03-11T02:30:00.000Z");
  assert.equal(legacyCallInstant("2026-03-10", "23:30")?.toISOString(), "2026-03-11T02:30:00.000Z");
  assert.equal(new Date(resolveLegacyWallClock(2026, 3, 10, 23, 30, 0, "America/Sao_Paulo").instantMs).toISOString(), "2026-03-11T02:30:00.000Z");

  // 2018-11-04 01:00 (primeiro instante que existiu depois do salto)
  assert.equal(composeM01SourceInstant("2018-11-04", "01:00").instantUtc, "2018-11-04T03:00:00.000Z");
  assert.equal(legacyCallInstant("2018-11-04", "01:00")?.toISOString(), "2018-11-04T03:00:00.000Z");
  assert.equal(new Date(resolveLegacyWallClock(2018, 11, 4, 1, 0, 0, "America/Sao_Paulo").instantMs).toISOString(), "2018-11-04T03:00:00.000Z");

  // 2019-02-16 23:30 (hora repetida do fim do verão — primeira ocorrência, igual à ref)
  assert.equal(composeM01SourceInstant("2019-02-16", "23:30").instantUtc, "2019-02-17T01:30:00.000Z");
  assert.equal(legacyCallInstant("2019-02-16", "23:30")?.toISOString(), "2019-02-17T01:30:00.000Z");
  assert.equal(new Date(resolveLegacyWallClock(2019, 2, 16, 23, 30, 0, "America/Sao_Paulo").instantMs).toISOString(), "2019-02-17T01:30:00.000Z");

  // Propriedade: a data em São Paulo do instante é sempre a data civil de entrada (o dia UTC pode virar).
  for (const [civilDate, instantUtc] of [
    ["2023-04-10", "2023-04-10T03:00:00.000Z"],
    ["2026-03-10", "2026-03-11T02:30:00.000Z"],
    ["2018-11-04", "2018-11-04T03:00:00.000Z"],
    ["2019-02-16", "2019-02-17T01:30:00.000Z"],
  ] as const) {
    assert.equal(spDate(instantUtc), civilDate);
  }
});