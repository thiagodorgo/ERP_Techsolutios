import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sql = readFileSync(new URL("../prisma/migrations/20261215220000_add_work_order_request_contact/migration.sql", import.meta.url), "utf8");

test("[CA-12] migração preserva chamado antigo e grava os novos campos", async () => {
  assert.match(sql, /^BEGIN;[\s\S]*COMMIT;\s*$/);
  assert.doesNotMatch(sql, /\b(?:DROP|UPDATE|DELETE|TRUNCATE)\b/i);
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("@prisma/client");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('CREATE TEMP TABLE work_orders (id integer PRIMARY KEY) ON COMMIT DROP');
      await tx.$executeRawUnsafe('INSERT INTO work_orders (id) VALUES (1)');
      for (const statement of sql.split(';').map((s) => s.trim()).filter((s) => s && s !== 'BEGIN' && s !== 'COMMIT')) {
        await tx.$executeRawUnsafe(statement);
      }
      const before = await tx.$queryRawUnsafe<Array<{ id: number; request_source: string | null; requester_phone: string | null; request_source_description: string | null }>>('SELECT * FROM work_orders WHERE id = 1');
      assert.deepEqual(before, [{ id: 1, request_source: null, request_source_description: null, requester_phone: null }]);
      await tx.$executeRawUnsafe("INSERT INTO work_orders (id, request_source, request_source_description, requester_phone) VALUES (2, 'outro', 'Rádio', '123')");
      const after = await tx.$queryRawUnsafe<Array<{ request_source: string; request_source_description: string; requester_phone: string }>>('SELECT request_source, request_source_description, requester_phone FROM work_orders WHERE id = 2');
      assert.deepEqual(after, [{ request_source: 'outro', request_source_description: 'Rádio', requester_phone: '123' }]);
    });
  } finally { await db.$disconnect(); }
});
