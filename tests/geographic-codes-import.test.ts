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