import assert from "node:assert/strict";
import test from "node:test";

import {
  LEGACY_CREDENTIAL_REMOVED,
  LegacyArchiveDtoError,
  toLegacyArchiveRecordDto,
} from "../src/modules/legacy-archive/legacy-archive.dto.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { FINANCIAL_LEGACY_SOURCES } from "../src/modules/legacy-archive/legacy-archive.validators.js";

const baseRecord = {
  id: "record-synthetic-001",
  tenant_id: "tenant-synthetic-a",
  source_system: "patio_legacy",
  source_table: "token",
  source_key: "opaque-source-key",
  record_class: "historical",
  period_state: "closed",
  business_date: new Date("2026-01-02T03:04:05.000Z"),
  payload: { id: 1, nome: "Integração sintética", ativo: true },
  payload_schema_version: "token@1",
  content_ref: "private-content-reference",
  integrity_sha256: "a".repeat(64),
  import_batch_id: "batch-synthetic-001",
  imported_at: new Date("2026-02-03T04:05:06.000Z"),
  created_by: "actor-synthetic-001",
  updated_by: "actor-synthetic-001",
  created_at: new Date("2026-02-03T04:05:06.000Z"),
  updated_at: new Date("2026-02-03T04:05:06.000Z"),
};

test("B-LEG-M14-03 P1: DTO expõe somente a allowlist pública", () => {
  const dto = toLegacyArchiveRecordDto(baseRecord);
  const serialized = JSON.stringify(dto);

  assert.deepEqual(Object.keys(dto).sort(), [
    "businessDate",
    "deletedInSource",
    "id",
    "importedAt",
    "payload",
    "payloadSchemaVersion",
    "periodState",
    "recordClass",
    "sourceTable",
  ]);
  for (const forbidden of [
    "tenant_id",
    "source_key",
    "content_ref",
    "integrity_sha256",
    "import_batch_id",
    "created_by",
  ]) {
    assert.equal(serialized.includes(forbidden), false, `campo interno vazou: ${forbidden}`);
  }
});

test("B-LEG-M14-03 P2: credencial antiga usa somente o literal aprovado", () => {
  const dto = toLegacyArchiveRecordDto(baseRecord);

  assert.equal(dto.payload.token, LEGACY_CREDENTIAL_REMOVED);
  assert.equal(dto.payload.token, "credencial removida");
  assert.equal(JSON.stringify(dto).includes("private-content-reference"), false);
});

test("B-LEG-M14-03 P3: credencial de config é redigida sem destruir campo comum", () => {
  const dto = toLegacyArchiveRecordDto({
    ...baseRecord,
    source_table: "config",
    payload_schema_version: "config@1",
    payload: { id: 1, contador: 27 },
  });

  assert.equal(dto.payload.token_check_tudo, LEGACY_CREDENTIAL_REMOVED);
  assert.equal(dto.payload.contador, 27);
});

test("B-LEG-M14-12: corpo do webhook só aparece como rótulo na projeção", () => {
  const dto = toLegacyArchiveRecordDto({
    ...baseRecord,
    source_table: "webhook",
    payload_schema_version: "webhook@1",
    payload: { wh_id: 1, wh_referencia: "referencia-sintetica" },
  });
  assert.equal(dto.payload.wh_resposta, LEGACY_CREDENTIAL_REMOVED);
  assert.equal(JSON.stringify(dto).includes("access_token"), false);
});

test("B-LEG-M14-03 P4: conteúdo proibido aninhado falha fechado sem ecoar o valor", () => {
  const sentinel = "synthetic-sensitive-sentinel";
  let caught: unknown;
  try {
    toLegacyArchiveRecordDto({
      ...baseRecord,
      source_table: "teste",
      payload_schema_version: "teste@1",
      payload: { te_id: 1, te_inicio: { storage_key: sentinel } },
    });
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof LegacyArchiveDtoError);
  assert.equal(caught.code, "invalid_legacy_archive_dto");
  assert.equal(caught.message.includes(sentinel), false);
});

test("B-LEG-M14-03 P5: versão de payload divergente falha antes de serializar", () => {
  assert.throws(
    () => toLegacyArchiveRecordDto({ ...baseRecord, payload_schema_version: "token@999" }),
    (error: unknown) => error instanceof LegacyArchiveDtoError && error.reason === "payload_schema_version_mismatch",
  );
});

test("07g payload financeiro nunca expõe campos proibidos", () => {
  const forbidden = /token|secret|_json$|cart_num|(?:^|_)foto|base64|storage|path$/i;
  for (const source of FINANCIAL_LEGACY_SOURCES) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
    // `df_json` é o único corpo guardado: sai sanitizado do importador fiscal, e a tela do Financeiro não o mostra.
    const exposed = (schema.payloadFields as readonly string[]).filter((field) => forbidden.test(field) && field !== "df_json" && source !== "veiculos" && source !== "conferencia_evidencia");
    assert.deepEqual(exposed, [], source);
  }
  const card = { ...baseRecord, source_table: "conta_corrente", payload_schema_version: "conta_corrente@2", payload: { cc_id: "7", cc_saldo: "125", card_last4: "************1111" } };
  const dto = toLegacyArchiveRecordDto(card);
  assert.equal(dto.payload.cc_saldo, "125");
  for (const field of ["cc_json", "cc_cart_token", "cc_cart_num"]) {
    assert.equal(dto.payload[field], LEGACY_CREDENTIAL_REMOVED);
    assert.throws(() => toLegacyArchiveRecordDto({ ...card, payload: { ...card.payload, [field]: "valor-sintetico" } }), LegacyArchiveDtoError);
  }
  assert.throws(() => toLegacyArchiveRecordDto({ ...card, payload: { ...card.payload, card_last4: "4111111111111111" } }), LegacyArchiveDtoError);
});

test("CA-14: arquivo informa exclusão na origem", () => {
  const vehicle = { ...baseRecord, source_table: "veiculos", payload_schema_version: "veiculos@2", payload: { ve_apagado: "S" } };
  assert.equal(toLegacyArchiveRecordDto(vehicle).deletedInSource, true);
  assert.equal(toLegacyArchiveRecordDto({ ...vehicle, payload: { ve_apagado: "N" } }).deletedInSource, false);
});

// Continuação: cobertura de exclusão no detalhe e do recorte de pátio está neste arquivo e em legacy-import-issues-summary.test.ts.
