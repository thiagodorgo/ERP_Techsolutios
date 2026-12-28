import assert from "node:assert/strict";
import test from "node:test";
import { projectHistoricalDfe } from "../src/modules/auction/auction-pickup-report-history-dfe.js";
import type { LegacyArchivePayloadFor } from "../src/modules/legacy-archive/legacy-archive.types.js";

const cutover = "2026-12-27";
const vehicle = {
  ve_tipo_dfe: "NF-e",
  ve_num_dfe: "000123",
  ve_data_dfe: "2024-02-29 00:00:00",
  ve_chave_dfe: "chave",
  fiscal_number: "999",
  status: "authorized",
  xml: "<xml/>",
  link: "https://example.invalid",
  content_ref: "privado",
} satisfies LegacyArchivePayloadFor<"veiculos"> & Record<string, string>;

test("E-16: projeta somente o DF-e do veículo mesmo com número fiscal divergente", () => {
  assert.deepEqual(projectHistoricalDfe(vehicle, cutover), {
    type: "NF-e", number: "000123", issuedAt: new Date("2024-02-29T00:00:00Z"), status: null,
  });
});

test("E-16: preserva número isolado e explicita ausência total", () => {
  const partial = { ...vehicle, ve_tipo_dfe: null, ve_data_dfe: null };
  assert.deepEqual(projectHistoricalDfe(partial, cutover), {
    type: null, number: "000123", issuedAt: null, status: null,
  });
  assert.equal(projectHistoricalDfe({ ...partial, ve_num_dfe: " " }, cutover), null);
  assert.equal(projectHistoricalDfe({}, cutover), null);
});

test("E-16: data impossível ou posterior ao corte fica nula sem perder o tipo", () => {
  for (const ve_data_dfe of ["2023-02-29", "2026-12-28"]) {
    assert.deepEqual(projectHistoricalDfe({ ve_tipo_dfe: "CT-e", ve_data_dfe }, cutover), {
      type: "CT-e", number: null, issuedAt: null, status: null,
    });
  }
});
