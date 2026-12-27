import { projectFiscalDocuments } from "../src/modules/fiscal/fiscal-manual-document.projection.js";
import assert from "node:assert/strict";
import test from "node:test";

test("T-14: origens, ordem estável, quatro ativas e anulada no detalhe", () => {
  const base = { documentType: "NFSE", documentNumber: "1", documentUrl: null, attachmentIds: ["anexo"], createdAt: new Date("2026-01-01T00:00:00Z") };
  const result = projectFiscalDocuments({
    manual: [
      { ...base, id: "m", status: "REGISTERED", issueDate: "2026-01-05", documentUrl: "https://example.gov.br/nota" },
      { ...base, id: "void", status: "VOIDED", issueDate: "2026-01-09" },
    ],
    issued: [
      { ...base, id: "i", status: "CONFIRMED", number: "1", issuedAt: new Date("2026-01-06T00:00:00Z") },
      { ...base, id: "i2", status: "CONFIRMED", number: "1", issuedAt: new Date("2026-01-04T00:00:00Z") },
    ],
    legacy: [
      { ...base, id: "l", status: "CONFIRMED", issueDate: "2026-01-07" },
      { ...base, id: "l2", status: "CONFIRMED", issueDate: "2026-01-03" },
    ],
  });
  assert.deepEqual(result.column.documents.map(d => d.id), ["l", "i", "m", "i2"]);
  assert.equal(result.column.count, 5);
  assert.deepEqual(result.detail.map(d => [d.id, d.origin]), [["void", "MANUAL"], ["l", "LEGACY"], ["i", "ISSUED"], ["m", "MANUAL"], ["i2", "ISSUED"], ["l2", "LEGACY"]]);
  assert.equal(result.detail[0].status, "VOIDED");
  assert.deepEqual(result.detail[0].attachmentIds, ["anexo"]);
  assert.equal(result.detail.find(d => d.id === "m")?.documentUrl, "https://example.gov.br/nota");
});


test("desempate por criação e ID, e cancelamento de emitida", () => {
  const common = { documentType: "NFSE", number: "9", issuedAt: new Date("2026-01-01T00:00:00Z"), attachmentIds: [] };
  const issued = [
    { ...common, id: "a", status: "CONFIRMED" as const, createdAt: new Date("2026-02-02T00:00:00Z") },
    { ...common, id: "b", status: "CONFIRMED" as const, createdAt: new Date("2026-02-02T00:00:00Z") },
    { ...common, id: "cancelled", status: "CANCELLED" as const, createdAt: new Date("2026-02-03T00:00:00Z") },
  ];
  const result = projectFiscalDocuments({ manual: [], issued, legacy: [] });
  assert.deepEqual(result.detail.map(d => d.id), ["cancelled", "b", "a"]);
  assert.deepEqual(result.column.documents.map(d => d.id), ["b", "a"]);
  assert.equal(result.column.count, 2);
  assert.deepEqual(issued.map(d => d.id), ["a", "b", "cancelled"]);
});


