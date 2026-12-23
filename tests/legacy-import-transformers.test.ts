import assert from "node:assert/strict";
import test from "node:test";

import type { LegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import {
  decimalToCents,
  transformLegacyRow,
} from "../src/modules/legacy-import/legacy-row.transformer.js";

test("B-LEG-M14-05 C7: decimal vira centavos exatos sem ponto flutuante", () => {
  assert.equal(decimalToCents("10,00", "conta_corrente.cc_plataforma"), "1000");
  assert.equal(decimalToCents("5", "itens_planilha.it_franquia"), "500");
  assert.equal(decimalToCents("1000.01", "itens_planilha.it_cobranca_max"), "100001");
  assert.equal(decimalToCents("0", "x"), "0");
  assert.equal(decimalToCents("", "x"), null);
  assert.throws(() => decimalToCents("1.001", "x"), /legacy_money_invalid/);
});

test("B-LEG-M14-05: sanitiza credencial/base64, preserva o dia e produz hash determinístico", () => {
  const plan = {
    sourceSystem: "legacy-synthetic",
    table: "bloqueios",
    keyColumns: ["id"],
    businessDateColumn: "date",
    columns: [
      column("synthetic.id", "historical_record"),
      column("synthetic.date", "historical_record"),
      column("synthetic.secret", "credential_removed"),
      column("synthetic.photo", "historical_attachment"),
      column("synthetic.amount", "money_transport"),
      column("synthetic.empty", "structure_only"),
    ],
  } as const;
  const row = { id: "7", date: "2026-01-31", secret: "synthetic-secret", photo: "synthetic-base64", amount: "10,00", empty: "" };
  const first = transformLegacyRow(plan, row);
  const second = transformLegacyRow(plan, row);
  assert.equal(first.record.businessDate?.toISOString().slice(0, 10), "2026-01-31");
  assert.equal("secret" in first.record.payload, false, "coluna de credencial não entra no payload (a projeção injeta o literal redigido)");
  assert.deepEqual(first.record.payload.photo, { availability: "pending_ingestion" });
  assert.equal(first.record.payload.amount, "1000");
  assert.equal("empty" in first.record.payload, false);
  assert.deepEqual(first.record.attachments, [{ sourceColumn: "photo", kind: "legacy_base64", status: "pending_ingestion" }]);
  assert.equal(first.record.integritySha256, second.record.integritySha256);
  assert.equal(first.record.payloadSchemaVersion, "bloqueios@1");
});

test("B-LEG-M14-05 D-M14-03: data impossível vira data nula, preserva o original e abre pendência", () => {
  const result = transformLegacyRow({
    sourceSystem: "legacy-synthetic",
    table: "bloqueios",
    keyColumns: ["id"],
    businessDateColumn: "date",
    columns: [column("bloqueios.id", "historical_record"), column("bloqueios.date", "historical_record")],
  }, { id: "1", date: "1434-99-99" });
  assert.equal(result.record.businessDate, null);
  assert.equal(result.record.payload.date, "1434-99-99");
  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["DATE_IMPOSSIBLE"]);
});

test("B-LEG-M14-05 D-M14-03: data válida não abre pendência", () => {
  const result = transformLegacyRow({
    sourceSystem: "legacy-synthetic",
    table: "bloqueios",
    keyColumns: ["id"],
    businessDateColumn: "date",
    columns: [column("bloqueios.id", "historical_record"), column("bloqueios.date", "historical_record")],
  }, { id: "1", date: "2026-01-31" });
  assert.equal(result.record.businessDate?.toISOString().slice(0, 10), "2026-01-31");
  assert.deepEqual(result.issues, []);
});

test("B-LEG-M14-06: sinais medidos classificam teste, saída ausente e estado ambíguo", () => {
  const result = transformLegacyRow({
    sourceSystem: "legacy-synthetic",
    table: "bloqueios",
    keyColumns: ["id"],
    columns: [
      column("bloqueios.id", "historical_record"),
      column("bloqueios.status", "historical_record"),
      column("bloqueios.exit", "historical_record"),
      column("bloqueios.kind", "historical_record"),
    ],
    cleanup: {
      stateColumn: "status",
      exitDateColumn: "exit",
      closedStates: ["closed"],
      ambiguousStates: ["closed"],
      testStatusColumn: "kind",
      testStatusValues: ["Pagamento Pendente de teste"],
    },
  }, { id: "1", status: "closed", exit: "", kind: "Pagamento Pendente de teste" });
  assert.equal(result.record.recordClass, "test");
  assert.equal(result.record.periodState, "closed");
  assert.deepEqual(result.issues.map((issue) => issue.issueCode), ["TEST_ROW", "NO_EXIT_DATE", "AMBIGUOUS_OPEN_STATE"]);
});

function column(itemId: string, destination: LegacyColumnPlan["destination"]): LegacyColumnPlan {
  const [table, columnName] = itemId.split(".");
  return { itemId, table: table!, column: columnName!, destination, description: "synthetic", usage: "ativo" };
}
