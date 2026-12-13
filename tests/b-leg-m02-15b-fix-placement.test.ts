// B-LEG-M02-15b-fix — Arquivo 1 (memória, job backend): funções puras de colocação da peça M02 e
// observação de contador declarado × achado. Fixtures sintéticas, sem dado de pessoa; sem relógio.

import assert from "node:assert/strict";
import test from "node:test";

import {
  planLegacyM02Media,
  type LegacyM02MediaPieceInput,
} from "../src/modules/legacy-import/importers/m02-media.js";
import {
  legacyM02MediaPlacement,
  legacyM02PlacementDiverges,
  type LegacyM02MediaPlacement,
} from "../src/modules/legacy-import/importers/m02-media.import.js";

const PROCESS_ID = "11111111-1111-4111-8111-111111111111";
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const PDF = Buffer.from("%PDF-1.7\nsynthetic-m02-15b-fix");

function copy(files: ReadonlyMap<string, Buffer>) {
  return { async readPiece({ sourceRef }: { readonly sourceRef: string }) { return files.get(sourceRef) ?? null; } };
}

test("B-LEG-M02-15b-fix T-FIX-U1: placement is the piece stage and position with the open process", () => {
  const piece = { stage: "ENTRY", position: "FRONT" } as Pick<LegacyM02MediaPieceInput, "stage" | "position">;
  assert.deepEqual(legacyM02MediaPlacement(piece as never, PROCESS_ID) satisfies LegacyM02MediaPlacement, {
    process_id: PROCESS_ID,
    stage: "ENTRY",
    position: "FRONT",
  });
  assert.deepEqual(legacyM02MediaPlacement(piece as never, null), {
    process_id: null,
    stage: "ENTRY",
    position: "FRONT",
  });
});

test("B-LEG-M02-15b-fix T-FIX-U3: placement divergence detects stage position and owner change", () => {
  const placement: LegacyM02MediaPlacement = { process_id: PROCESS_ID, stage: "ENTRY", position: "FRONT" };
  assert.equal(legacyM02PlacementDiverges(null, placement), false, "linha sem colocação não diverge");
  assert.equal(
    legacyM02PlacementDiverges({ process_id: null, stage: null, position: null }, placement),
    false,
    "linha sem etapa/posição não diverge",
  );
  assert.equal(
    legacyM02PlacementDiverges({ process_id: null, stage: "ENTRY", position: "FRONT" }, placement),
    false,
    "mesma colocação não diverge",
  );
  assert.equal(
    legacyM02PlacementDiverges({ process_id: null, stage: "ENTRY", position: "REAR" }, placement),
    true,
    "posição diferente diverge",
  );
  assert.equal(
    legacyM02PlacementDiverges({ process_id: null, stage: "EXIT", position: "FRONT" }, placement),
    true,
    "etapa diferente diverge",
  );
  assert.equal(
    legacyM02PlacementDiverges({ process_id: "22222222-2222-4222-8222-222222222222", stage: "ENTRY", position: "FRONT" }, placement),
    true,
    "dono diferente diverge",
  );
});

test("B-LEG-M02-15b-fix T-FIX-U2: counter observation keeps declared and physical found", async () => {
  const pieces: LegacyM02MediaPieceInput[] = [
    { sourceRef: "folder:1:FRONT", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional1", kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "open", processId: PROCESS_ID } },
    { sourceRef: "folder:1:REAR", sourceTable: "veiculos_fotos", sourceKey: "1", sourceColumn: "vef_nome_foto_adicional2", kind: "photo", stage: "ENTRY", position: "REAR", custody: { kind: "open", processId: PROCESS_ID } },
  ];
  const plan = await planLegacyM02Media({
    sourceSystem: "legacy-synthetic",
    pieces,
    counters: [{ sourceTable: "veiculos_fotos", sourceKey: "1", column: "vef_nome_foto_adicional", declared: 3 }],
    copy: copy(new Map([["folder:1:FRONT", JPEG], ["folder:1:REAR", PDF]])),
  });
  assert.equal(plan.counterObservations.length, 1);
  assert.deepEqual(plan.counterObservations[0], {
    sourceTable: "veiculos_fotos",
    sourceKey: "1",
    column: "vef_nome_foto_adicional",
    declared: 3,
    found: 2,
    custody: { kind: "open", processId: PROCESS_ID },
  });
  assert.ok(plan.issues.some((issue) => issue.reason.includes("counter_divergence:declared=3:physical=2")));
});

test("B-LEG-M02-15b-fix T-FIX-U4: counter without pieces keeps null custody", async () => {
  const plan = await planLegacyM02Media({
    sourceSystem: "legacy-synthetic",
    pieces: [],
    counters: [{ sourceTable: "veiculos_fotos", sourceKey: "1", column: "vef_nome_foto_adicional", declared: 0 }],
    copy: copy(new Map()),
  });
  assert.equal(plan.counterObservations.length, 1);
  assert.deepEqual(plan.counterObservations[0], {
    sourceTable: "veiculos_fotos",
    sourceKey: "1",
    column: "vef_nome_foto_adicional",
    declared: 0,
    found: 0,
    custody: null,
  });
});