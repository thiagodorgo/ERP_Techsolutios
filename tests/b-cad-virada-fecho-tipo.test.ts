import assert from "node:assert/strict";
import test from "node:test";

import {
  LegacyImportCountMismatchError,
  reconcileLegacyImportCounters,
  reconcileLegacyImportCountsByType,
} from "../src/modules/legacy-import/legacy-import-issues.service.js";

const entered = (sourceTable: string, sourceKey: string) => ({ sourceTable, sourceKey, disposition: "entered" as const });
const held = (sourceTable: string, sourceKey: string) => ({ sourceTable, sourceKey, disposition: "held" as const });

function mismatch(sourceTable: string) {
  return { statusCode: 409, reason: "legacy_import_count_mismatch", sourceTable };
}

test("F10e fecha recorte vazio e conserva a contagem zero dos tipos selecionados", () => {
  assert.deepEqual(reconcileLegacyImportCountsByType([], []), []);
  assert.deepEqual(reconcileLegacyImportCountsByType([{ sourceTable: "patios", sourceKeys: [] }], []), [
    { sourceTable: "patios", sourceCount: 0, wouldCreateCount: 0, holdCount: 0 },
  ]);
});

test("F10e conta a mesma chave em tabelas distintas, deduplica razões e preserva a contagem na retomada", () => {
  const selected = [
    { sourceTable: "patios", sourceKeys: ["17", "18"] },
    { sourceTable: "usuarios", sourceKeys: ["17"] },
  ];
  const checkpoint = [entered("patios", "17"), { ...held("patios", "18"), field: "address" }];
  const resumed = [
    { ...held("patios", "18"), field: "zip_code" },
    entered("patios", "17"),
    entered("usuarios", "17"),
  ];
  const expected = [
    { sourceTable: "patios", sourceCount: 2, wouldCreateCount: 1, holdCount: 1 },
    { sourceTable: "usuarios", sourceCount: 1, wouldCreateCount: 1, holdCount: 0 },
  ];
  assert.deepEqual(reconcileLegacyImportCountsByType(selected, [...checkpoint, ...resumed]), expected);
  assert.deepEqual(reconcileLegacyImportCountsByType(selected, resumed), expected);
});

test("F10e recusa origem selecionada sem resultado", () => {
  assert.throws(
    () => reconcileLegacyImportCountsByType([{ sourceTable: "patios", sourceKeys: ["17", "18"] }], [held("patios", "17")]),
    mismatch("patios"),
  );
});

test("F10e recusa a mesma origem como entrou e espera", () => {
  assert.throws(
    () => reconcileLegacyImportCountsByType(
      [{ sourceTable: "patios", sourceKeys: ["17"] }],
      [entered("patios", "17"), held("patios", "17")],
    ),
    mismatch("patios"),
  );
});

test("F10e recusa sobra mesmo com o saldo do tipo certo, sem expor identificadores", () => {
  assert.throws(
    () => reconcileLegacyImportCountsByType(
      [{ sourceTable: "usuarios", sourceKeys: ["origem-selecionada"] }],
      [entered("usuarios", "origem-nao-selecionada")],
    ),
    (error: unknown) => {
      assert.ok(error instanceof LegacyImportCountMismatchError);
      const { statusCode, reason, sourceTable } = error;
      assert.deepEqual({ statusCode, reason, sourceTable }, mismatch("usuarios"));
      assert.doesNotMatch(JSON.stringify(error) + error.message, /origem-/);
      return true;
    },
  );
});

test("F10e recusa resultado de uma tabela fora do recorte", () => {
  assert.throws(
    () => reconcileLegacyImportCountsByType([], [entered("usuarios", "17")]),
    mismatch("usuarios"),
  );
});

test("F10e recusa seleção com chave de origem repetida na mesma tabela", () => {
  assert.throws(
    () => reconcileLegacyImportCountsByType(
      [{ sourceTable: "patios", sourceKeys: ["17", "17"] }],
      [entered("patios", "17")],
    ),
    mismatch("patios"),
  );
});

test("F10e recusa compensação entre dois tipos mesmo quando a reconciliação global fecha", () => {
  assert.deepEqual(
    reconcileLegacyImportCounters({ rowsRead: 3n, rowsWritten: 1n, rowsHeld: 1n, rowsSkippedStructureOnly: 1n }),
    { rowsRead: 3n, accounted: 3n },
  );
  const selected = [
    { sourceTable: "patios", sourceKeys: ["17"] },
    { sourceTable: "usuarios", sourceKeys: ["21"] },
  ];
  assert.throws(
    () => reconcileLegacyImportCountsByType(selected, [entered("usuarios", "21"), held("usuarios", "17")]),
    mismatch("usuarios"),
  );
});
