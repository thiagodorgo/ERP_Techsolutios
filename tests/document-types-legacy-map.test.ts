import assert from "node:assert/strict";
import test from "node:test";

import {
  assertMappedPaymentMethodsValid,
  mapLegacyDocumentType,
  mapLegacyDocumentTypes,
  mapLegacyDocumentTypeShortName,
  normalizeLegacyShortName,
  partitionLegacyDocumentTypes,
  type LegacyDocumentTypeInput,
} from "../src/modules/document-types/legacy-document-type-map.js";
import { LEGACY_DOCUMENT_TYPES } from "../src/modules/document-types/legacy-document-type-fixture.js";

test("fixture inventada tem exatamente 14 formas (a contagem do insumo tipo_docto.dc_id)", () => {
  assert.equal(LEGACY_DOCUMENT_TYPES.length, 14);
  const ids = new Set(LEGACY_DOCUMENT_TYPES.map((item) => item.legacyId));
  assert.equal(ids.size, 14, "legacyId único para cada linha da fixture");
});

test("mapLegacyDocumentTypeShortName: siglas aprovadas → meio fixo (PX pix, BL boleto, CC/CD/CF card, CH check)", () => {
  assert.equal(mapLegacyDocumentTypeShortName("PX"), "pix");
  assert.equal(mapLegacyDocumentTypeShortName("BL"), "boleto");
  assert.equal(mapLegacyDocumentTypeShortName("CC"), "card");
  assert.equal(mapLegacyDocumentTypeShortName("CD"), "card");
  assert.equal(mapLegacyDocumentTypeShortName("CF"), "card");
  assert.equal(mapLegacyDocumentTypeShortName("CH"), "check");
});

test("mapLegacyDocumentTypeShortName: sem correspondência → null (área de espera, nunca chuta meio)", () => {
  assert.equal(mapLegacyDocumentTypeShortName("BN"), null, "BN é Bonificação no cadastro medido, não boleto");
  assert.equal(mapLegacyDocumentTypeShortName("CN"), null);
  assert.equal(mapLegacyDocumentTypeShortName("DC"), null);
  assert.equal(mapLegacyDocumentTypeShortName("DN"), null);
  assert.equal(mapLegacyDocumentTypeShortName("DP"), null);
  assert.equal(mapLegacyDocumentTypeShortName("FT"), null);
  assert.equal(mapLegacyDocumentTypeShortName("PR"), null);
  assert.equal(mapLegacyDocumentTypeShortName("VA"), null);
  assert.equal(mapLegacyDocumentTypeShortName(""), null);
});

test("normalizeLegacyShortName: minúscula, acento e espaços extras não mudam o resultado (px → PX)", () => {
  assert.equal(normalizeLegacyShortName("px"), "PX");
  assert.equal(normalizeLegacyShortName("  px  "), "PX");
  assert.equal(normalizeLegacyShortName("PÉ"), "PE");
  assert.equal(mapLegacyDocumentTypeShortName("px"), "pix");
});

test("mapLegacyDocumentType: apagado COM correspondência vira status deleted (histórico payment_method NOT NULL)", () => {
  const deleted: LegacyDocumentTypeInput = { legacyId: 99, code: 99, description: "Cheque extinto", shortName: "CH", deleted: true };
  assert.deepEqual(mapLegacyDocumentType(deleted), { input: deleted, paymentMethod: "check", status: "deleted" });
});

test("mapLegacyDocumentType: apagado SEM correspondência vai para a área de espera (nunca chuta meio)", () => {
  const deletedUnknown: LegacyDocumentTypeInput = { legacyId: 100, code: 100, description: "Forma desconhecida", shortName: "ZZ", deleted: true };
  assert.deepEqual(mapLegacyDocumentType(deletedUnknown), { input: deletedUnknown, paymentMethod: null, status: "unmatched" });
});

test("a fixture inteira mapeia: 6 matched, 8 unmatched (área de espera), 0 deleted", () => {
  const mappings = mapLegacyDocumentTypes(LEGACY_DOCUMENT_TYPES);
  const { matched, unmatched, deleted } = partitionLegacyDocumentTypes(mappings);
  assert.equal(matched.length, 6);
  assert.equal(unmatched.length, 8);
  assert.equal(deleted.length, 0);
  assert.equal(matched.length + unmatched.length + deleted.length, 14);
});

test("todo meio derivado é um dos 6 meios FIXOS do ERP (guard de sanidade)", () => {
  const mappings = mapLegacyDocumentTypes(LEGACY_DOCUMENT_TYPES);
  assertMappedPaymentMethodsValid(mappings);
  const fixed = ["cash", "pix", "boleto", "card", "transfer", "check"];
  for (const mapping of mappings) {
    if (mapping.paymentMethod !== null) {
      assert.ok(fixed.includes(mapping.paymentMethod), `meio inválido: ${mapping.paymentMethod}`);
    }
  }
});
