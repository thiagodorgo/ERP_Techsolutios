import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { partyAccessRetention } from "../src/modules/parties/party.types.js";

if (!process.env.DATABASE_URL) {
  test("T-LGPD-DB: retenção exige banco da janela", { skip: "Executar no backend-postgres." });
} else {
  const { prisma } = await import("../src/database/prisma.js");
  const { setTenantRlsContext } = await import("../src/database/rls.js");
  const { PrismaPartyRepository } = await import("../src/modules/parties/party-prisma.repository.js");
  test("T-LGPD-DB: banco calcula cinco anos, valida base e mantém a trilha imutável", async () => {
    const rollback = new Error("rollback fixture LGPD");
    try {
      await assert.rejects(prisma.$transaction(async (tx) => {
        const suffix = randomUUID();
        const tenant = await tx.tenant.create({ data: { name: "Retenção sintética", slug: `lgpd-${suffix}` } });
        await setTenantRlsContext(tx, tenant.id);
        const party = await tx.party.create({ data: { tenant_id: tenant.id, kind: "PERSON", display_name: "Pessoa sintética", document_type: "NONE", identity_confidence: "PROVISIONAL" } });
        const repository = new PrismaPartyRepository(tx);
        const row = await repository.logAccess({ tenantId: tenant.id, partyId: party.id, actorId: randomUUID(), fieldClass: "PERSONAL_DATA", purpose: "party_detail" });
        assert.equal(row.legalBasis, "LEGAL_OBLIGATION");
        assert.equal(row.retentionUntil.toISOString(), partyAccessRetention(row.accessedAt).retentionUntil.toISOString());
        const rows = await tx.$queryRaw<{ legal_basis: string; retention_until: Date }[]>`
          INSERT INTO party_data_access_logs (tenant_id, party_id, actor_id, field_class, purpose, accessed_at)
          VALUES (${tenant.id}::uuid, ${party.id}::uuid, ${randomUUID()}::uuid, 'PERSONAL_DATA', 'party_detail', '2024-02-29T23:59:59.123Z')
          RETURNING legal_basis, retention_until`;
        assert.equal(rows[0]!.legal_basis, "LEGAL_OBLIGATION");
        assert.equal(rows[0]!.retention_until.toISOString(), "2029-02-28T23:59:59.123Z");
        for (const operation of [
          () => tx.$executeRaw`UPDATE party_data_access_logs SET retention_until = accessed_at WHERE tenant_id = ${tenant.id}::uuid AND id = ${row.id}::uuid`,
          () => tx.$executeRaw`DELETE FROM party_data_access_logs WHERE tenant_id = ${tenant.id}::uuid AND id = ${row.id}::uuid`,
          () => tx.$executeRaw`INSERT INTO party_data_access_logs (tenant_id, party_id, actor_id, field_class, purpose, legal_basis) VALUES (${tenant.id}::uuid, ${party.id}::uuid, ${randomUUID()}::uuid, 'PERSONAL_DATA', 'party_detail', 'CONSENT')`,
        ]) {
          await tx.$executeRawUnsafe("SAVEPOINT retention_guard");
          await assert.rejects(operation);
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT retention_guard");
        }
        assert.equal(await tx.partyDataAccessLog.count({ where: { tenant_id: tenant.id } }), 2);
        throw rollback;
      }, { timeout: 30_000 }), (error) => error === rollback);
    } finally {
      await prisma.$disconnect();
    }
  });
}

// Apply the real migration to the original table definition inside a rolled-back
// schema, so old rows exercise backfill without touching the shared fixture.
if (process.env.DATABASE_URL) {
  test("T-LGPD-02-DB: migração conserva todas as linhas antigas e completa os metadados", async () => {
    const { readFile } = await import("node:fs/promises");
    const { Client } = await import("pg");
    const { withUtcSessionTimezone } = await import("../src/database/pg-connection.js");
    const client = new Client({ connectionString: withUtcSessionTimezone(process.env.DATABASE_URL!) });
    const schema = `lgpd_${randomUUID().replaceAll("-", "")}`;
    assert.match(schema, /^lgpd_[a-f0-9]{32}$/);
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      const foundation = await readFile(new URL("../prisma/migrations/20261202010000_add_parties_foundation/migration.sql", import.meta.url), "utf8");
      const create = foundation.match(/CREATE TABLE "party_data_access_logs" \([\s\S]*?\n\);/)?.[0];
      assert.ok(create);
      await client.query(create);
      const appendOnly = foundation.split(/\r?\n/).filter((line) => line.startsWith("CREATE OR REPLACE FUNCTION parties_append_only_block_mutation()") || line.startsWith('CREATE TRIGGER "party_data_access_logs_block_mutation"')).join("\n");
      assert.ok(appendOnly);
      await client.query(appendOnly);
      await client.query(`INSERT INTO party_data_access_logs (tenant_id, party_id, actor_id, field_class, purpose, accessed_at)
        SELECT $1::uuid, $2::uuid, $3::uuid, 'PERSONAL_DATA', 'party_detail', old_time
          FROM (VALUES ('2024-02-29T23:59:59.123Z'::timestamptz), ('2025-01-01T00:00:00Z'::timestamptz)) seed(old_time)`, [randomUUID(), randomUUID(), randomUUID()]);
      const before = (await client.query("SELECT * FROM party_data_access_logs ORDER BY accessed_at")).rows;
      const migration = await readFile(new URL("../prisma/migrations/20270120080100_m08_party_access_retention/migration.sql", import.meta.url), "utf8");
      assert.match(migration, /^BEGIN;/m);
      assert.match(migration, /COMMIT;\s*$/);
      await client.query(migration.replace(/^BEGIN;\s*/m, "").replace(/COMMIT;\s*$/, ""));
      const after = (await client.query("SELECT * FROM party_data_access_logs ORDER BY accessed_at")).rows;
      assert.equal(after.length, 2);
      for (let index = 0; index < after.length; index++) {
        const { legal_basis, retention_until, ...oldFields } = after[index]!;
        assert.deepEqual(oldFields, before[index]);
        assert.equal(legal_basis, "LEGAL_OBLIGATION");
        assert.equal(retention_until.toISOString(), partyAccessRetention(oldFields.accessed_at).retentionUntil.toISOString());
      }
      const columns = (await client.query("SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'party_data_access_logs' AND column_name IN ('legal_basis','retention_until') ORDER BY column_name", [schema])).rows;
      assert.deepEqual(columns, [{ column_name: "legal_basis", is_nullable: "NO" }, { column_name: "retention_until", is_nullable: "NO" }]);
      // Compare the entire canonical CHECK texts, using PostgreSQL itself to
      // normalize the independently declared acceptance predicates.
      await client.query(`CREATE TABLE retention_expected (
        legal_basis text CONSTRAINT expected_legal CHECK (legal_basis IN ('LEGAL_OBLIGATION','REGULAR_EXERCISE_OF_RIGHTS')),
        accessed_at timestamptz,
        retention_until timestamptz CONSTRAINT expected_retention CHECK (retention_until >= ((accessed_at AT TIME ZONE 'UTC') + interval '5 years') AT TIME ZONE 'UTC')
      )`);
      const expectedChecks = (await client.query("SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'retention_expected'::regclass ORDER BY conname")).rows;
      const checks = (await client.query("SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'party_data_access_logs'::regclass AND conname IN ('party_data_access_logs_legal_basis_chk','party_data_access_logs_retention_chk') ORDER BY conname")).rows;
      assert.deepEqual(checks, expectedChecks.map((row) => ({ ...row, conname: row.conname === "expected_legal" ? "party_data_access_logs_legal_basis_chk" : "party_data_access_logs_retention_chk" })));
      const functions = (await client.query("SELECT proname, prosrc FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = 'party_data_access_logs_set_retention'", [schema])).rows;
      const normalized = (value: string) => value.replace(/\s+/g, " ").trim();
      assert.deepEqual(functions.map((row) => ({ proname: row.proname, prosrc: normalized(row.prosrc) })), [{ proname: "party_data_access_logs_set_retention", prosrc: normalized("BEGIN NEW.retention_until := ((NEW.accessed_at AT TIME ZONE 'UTC') + interval '5 years') AT TIME ZONE 'UTC'; RETURN NEW; END;") }]);
      await client.query(`CREATE TRIGGER expected_block_mutation BEFORE UPDATE OR DELETE ON retention_expected FOR EACH ROW EXECUTE FUNCTION parties_append_only_block_mutation()`);
      await client.query(`CREATE TRIGGER expected_set_retention BEFORE INSERT ON retention_expected FOR EACH ROW EXECUTE FUNCTION party_data_access_logs_set_retention()`);
      const expectedTriggers = (await client.query("SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid = 'retention_expected'::regclass AND NOT tgisinternal ORDER BY tgname")).rows;
      const triggers = (await client.query("SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid = 'party_data_access_logs'::regclass AND NOT tgisinternal ORDER BY tgname")).rows;
      const canonicalTrigger = (value: string) => value.replaceAll("expected_block_mutation", "party_data_access_logs_block_mutation").replaceAll("expected_set_retention", "party_data_access_logs_set_retention").replaceAll("retention_expected", "party_data_access_logs");
      assert.deepEqual(triggers, expectedTriggers.map((row) => ({ ...row, tgname: canonicalTrigger(row.tgname), definition: canonicalTrigger(row.definition) })));
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  });
}
