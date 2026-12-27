import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { projectFiscalDocuments } from "../src/modules/fiscal/fiscal-manual-document.projection.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("projeção DF-e com datas do PostgreSQL exige DATABASE_URL", { skip: "Roda no job backend-postgres." });
} else {
  test("T-14: projeção de cabeçalhos com datas retornadas pelo PostgreSQL", async () => {
    const db = createPrismaClient(connectionString);
    try {
      const rows = await db.$queryRaw<Array<{ id: string; origin: string; status: string; issue_date: Date; created_at: Date }>>`
        SELECT * FROM (VALUES
          ('void', 'MANUAL', 'VOIDED', DATE '2026-01-09', TIMESTAMP '2026-01-01'),
          ('l', 'LEGACY', 'CONFIRMED', DATE '2026-01-07', TIMESTAMP '2026-01-01'),
          ('i', 'ISSUED', 'CONFIRMED', DATE '2026-01-06', TIMESTAMP '2026-01-01'),
          ('m', 'MANUAL', 'REGISTERED', DATE '2026-01-05', TIMESTAMP '2026-01-01'),
          ('i2', 'ISSUED', 'CONFIRMED', DATE '2026-01-04', TIMESTAMP '2026-01-01'),
          ('l2', 'LEGACY', 'CONFIRMED', DATE '2026-01-03', TIMESTAMP '2026-01-01')
        ) AS headers(id, origin, status, issue_date, created_at)`;
      const base = (r: typeof rows[number]) => ({ id: r.id, documentType: "NFSE" as const, createdAt: r.created_at, attachmentIds: [] });
      const result = projectFiscalDocuments({
        manual: rows.filter(r => r.origin === "MANUAL").map(r => ({ ...base(r), documentNumber: r.id, issueDate: r.issue_date.toISOString().slice(0, 10), documentUrl: null, status: r.status as "VOIDED" | "REGISTERED" })),
        issued: rows.filter(r => r.origin === "ISSUED").map(r => ({ ...base(r), number: r.id, issuedAt: r.issue_date, status: "CONFIRMED" as const })),
        legacy: rows.filter(r => r.origin === "LEGACY").map(r => ({ ...base(r), documentNumber: r.id, issueDate: r.issue_date.toISOString().slice(0, 10), status: r.status })),
      });
      assert.deepEqual(result.column.documents.map(d => d.id), ["l", "i", "m", "i2"]);
      assert.equal(result.column.count, 5);
      assert.deepEqual(result.detail.map(d => d.origin), ["MANUAL", "LEGACY", "ISSUED", "MANUAL", "ISSUED", "LEGACY"]);
      assert.equal(result.detail[0]?.status, "VOIDED");
    } finally {
      await db.$disconnect();
    }
  });
}
