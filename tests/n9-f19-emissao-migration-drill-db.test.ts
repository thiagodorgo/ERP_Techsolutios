import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";

const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório");

test("T-2 drill PostgreSQL preserva documento v1 e aplica a identidade v2 na ida, volta e reaplicação", async () => {
  const client = createPrismaClient(url);
  const migration = readFileSync(new URL("../prisma/migrations/20270105142000_f19_nfse_action_identity/migration.sql", import.meta.url), "utf8");
  const [up, runbook] = migration.split("-- down");
  const body = up!.replace(/^BEGIN;\s*/, "").replace(/\s*COMMIT;\s*$/, "");
  const down = runbook!.split(/\r?\n/).filter((line) => line.startsWith("--   ")).map((line) => line.slice(5)).join("\n");
  assert.ok(down.startsWith("ALTER TABLE fiscal_documents"));
  const expected = "CHECK ((((issue_identity_version IS NULL) AND (issue_reissue IS NULL)) OR ((issue_identity_version IS NOT NULL) AND (issue_identity_version = 2) AND (issue_reissue IS NOT NULL))))";
  try {
    await client.$transaction(async (tx) => {
      await tx.$executeRaw`CREATE TEMP TABLE fiscal_documents (id integer PRIMARY KEY, payload_digest text, service_snapshot jsonb) ON COMMIT DROP`;
      await tx.$executeRaw`INSERT INTO pg_temp.fiscal_documents VALUES (1, 'historical-digest', '{"serviceCode":"INTERNAL"}'::jsonb)`;
      const readLegacy = () => tx.$queryRaw<Array<{ payload_digest: string; service_snapshot: object }>>`
        SELECT payload_digest, service_snapshot FROM pg_temp.fiscal_documents WHERE id = 1`;
      const original = await readLegacy();
      const readConstraint = () => tx.$queryRaw<Array<{ name: string; definition: string }>>`
        SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'pg_temp.fiscal_documents'::regclass AND conname = 'fiscal_documents_issue_identity_chk'`;
      await tx.$executeRawUnsafe(body);
      assert.deepEqual(await readLegacy(), original);
      assert.deepEqual(await readConstraint(), [{ name: "fiscal_documents_issue_identity_chk", definition: expected }]);
      assert.deepEqual(await tx.$queryRaw`SELECT issue_identity_version, issue_reissue FROM pg_temp.fiscal_documents WHERE id = 1`,
        [{ issue_identity_version: null, issue_reissue: null }]);
      for (const [version, intent] of [[null, true], [2, null], [1, false]] as const) {
        await tx.$executeRaw`SAVEPOINT invalid_identity`;
        await assert.rejects(tx.$executeRaw`
          INSERT INTO pg_temp.fiscal_documents (id, issue_identity_version, issue_reissue)
          VALUES (2, ${version}::integer, ${intent}::boolean)`, /fiscal_documents_issue_identity_chk/);
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT invalid_identity`;
      }
      await tx.$executeRaw`INSERT INTO pg_temp.fiscal_documents (id, issue_identity_version, issue_reissue) VALUES (2, 2, false)`;
      assert.deepEqual(await tx.$queryRaw`SELECT issue_identity_version, issue_reissue FROM pg_temp.fiscal_documents WHERE id = 2`,
        [{ issue_identity_version: 2, issue_reissue: false }]);
      await tx.$executeRaw`DELETE FROM pg_temp.fiscal_documents WHERE id = 2`;
      await tx.$executeRawUnsafe(down);
      assert.deepEqual(await readConstraint(), []);
      assert.deepEqual(await readLegacy(), original);
      await tx.$executeRawUnsafe(body);
      assert.deepEqual(await readConstraint(), [{ name: "fiscal_documents_issue_identity_chk", definition: expected }]);
      assert.deepEqual(await readLegacy(), original);
    });
  } finally {
    await client.$disconnect();
  }
});
