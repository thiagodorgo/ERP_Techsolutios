import assert from "node:assert/strict";
import test from "node:test";
import { buildNfseHistory } from "../src/modules/fiscal/nfse-read.service.js";

const date = (value: string) => new Date(value);
const line = { kind: "DAILY" as const, amountCents: 100n, isCte: false, settled: true };

test("T-30 · reconstrói pontos locais, liberação, transições e 48 horas", () => {
  const result = buildNfseHistory(date("2026-12-28T12:00:00Z"), [{
    id: "p1", releasedAt: date("2026-12-23T03:00:00Z"), lines: [{ ...line, documents: [{
      id: "n1", currentStatus: "CONFIRMED", createdAt: date("2026-12-24T12:00:00Z"), issuedAt: date("2026-12-25T02:59:59.999Z"),
      events: [
        { id: "b", fromStatus: "PROCESSING", toStatus: "CONFIRMED", occurredAt: date("2026-12-27T10:00:00Z"), action: "refresh" },
        { id: "a", fromStatus: "DRAFT", toStatus: "PROCESSING", occurredAt: date("2026-12-25T02:59:59.999Z"), action: "dispatch" },
      ],
    }] }],
  }]);
  assert.deepEqual(result.map(p => p.date), ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28"]);
  assert.deepEqual(result.map(p => p.toIssue), [0, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(result.map(p => p.processing), [0, 0, 1, 1, 0, 0, 0]);
  assert.deepEqual(result.map(p => p.stuck), [0, 0, 0, 0, 1, 0, 0]);
  assert.deepEqual(result.map(p => p.confirmedThisMonth), [0, 0, 0, 0, 0, 1, 1]);
});

test("T-30 · trilha ausente não retroprojeta estado atual", () => {
  const result = buildNfseHistory(date("2026-12-28T12:00:00Z"), [{
    id: "p", releasedAt: date("2026-12-20T10:00:00Z"), lines: [{ ...line, documents: [{
      id: "n", currentStatus: "CONFIRMED", createdAt: date("2026-12-20T11:00:00Z"), issuedAt: null, events: null,
    }] }],
  }]);
  assert.ok(result.every(p => p.toIssue === null && p.processing === null && p.stuck === null && p.confirmedThisMonth === null));
});


test("T-30 · o ponto de hoje não antecipa evento posterior à consulta", () => {
  const result = buildNfseHistory(date("2026-12-28T12:00:00Z"), [{
    id: "p", releasedAt: date("2026-12-27T00:00:00Z"), lines: [{ ...line, documents: [{
      id: "n", currentStatus: "CONFIRMED", createdAt: date("2026-12-27T01:00:00Z"), issuedAt: date("2026-12-27T02:00:00Z"),
      events: [
        { id: "a", fromStatus: "DRAFT", toStatus: "PROCESSING", occurredAt: date("2026-12-27T02:00:00Z"), action: "dispatch" },
        { id: "b", fromStatus: "PROCESSING", toStatus: "CONFIRMED", occurredAt: date("2026-12-28T20:00:00Z"), action: "refresh" },
      ],
    }] }],
  }]);
  assert.equal(result[6].processing, 1);
  assert.equal(result[6].confirmedThisMonth, 0);
});


test("T-30 · despacho sem evento usa issuedAt e não inventa estado anterior", () => {
  const points = buildNfseHistory(date("2026-12-28T12:00:00Z"), [{
    id: "p", releasedAt: date("2026-12-20T00:00:00Z"), lines: [{ ...line, documents: [{
      id: "n", currentStatus: "CONFIRMED", createdAt: date("2026-12-23T12:00:00Z"), issuedAt: date("2026-12-25T12:00:00Z"),
      events: [{ id: "a", fromStatus: "PROCESSING", toStatus: "CONFIRMED", occurredAt: date("2026-12-27T12:00:00Z"), action: "refresh" }],
    }] }],
  }]);
  assert.equal(points[1].processing, null);
  assert.equal(points[3].processing, 1);
  assert.equal(points[5].confirmedThisMonth, 1);
});

test("T-30 · carregador restringe eventos à organização e aos documentos autorizados", async () => {
  const { loadNfseHistoryEvents } = await import("../src/modules/fiscal/nfse-read-history.js");
  let query: unknown;
  const events = await loadNfseHistoryEvents({ fiscalDocumentEvent: { findMany: async (args: unknown) => {
    query = args;
    return [{ id: "e1", document_id: "d1", from_status: "DRAFT", to_status: "PROCESSING", occurred_at: date("2026-12-27T02:00:00Z"), action: "dispatch" }];
  } } }, "tenant-a", ["d1"]);
  assert.deepEqual(query, { where: { tenant_id: "tenant-a", document_id: { in: ["d1"] } }, orderBy: [{ occurred_at: "asc" }, { id: "asc" }] });
  assert.equal(events.get("d1")?.[0].toStatus, "PROCESSING");
});
