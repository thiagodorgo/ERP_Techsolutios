import assert from "node:assert/strict";
import test from "node:test";

import { importGeographicCatalog } from "../src/modules/registry/geographic-codes/geographic-code.import.js";

const IBGE = [
  { code: "3550308", name: "São Paulo", uf: "SP" },
  { code: "3304557", name: "Rio de Janeiro", uf: "RJ" },
  { code: "4106902", name: "Curitiba", uf: "PR" },
];

const UFS = [
  { code: "35", name: "São Paulo", uf: "SP" },
  { code: "33", name: "Rio de Janeiro", uf: "RJ" },
  { code: "41", name: "Paraná", uf: "PR" },
];

test("catálogo global: 3 municípios + 3 UFs, versão do catálogo, nunca atendidos", () => {
  const result = importGeographicCatalog({ municipalities: IBGE, ufs: UFS, attendedCities: [], attendedUfs: [], version: "2025" });
  assert.equal(result.global.length, 6);
  assert.equal(result.global.filter((row) => row.kind === "MUNICIPIO").length, 3);
  assert.equal(result.global.filter((row) => row.kind === "UF").length, 3);
  for (const row of result.global) {
    assert.equal(row.version, "2025");
    assert.equal(row.isAttended, false);
    assert.equal(row.tenantId, undefined);
  }
  assert.equal(result.held.length, 0);
});

test("cidade atendida com cid_cod vazio casa por nome+UF e herda o código IBGE", () => {
  const result = importGeographicCatalog({
    municipalities: IBGE,
    ufs: UFS,
    attendedCities: [{ name: "São Paulo", uf: "SP", cidCod: "" }],
    attendedUfs: [],
    version: "2025",
  });
  assert.equal(result.attended.length, 1);
  assert.equal(result.attended[0]!.code, "3550308");
  assert.equal(result.attended[0]!.isAttended, true);
  assert.equal(result.held.length, 0);
});

test("área de espera: cid_cod vazio sem casamento exato → empty_code com sugestão fuzzy", () => {
  const result = importGeographicCatalog({
    municipalities: IBGE,
    ufs: UFS,
    attendedCities: [{ name: "Sao Paulo", uf: "SP", cidCod: "" }],
    attendedUfs: [],
    version: "2025",
  });
  assert.equal(result.attended.length, 0);
  assert.equal(result.held.length, 1);
  assert.equal(result.held[0]!.reason, "empty_code");
  assert.equal(result.held[0]!.source, "cidades");
  assert.equal(result.held[0]!.suggestion?.code, "3550308");
});

test("área de espera: grafia divergente com código de origem → name_mismatch", () => {
  const result = importGeographicCatalog({
    municipalities: IBGE,
    ufs: UFS,
    attendedCities: [{ name: "Rio de Janero", uf: "RJ", cidCod: "9999999" }],
    attendedUfs: [],
    version: "2025",
  });
  assert.equal(result.attended.length, 0);
  assert.equal(result.held.length, 1);
  assert.equal(result.held[0]!.reason, "name_mismatch");
  assert.equal(result.held[0]!.legacyCode, "9999999");
});

test("área de espera: uf_atendida 28×27 → linha excedente vira extra_uf", () => {
  const result = importGeographicCatalog({
    municipalities: IBGE,
    ufs: UFS,
    attendedCities: [],
    attendedUfs: [{ uf: "SP" }, { uf: "RJ" }, { uf: "PR" }, { uf: "XX" }],
    version: "2025",
  });
  assert.equal(result.held.length, 1);
  assert.equal(result.held[0]!.reason, "extra_uf");
  assert.equal(result.held[0]!.uf, "XX");
});

test("cada UF atendida válida gera marca tenant-scoped; somente a excedente vai para espera", () => {
  const result = importGeographicCatalog({
    municipalities: IBGE,
    ufs: UFS,
    attendedCities: [],
    attendedUfs: [{ uf: "SP" }, { uf: "RJ" }, { uf: "PR" }, { uf: "XX" }],
    version: "2025",
  });
  assert.deepEqual(
    result.attended.map((row) => ({ kind: row.kind, code: row.code, uf: row.uf, isAttended: row.isAttended })),
    [
      { kind: "UF", code: "35", uf: "SP", isAttended: true },
      { kind: "UF", code: "33", uf: "RJ", isAttended: true },
      { kind: "UF", code: "41", uf: "PR", isAttended: true },
    ],
  );
  assert.deepEqual(result.held.map((entry) => entry.uf), ["XX"]);
});
// --- Cardinalidades reais do aceite (B-LEG-M12-01): 5.564 municípios + 27 UFs + 11 cidades atendidas. ---
function syntheticIbgeCatalog() {
  const municipalities = Array.from({ length: 5564 }, (_, i) => ({
    code: String(1000000 + i),
    name: `Municipio ${String(i + 1).padStart(5, "0")}`,
    uf: "SP",
  }));
  const siglas = Array.from({ length: 27 }, (_, i) => String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));
  const ufs = Array.from({ length: 27 }, (_, i) => ({ code: String(11 + i), name: `UF ${i + 1}`, uf: siglas[i]! }));
  const attendedCities = municipalities.slice(0, 11).map((m) => ({ name: m.name, uf: m.uf, cidCod: "" }));
  return { municipalities, ufs, attendedCities };
}

test("catálogo real: 5.564 municípios + 27 UFs globais; 11 cidades atendidas casam sem área de espera", () => {
  const { municipalities, ufs, attendedCities } = syntheticIbgeCatalog();
  const result = importGeographicCatalog({ municipalities, ufs, attendedCities, attendedUfs: [], version: "2026" });
  assert.equal(result.global.length, 5564 + 27);
  assert.equal(result.global.filter((r) => r.kind === "MUNICIPIO").length, 5564);
  assert.equal(result.global.filter((r) => r.kind === "UF").length, 27);
  assert.equal(result.attended.length, 11);
  assert.equal(result.held.length, 0);
  for (const row of result.global) assert.equal(row.tenantId, undefined);
});
