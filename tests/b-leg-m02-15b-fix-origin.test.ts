// B-LEG-M02-15b-fix (PR-1, R5) — Arquivo 1 (memória, job backend): papel da peça, decisão de replay antes de tocar o
// armazenamento e colocação (etapa, posição, dono). Fixtures sintéticas, sem dado de pessoa; sem relógio.

import assert from "node:assert/strict";
import test from "node:test";

import {
  decideStoredOutcome,
  historicalAttachmentPlacementDiverges,
  legacyAttachmentPieceRole,
} from "../src/modules/legacy-archive/historical-attachment-origin.js";
import {
  legacyM02MediaPlacement,
  legacyM02PlacementDiverges,
  type LegacyM02MediaPlacement,
} from "../src/modules/legacy-import/importers/m02-media.import.js";
import type { PlannedLegacyM02MediaPiece } from "../src/modules/legacy-import/importers/m02-media.js";

const PROCESS_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROCESS_ID = "22222222-2222-4222-8222-222222222222";
const RECORD_ID = "33333333-3333-4333-8333-333333333333";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

test("T-P12-04: o corpo da dúvida arquivada usa o papel de texto já existente", () => {
  assert.equal(legacyAttachmentPieceRole({ sourceTable: "duvidas", sourceColumn: "dv_obs", kind: "legacy_base64" }), "message_body");
  assert.throws(() => legacyAttachmentPieceRole({ sourceTable: "duvidas", sourceColumn: "outra_coluna", kind: "legacy_base64" }), /historical_attachment_role_unknown/);
  assert.throws(() => legacyAttachmentPieceRole({ sourceTable: "outra_tabela", sourceColumn: "dv_obs", kind: "legacy_base64" }), /historical_attachment_role_unknown/);
});

test("T-R5-U1: piece role follows the column semantics", () => {
  for (const kind of ["legacy_base64", "signature", "photo"]) {
    assert.equal(legacyAttachmentPieceRole({ sourceTable: "vistoriacarro", sourceColumn: "vi_assinatura", kind }), "signature", `assinatura com ${kind}`);
  }
  assert.equal(legacyAttachmentPieceRole({ sourceTable: "vistoriacarro", sourceColumn: "vi_ass_cliente", kind: "signature" }), "signature");
  assert.equal(legacyAttachmentPieceRole({ sourceTable: "mensagens", sourceColumn: "ms_mensagem", kind: "legacy_base64" }), "message_body");
  assert.equal(legacyAttachmentPieceRole({ sourceTable: "veiculos_fotos", sourceColumn: "vef_foto1", kind: "photo" }), "photo");
  assert.equal(legacyAttachmentPieceRole({ sourceTable: "veiculos_docs", sourceColumn: "doc_arquivo", kind: "pdf" }), "pdf");
  // legacy_base64 nunca é papel; coluna sem semântica conhecida falha fechado.
  assert.throws(() => legacyAttachmentPieceRole({ sourceTable: "vistoriacarro", sourceColumn: "dv_obs", kind: "legacy_base64" }), /historical_attachment_role_unknown/);
  // Coluna de assinatura finalizada como outra coisa (pdf) é incoerente.
  assert.throws(() => legacyAttachmentPieceRole({ sourceTable: "vistoriacarro", sourceColumn: "vi_assinatura", kind: "pdf" }), /historical_attachment_role_mismatch/);
});

test("T-R5-U2: replay is decided from the row before any object write", () => {
  // `stored` com o mesmo SHA = replay (o importador não chama o armazenamento: 0 storeVerified).
  assert.equal(decideStoredOutcome({ status: "stored", checksumSha256: SHA_A }, SHA_A), "replayed");
  // `stored` com SHA diferente = divergência; nunca reescreve.
  assert.equal(decideStoredOutcome({ status: "stored", checksumSha256: SHA_A }, SHA_B), "hash_divergence");
  // Pendente com hash já reservado e bytes novos diferentes = divergência (o esperado não troca em silêncio).
  assert.equal(decideStoredOutcome({ status: "pending_ingestion", checksumSha256: SHA_A }, SHA_B), "hash_divergence");
  // Pendente sem hash ou com o mesmo hash = escreve.
  assert.equal(decideStoredOutcome({ status: "pending_ingestion", checksumSha256: null }, SHA_A), "write");
  assert.equal(decideStoredOutcome({ status: "pending_ingestion", checksumSha256: SHA_A }, SHA_A), "write");
  assert.equal(decideStoredOutcome({ status: "missing", checksumSha256: null }, SHA_A), "write");
});

test("T-FIX-U1: placement is the piece stage and position with the open process", () => {
  const piece = { stage: "ENTRY", position: "FRONT" } as PlannedLegacyM02MediaPiece;
  assert.deepEqual(legacyM02MediaPlacement(piece, PROCESS_ID) satisfies LegacyM02MediaPlacement, { process_id: PROCESS_ID, stage: "ENTRY", position: "FRONT" });
  assert.deepEqual(legacyM02MediaPlacement(piece, null), { process_id: null, stage: "ENTRY", position: "FRONT" });
});

test("T-FIX-U3: placement divergence detects stage position and owner change", () => {
  const placement: LegacyM02MediaPlacement = { process_id: PROCESS_ID, stage: "ENTRY", position: "FRONT" };
  assert.equal(legacyM02PlacementDiverges(null, placement), false, "linha sem colocação não diverge");
  assert.equal(legacyM02PlacementDiverges({ process_id: null, stage: null, position: null }, placement), false, "linha sem etapa/posição não diverge");
  assert.equal(legacyM02PlacementDiverges({ process_id: null, stage: "ENTRY", position: "FRONT" }, placement), false, "mesma colocação não diverge");
  assert.equal(legacyM02PlacementDiverges({ process_id: null, stage: "ENTRY", position: "REAR" }, placement), true, "posição diferente diverge");
  assert.equal(legacyM02PlacementDiverges({ process_id: null, stage: "EXIT", position: "FRONT" }, placement), true, "etapa diferente diverge");
  assert.equal(legacyM02PlacementDiverges({ process_id: OTHER_PROCESS_ID, stage: "ENTRY", position: "FRONT" }, placement), true, "dono diferente diverge");
});

test("T-FIX-U3 (helper): the origin helper detects divergence, completes nulls and ignores an unknown owner", () => {
  const empty = { historical_record_id: null, process_id: null, stage: null, position: null };
  const seed = { historicalRecordId: RECORD_ID, processId: PROCESS_ID, stage: "ENTRY", position: "FRONT" };
  assert.equal(historicalAttachmentPlacementDiverges(empty, seed), false, "tudo nulo é completado, não diverge");
  assert.equal(historicalAttachmentPlacementDiverges({ ...empty, process_id: PROCESS_ID, stage: "ENTRY", position: "FRONT" }, seed), false);
  assert.equal(historicalAttachmentPlacementDiverges({ ...empty, process_id: OTHER_PROCESS_ID }, seed), true, "dono diferente");
  assert.equal(historicalAttachmentPlacementDiverges({ ...empty, stage: "EXIT", position: "FRONT" }, seed), true, "etapa diferente");
  assert.equal(historicalAttachmentPlacementDiverges({ ...empty, stage: "ENTRY", position: "REAR" }, seed), true, "posição diferente");
  assert.equal(historicalAttachmentPlacementDiverges({ ...empty, historical_record_id: "44444444-4444-4444-8444-444444444444" }, seed), true, "registro diferente");
  // Processo `undefined` = a porta não conhece o dono (M14/15a): nunca diverge por dono.
  assert.equal(historicalAttachmentPlacementDiverges({ ...empty, process_id: PROCESS_ID }, { ...seed, processId: undefined }), false);
});
