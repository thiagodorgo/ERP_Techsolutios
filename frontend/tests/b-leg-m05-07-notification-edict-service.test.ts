import assert from "node:assert/strict";
import test from "node:test";

import {
  adaptNotificationEdictPreview,
  buildEdictPdfPath,
  buildEdictPreviewPath,
  filterEdictItems,
  missingFieldTotals,
  monthFromSearch,
  previousMonth,
} from "../src/modules/notification-edict/notificationEdict.service";

const row = (change: Record<string, unknown> = {}) => ({
  occurrenceNumber: "DRV-001", owner: "Pessoa Um", creditor: "não se aplica", plate: "TST7B81", chassis: "9BWZZZ377VT004251",
  brand: "Ford", model: "Ka SE", color: "Prata", missingFields: [], ...change,
});
const MARK = "a".repeat(64);
const body = (change: Record<string, unknown> = {}) => ({
  data: { month: "2026-11", items: [row(), row({ plate: null, missingFields: ["plate", "chassi"], chassis: null })], totalRecords: 2, incompleteRows: 1, hasIncompleteRequiredFields: true, previousMonthTotal: 7, conferenceMark: MARK, ...change },
});

test("T-14a as rotas levam só o mês e, no PDF, a marca da conferência, e o mês do endereço é conferido", () => {
  assert.equal(buildEdictPreviewPath("2026-11"), "/reports/notification-edicts/monthly?month=2026-11");
  assert.equal(buildEdictPdfPath("2026-11", MARK), `/reports/notification-edicts/monthly/pdf?month=2026-11&conference_mark=${MARK}`);
  assert.equal(monthFromSearch("2026-11", "2026-12"), "2026-11");
  for (const bad of [null, "", "2026-13", "2026-00", "11/2026", "2026-1", "2026-11&x=1"]) assert.equal(monthFromSearch(bad, "2026-12"), "2026-12", String(bad));
  assert.equal(previousMonth("2026-01"), "2025-12");
  assert.equal(previousMonth("2026-11"), "2026-10");
});

test("T-14b resposta fora do contrato vira erro: linha nenhuma some calada", () => {
  const preview = adaptNotificationEdictPreview(body(), "2026-11");
  assert.equal(preview.items.length, 2);
  assert.deepEqual(preview.items[1]!.missingFields, ["plate", "chassis"], "o servidor escreve chassi; a tela usa a chave da coluna");
  const broken: readonly [string, unknown][] = [
    ["sem corpo", null],
    ["sem data", {}],
    ["linhas a menos que o total", body({ totalRecords: 3 })],
    ["outro mês", body({ month: "2026-10" })],
    ["linha sem a lista do que falta", body({ items: [row(), row({ missingFields: undefined })] })],
    ["campo faltante desconhecido", body({ items: [row(), row({ missingFields: ["renavam"] })] })],
    ["valor que não é texto", body({ items: [row(), row({ plate: 10 })] })],
    ["sem o total do mês anterior", body({ previousMonthTotal: undefined })],
    ["sem a marca da conferência", body({ conferenceMark: undefined })],
    ["marca malformada", body({ conferenceMark: "x" })],
    ["sem o aviso de incompletos", body({ hasIncompleteRequiredFields: undefined })],
    ["incompletos que não batem com o aviso", body({ hasIncompleteRequiredFields: false })],
  ];
  for (const [name, value] of broken) assert.throws(() => adaptNotificationEdictPreview(value, "2026-11"), /edital/i, name);
});

test("T-15a filtros e contagem por dado que falta", () => {
  const { items } = adaptNotificationEdictPreview(body(), "2026-11");
  assert.deepEqual(filterEdictItems(items, { view: "incomplete", plate: "" }).map((item) => item.position), [2]);
  assert.deepEqual(filterEdictItems(items, { view: "complete", plate: "" }).map((item) => item.position), [1]);
  assert.deepEqual(filterEdictItems(items, { view: "missing:chassis", plate: "" }).map((item) => item.position), [2]);
  assert.deepEqual(filterEdictItems(items, { view: "missing:owner", plate: "" }), []);
  assert.deepEqual(filterEdictItems(items, { view: "all", plate: "tst-7b" }).map((item) => item.position), [1]);
  assert.deepEqual(missingFieldTotals(items), [{ field: "plate", count: 1 }, { field: "chassis", count: 1 }]);
});
