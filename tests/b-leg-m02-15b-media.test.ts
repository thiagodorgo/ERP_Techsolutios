// B-LEG-M02-15b — Arquivo 1 (memória, job backend): T-07 manifesto de 8 peças do caso paritário
// (vfd-028): 6 fotos de pasta na entrada, 1 documento em blob, 1 PDF no S3 chegam à etapa/posição
// certas com hash/origem; posição sem arquivo fica AUSENTE (nunca stored); contador legado divergente
// não vira prova. scan_failed/pending_review/corrompido nunca ficam stored (A7). Fixtures sintéticas,
// sem dado de pessoa; sem relógio, sem skip, sem retry.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  planLegacyM02Media,
  type LegacyM02MediaPieceInput,
  type LegacyM02MediaPrivateCopy,
} from "../src/modules/legacy-import/importers/m02-media.js";
import {
  isServableLegacyM02Media,
  mergeLegacyM02MediaIssueDrafts,
  verifyLegacyM02MediaPieceHash,
} from "../src/modules/legacy-import/importers/m02-media.import.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";

const SOURCE_SYSTEM = "legacy-synthetic";
const PROCESS_ID = "11111111-1111-4111-8111-111111111111";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const PDF = Buffer.from("%PDF-1.7\nsynthetic-m02-15b");
const sha = (buffer: Buffer): string => createHash("sha256").update(buffer).digest("hex");

/** Cópia privada sintética do M14: referência opaca → bytes; null = arquivo ausente. */
function syntheticCopy(files: ReadonlyMap<string, Buffer>): LegacyM02MediaPrivateCopy {
  return { async readPiece({ sourceRef }) { return files.get(sourceRef) ?? null; } };
}

function piece(overrides: Partial<LegacyM02MediaPieceInput> & Pick<LegacyM02MediaPieceInput, "sourceRef" | "sourceColumn" | "stage" | "position">): LegacyM02MediaPieceInput {
  return {
    sourceTable: "veiculos_fotos",
    sourceKey: "1",
    kind: "photo",
    custody: { kind: "open", processId: PROCESS_ID }, eventAt: "2019-01-01T12:00:00.000Z", episode: { sourceKey: "passagem-sintetica", vehicleSourceKey: "veiculo-sintetico", enteredAt: null, exitedAt: null },
    ...overrides,
  };
}

/** As 8 peças do caso paritário + 1 posição declarada sem arquivo. */
function parityPieces(): LegacyM02MediaPieceInput[] {
  const entryPositions = ["FRONT", "REAR", "LEFT", "RIGHT", "ROOF", "DASH_PANEL"] as const;
  const folder = entryPositions.map((position, index) =>
    piece({ sourceRef: `folder:1:${position}`, sourceColumn: `vef_nome_foto_adicional${index + 1}`, stage: "ENTRY", position }),
  );
  const blobDoc = piece({ sourceRef: "blob:1:vef_foto", sourceColumn: "vef_foto", stage: "DOCUMENTS", position: "PHOTO_01" });
  const s3Pdf = piece({ sourceRef: "s3:1:ve_doctoPDF1", sourceColumn: "ve_doctoPDF1", kind: "pdf", stage: "DOCUMENTS", position: "PHOTO_02" });
  const absent = piece({ sourceRef: "folder:1:ENGINE", sourceColumn: "vef_nome_foto_adicional7", stage: "ENTRY", position: "ENGINE" });
  return [...folder, blobDoc, s3Pdf, absent];
}

function parityFiles(): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const position of ["FRONT", "REAR", "LEFT", "RIGHT", "ROOF", "DASH_PANEL"]) {
    files.set(`folder:1:${position}`, Buffer.concat([JPEG, Buffer.from(`synthetic-${position}`)]));
  }
  files.set("blob:1:vef_foto", Buffer.concat([JPEG, Buffer.from("synthetic-blob-doc")]));
  files.set("s3:1:ve_doctoPDF1", PDF);
  return files;
}

test("B-LEG-M02-15b T-07: 8 peças do caso paritário chegam à etapa/posição certas com hash/origem; posição sem arquivo fica AUSENTE", async () => {
  const pieces = parityPieces();
  const files = parityFiles();
  const plan = await planLegacyM02Media({ sourceSystem: SOURCE_SYSTEM, pieces, copy: syntheticCopy(files) });

  assert.equal(plan.pieces.length, 9);
  const stored = plan.pieces.filter((item) => item.status === "stored");
  assert.equal(stored.length, 8);

  const byRef = new Map(plan.pieces.map((item) => [item.sourceRef, item]));
  for (const position of ["FRONT", "REAR", "LEFT", "RIGHT", "ROOF", "DASH_PANEL"]) {
    const item = byRef.get(`folder:1:${position}`)!;
    assert.equal(item.stage, "ENTRY");
    assert.equal(item.position, position);
    assert.equal(item.status, "stored");
    assert.equal(item.checksumSha256, sha(files.get(`folder:1:${position}`)!));
    assert.equal(item.sizeBytes, files.get(`folder:1:${position}`)!.length);
    assert.equal(item.sourceTable, "veiculos_fotos");
    assert.equal(item.sourceKey, "1");
  }
  const blob = byRef.get("blob:1:vef_foto")!;
  assert.equal(blob.stage, "DOCUMENTS");
  assert.equal(blob.position, "PHOTO_01");
  assert.equal(blob.checksumSha256, sha(files.get("blob:1:vef_foto")!));
  const pdf = byRef.get("s3:1:ve_doctoPDF1")!;
  assert.equal(pdf.kind, "pdf");
  assert.equal(pdf.stage, "DOCUMENTS");
  assert.equal(pdf.position, "PHOTO_02");
  assert.equal(pdf.checksumSha256, sha(PDF));

  const absent = byRef.get("folder:1:ENGINE")!;
  assert.equal(absent.status, "missing");
  assert.equal(absent.checksumSha256, null);
  assert.equal(absent.sizeBytes, null);
  assert.equal(absent.bytes, null);
  assert.ok(plan.issues.some((issue) => issue.issueCode === "MISSING_MEDIA" && issue.reason.includes("vef_nome_foto_adicional7")));
  assert.equal(plan.counters.total, 9);
  assert.equal(plan.counters.stored, 8);
  assert.equal(plan.counters.absent, 1);
});

test("B-LEG-M02-15b T-07: contador legado divergente não vira prova de arquivo (pendência explícita)", async () => {
  const pieces = parityPieces();
  const files = parityFiles();
  const plan = await planLegacyM02Media({
    sourceSystem: SOURCE_SYSTEM,
    pieces,
    counters: [{ sourceTable: "veiculos_fotos", sourceKey: "1", column: "vef_nome_foto_adicional", declared: 99 }],
    copy: syntheticCopy(files),
  });
  assert.ok(plan.issues.some((issue) => issue.issueCode === "MISSING_MEDIA" && issue.reason.includes("counter_divergence")));
  // O contador não transforma a posição ausente em foto válida.
  assert.equal(plan.pieces.find((item) => item.sourceRef === "folder:1:ENGINE")!.status, "missing");
  assert.equal(plan.pieces.filter((item) => item.status === "stored").length, 8);
});

test("B-LEG-M02-15b T-07: scan_failed/pending_review/corrompido nunca ficam stored (A7)", async () => {
  const base = piece({ sourceRef: "folder:1:FRONT", sourceColumn: "vef_nome_foto_adicional1", stage: "ENTRY", position: "FRONT" });
  const files = new Map([["folder:1:FRONT", JPEG]]);
  const scanFailed = await planLegacyM02Media({ sourceSystem: SOURCE_SYSTEM, pieces: [{ ...base, legacyStatus: "scan_failed" }], copy: syntheticCopy(files) });
  assert.equal(scanFailed.pieces[0]!.status, "scan_failed");
  const pendingReview = await planLegacyM02Media({ sourceSystem: SOURCE_SYSTEM, pieces: [{ ...base, legacyStatus: "pending_review" }], copy: syntheticCopy(files) });
  assert.equal(pendingReview.pieces[0]!.status, "quarantine");
  const corrupt = await planLegacyM02Media({ sourceSystem: SOURCE_SYSTEM, pieces: [{ ...base, legacyStatus: "corrupt" }], copy: syntheticCopy(files) });
  assert.equal(corrupt.pieces[0]!.status, "scan_failed");
  for (const plan of [scanFailed, pendingReview, corrupt]) {
    assert.equal(plan.pieces.filter((item) => item.status === "stored").length, 0);
  }
});

test("B-LEG-M02-15b T-07: hash declarado divergente dos bytes falha fechado (M06 morre aqui)", async () => {
  const computed = sha(JPEG);
  assert.deepEqual(verifyLegacyM02MediaPieceHash({ declaredSha256: computed, savedSha256: null, computedSha256: computed }), { ok: true, conflict: false });
  assert.deepEqual(verifyLegacyM02MediaPieceHash({ declaredSha256: null, savedSha256: computed, computedSha256: computed }), { ok: true, conflict: false });
  const divergent = verifyLegacyM02MediaPieceHash({ declaredSha256: "0".repeat(64), savedSha256: null, computedSha256: computed });
  assert.equal(divergent.ok, false);
  assert.equal(divergent.conflict, true);
  const replayConflict = verifyLegacyM02MediaPieceHash({ declaredSha256: null, savedSha256: "0".repeat(64), computedSha256: computed });
  assert.equal(replayConflict.ok, false);
  assert.equal(replayConflict.conflict, true);

  const plan = await planLegacyM02Media({
    sourceSystem: SOURCE_SYSTEM,
    pieces: [piece({ sourceRef: "folder:1:FRONT", sourceColumn: "vef_nome_foto_adicional1", stage: "ENTRY", position: "FRONT", declaredSha256: "0".repeat(64) })],
    copy: syntheticCopy(new Map([["folder:1:FRONT", JPEG]])),
  });
  assert.equal(plan.pieces[0]!.status, "scan_failed");
  assert.ok(plan.issues.some((issue) => issue.reason.includes("hash_divergence")));
});

test("B-LEG-M02-15b T-07: seleção de mídia a servir exige stored + integridade + conteúdo (M05)", () => {
  const now = new Date("2026-12-01T12:00:00.000Z");
  assert.equal(isServableLegacyM02Media({ status: "stored", integrityVerifiedAt: now, contentCheckApprovedAt: now }), true);
  assert.equal(isServableLegacyM02Media({ status: "stored", integrityVerifiedAt: null, contentCheckApprovedAt: now }), false);
  assert.equal(isServableLegacyM02Media({ status: "stored", integrityVerifiedAt: now, contentCheckApprovedAt: null }), false);
  assert.equal(isServableLegacyM02Media({ status: "missing", integrityVerifiedAt: now, contentCheckApprovedAt: now }), false);
  assert.equal(isServableLegacyM02Media({ status: "pending_ingestion", integrityVerifiedAt: null, contentCheckApprovedAt: null }), false);
});

test("B-LEG-M02-15b T-07: sumário do manifesto reconcilia referências × objetos distintos com os status novos", async () => {
  const { summarizeLegacyMediaManifest } = await import("../scripts/legacy-import/media-manifest.mjs");
  const summary = summarizeLegacyMediaManifest([
    { status: "stored", object_ref: "obj-a" },
    { status: "stored", object_ref: "obj-a" },
    { status: "missing", object_ref: null },
    { status: "scan_failed", object_ref: "obj-b" },
    { status: "pending_ingestion", object_ref: "obj-c" },
    { status: "quarantine", object_ref: "obj-d" },
  ]);
  assert.equal(summary.references, 6);
  assert.equal(summary.references_by_status.stored, 2);
  assert.equal(summary.references_by_status.missing, 1);
  assert.equal(summary.references_by_status.scan_failed, 1);
  assert.equal(summary.references_by_status.pending_ingestion, 1);
  assert.equal(summary.references_by_status.quarantine, 1);
  assert.equal(summary.objects_distinct, 4);
});

test("B-LEG-M02-15b T-16: pendências da mesma origem se fundem na passada", () => {
  const draft = (sourceKeyRef: string, reason: string, overrides: Partial<LegacyImportIssueDraft> = {}): LegacyImportIssueDraft => ({
    sourceTable: "veiculos_fotos",
    sourceKeyRef,
    issueCode: "MISSING_MEDIA",
    severity: "review",
    reason,
    ...overrides,
  });
  const merged = mergeLegacyM02MediaIssueDrafts([
    draft("key-1", "vef_nome_foto_adicional1:absent;vef_nome_foto_adicional2:absent"),
    draft("key-2", "vef_nome_foto_adicional1:absent"),
    draft("key-1", "vef_nome_foto_adicional1:stored_preserved:origin_absent"),
    draft("key-1", "vef_nome_foto_adicional2:absent"),
    draft("key-1", "vef_nome_foto_adicional1:no_unique_destination", { issueCode: "ORPHAN_PARENT" }),
    draft("key-1", "ve_doctoPDF1:absent", { sourceTable: "veiculos_docto" }),
    draft("key-2", "vef_nome_foto_adicional1:hash_divergence"),
  ]);
  assert.deepEqual(merged, [
    draft("key-1", "vef_nome_foto_adicional1:absent;vef_nome_foto_adicional2:absent;vef_nome_foto_adicional1:stored_preserved:origin_absent"),
    draft("key-2", "vef_nome_foto_adicional1:absent;vef_nome_foto_adicional1:hash_divergence"),
    draft("key-1", "vef_nome_foto_adicional1:no_unique_destination", { issueCode: "ORPHAN_PARENT" }),
    draft("key-1", "ve_doctoPDF1:absent", { sourceTable: "veiculos_docto" }),
  ]);
  assert.deepEqual(mergeLegacyM02MediaIssueDrafts([]), []);
});
