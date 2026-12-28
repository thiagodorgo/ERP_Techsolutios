import "dotenv/config";

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";

const connectionString = process.env.DATABASE_URL?.trim();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261220010001_version_impound_presentations";
const MIGRATION_SQL = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8").replace(/\r\n/g, "\n");
const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;
const DROP_LEGACY_VERSION_FKS = `ALTER TABLE impound_presentations
  DROP CONSTRAINT IF EXISTS impound_presentations_legacy_closure_fk,
  DROP CONSTRAINT IF EXISTS impound_presentations_legacy_notice_fk`;

function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: string | undefined;
  let index = 0;
  while (index < sql.length) {
    const char = sql[index]!;
    if (quote === undefined) {
      if (char === "'") {
        quote = "'";
        current += char;
        index += 1;
        continue;
      }
      const dollar = DOLLAR_TAG.exec(sql.slice(index));
      if (dollar) {
        quote = dollar[0];
        current += dollar[0];
        index += dollar[0].length;
        continue;
      }
      if (char === ";") {
        statements.push(current);
        current = "";
        index += 1;
        continue;
      }
      current += char;
      index += 1;
      continue;
    }
    if (quote === "'") {
      if (char === "'" && sql[index + 1] === "'") {
        current += "''";
        index += 2;
        continue;
      }
      if (char === "'") quote = undefined;
      current += char;
      index += 1;
      continue;
    }
    if (sql.startsWith(quote, index)) {
      current += quote;
      index += quote.length;
      quote = undefined;
      continue;
    }
    current += char;
    index += 1;
  }
  if (current.trim()) statements.push(current);
  return statements.map((statement) => statement.trim()).filter(Boolean);
}

function migrationStatements(sql = MIGRATION_SQL): string[] {
  const executable = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  return splitStatements(executable).filter((statement) => !/^(BEGIN|COMMIT)$/i.test(statement));
}

function normalized(value: string): string {
  return value.replaceAll('"', "").replace(/\s+/g, " ").trim().toLowerCase();
}

if (!connectionString) {
  test(`B-RAP-REPARO: drill ${MIGRATION} exige DATABASE_URL`, { skip: "Defina DATABASE_URL." });
} else {
  const db = createPrismaClient(connectionString);
  test.after(async () => db.$disconnect());

  test("B-RAP-REPARO: catálogo prende RLS, CHECKs, FKs, índice e append-only pelo nome e texto inteiro", async () => {
    const [table] = await db.$queryRawUnsafe<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'impound_presentation_versions'::regclass",
    );
    assert.deepEqual(table, { relrowsecurity: true, relforcerowsecurity: true });

    const constraints = await db.$queryRawUnsafe<Array<{ conname: string; definition: string }>>(
      "SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'impound_presentation_versions'::regclass ORDER BY conname",
    );
    const byName = new Map(constraints.map((row) => [row.conname, normalized(row.definition)]));
    assert.equal(byName.get("impound_presentation_versions_reason_check"), "check (((char_length(btrim(reason)) >= 5) and (char_length(btrim(reason)) <= 500)))");
    assert.equal(byName.get("impound_presentation_versions_tenant_id_fkey"), "foreign key (tenant_id) references tenants(id) on update cascade on delete restrict");
    assert.equal(byName.get("impound_presentation_versions_tenant_id_presentation_id_fkey"), "foreign key (tenant_id, presentation_id) references impound_presentations(tenant_id, id) on update cascade on delete restrict");

    const [versionCheck] = await db.$queryRawUnsafe<Array<{ definition: string }>>(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'impound_presentations_version_positive_check' AND conrelid = 'impound_presentations'::regclass",
    );
    assert.equal(normalized(versionCheck.definition), "check ((version > 0))");

    const [policy] = await db.$queryRawUnsafe<Array<{ policyname: string; qual: string; with_check: string }>>(
      "SELECT policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'impound_presentation_versions'",
    );
    const tenantPredicate = "(tenant_id = (current_setting('app.current_tenant_id'::text, true))::uuid)";
    assert.deepEqual(policy, {
      policyname: "impound_presentation_versions_tenant_isolation",
      qual: tenantPredicate,
      with_check: tenantPredicate,
    });

    const [index] = await db.$queryRawUnsafe<Array<{ indexdef: string }>>(
      "SELECT indexdef FROM pg_indexes WHERE indexname = 'impound_presentation_versions_tenant_presentation_recorded_idx'",
    );
    assert.equal(normalized(index.indexdef), "create index impound_presentation_versions_tenant_presentation_recorded_idx on public.impound_presentation_versions using btree (tenant_id, presentation_id, recorded_at, id)");

    const [trigger] = await db.$queryRawUnsafe<Array<{ definition: string }>>(
      "SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgname = 'impound_presentation_versions_block_mutation' AND NOT tgisinternal",
    );
    assert.equal(normalized(trigger.definition), "create trigger impound_presentation_versions_block_mutation before delete or update on public.impound_presentation_versions for each row execute function impound_presentation_versions_block_mutation()");
  });

  test("M05-08a T-M01: índice de versões e vínculos compostos preservam o catálogo", async () => {
    const [index] = await db.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
        AND indexname = 'impound_presentation_versions_tenant_presentation_version_idx'
    `;
    assert.equal(normalized(index.indexdef),
      "create index impound_presentation_versions_tenant_presentation_version_idx on public.impound_presentation_versions using btree (tenant_id, presentation_id, version desc)");
    const constraints = await db.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'impound_presentation_versions'::regclass
        AND conname IN ('impound_presentation_versions_process_fk', 'impound_presentation_versions_previous_fk')
      ORDER BY conname
    `;
    assert.deepEqual(constraints.map(({ name, definition }) => [name, normalized(definition)]), [
      ["impound_presentation_versions_previous_fk", "foreign key (tenant_id, presentation_id, previous_version_id) references impound_presentation_versions(tenant_id, presentation_id, id) on update cascade on delete restrict"],
      ["impound_presentation_versions_process_fk", "foreign key (tenant_id, process_id, presentation_id) references impound_presentations(tenant_id, process_id, id) on update cascade on delete restrict"],
    ]);
  });

  test("B-RAP-REPARO: todo prefixo quebrado reverte sem perder a migração aplicada", async () => {
    const body = migrationStatements();
    assert.equal(body.length, 8, "o drill acompanha exatamente as oito sentenças da migração");
    const admin = createPrismaClient(connectionString);
    let drill: ReturnType<typeof createPrismaClient> | undefined;
    let databaseName: string | undefined;
    try {
      const source = new URL(connectionString);
      const base = decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
      databaseName = `${base}_brapdrill_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(0, 63);
      assert.match(databaseName, /^[a-z0-9_]+$/, "o banco do drill tem nome validado antes de existir");
      await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
      const target = new URL(connectionString);
      target.pathname = `/${databaseName}`;
      const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
      execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: target.toString() },
        stdio: "pipe",
      });
      drill = createPrismaClient(target.toString());

      const exercised: number[] = [];
      for (let prefix = 1; prefix <= body.length; prefix += 1) {
        await assert.rejects(
          drill.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('DROP TRIGGER "impound_presentation_versions_block_mutation" ON "impound_presentation_versions"');
            await tx.$executeRawUnsafe('DROP FUNCTION "impound_presentation_versions_block_mutation"()');
            await tx.$executeRawUnsafe(DROP_LEGACY_VERSION_FKS);
            await tx.$executeRawUnsafe('DROP TABLE "impound_presentation_versions"');
            await tx.$executeRawUnsafe('ALTER TABLE "impound_presentations" DROP CONSTRAINT "impound_presentations_version_positive_check", DROP COLUMN "version"');
            for (const statement of body.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
            await tx.$executeRawUnsafe(`SELECT * FROM b_rap_reparo_prefix_failure_${prefix}`);
          }),
          new RegExp(`b_rap_reparo_prefix_failure_${prefix}`),
        );
        const [state] = await drill.$queryRawUnsafe<Array<{ table_exists: boolean; version_exists: boolean }>>(
          "SELECT to_regclass('public.impound_presentation_versions') IS NOT NULL AS table_exists, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='impound_presentations' AND column_name='version') AS version_exists",
        );
        assert.deepEqual(state, { table_exists: true, version_exists: true }, `prefixo ${prefix} restaurou o estado migrado`);
        exercised.push(prefix);
      }
      assert.deepEqual(exercised, body.map((_statement, index) => index + 1));

      const relationOids = () => drill!.$queryRaw<Array<{ name: string; oid: string }>>`
        SELECT relname AS name, oid::text FROM pg_class
        WHERE oid IN ('impound_presentations'::regclass, 'impound_presentation_versions'::regclass,
                      'process_notifications'::regclass, 'attachments'::regclass)
        ORDER BY relname
      `;
      const previousOids = await relationOids();
      const additions = [
        {
          name: "20261231110000_link_impound_presentation_notice",
          reverse: ["ALTER TABLE impound_presentations DROP COLUMN notification_id"],
        },
        {
          name: "20261231110100_snapshot_impound_presentations",
          reverse: [
            "DROP TRIGGER impound_presentations_record_original ON impound_presentations",
            "DROP FUNCTION impound_presentations_record_original()",
            DROP_LEGACY_VERSION_FKS,
            `ALTER TABLE impound_presentation_versions
              DROP CONSTRAINT impound_presentation_versions_previous_fk,
              DROP CONSTRAINT impound_presentation_versions_tenant_presentation_id_key,
              DROP COLUMN process_id, DROP COLUMN version, DROP COLUMN kind,
              DROP COLUMN snapshot, DROP COLUMN previous_version_id,
              ALTER COLUMN reason SET NOT NULL, ALTER COLUMN recorded_by SET NOT NULL`,
            "ALTER TABLE impound_presentations DROP CONSTRAINT impound_presentations_tenant_process_id_key",
          ],
        },
        {
          name: "20261231110200_require_impound_presentation_act_proof",
          reverse: [
            "DROP TRIGGER impound_presentations_require_closure_evidence ON impound_presentations",
            "DROP FUNCTION impound_presentations_require_closure_evidence()",
            "DROP TRIGGER impound_retain_presentation_proof ON attachments",
            "DROP FUNCTION impound_retain_presentation_proof()",
            "ALTER TABLE impound_presentations DROP COLUMN presented_reason, DROP COLUMN closure_proof_id",
            "ALTER TABLE process_notifications DROP COLUMN issue_proof_id",
          ],
        },
      ];
      for (const migration of additions) {
        const plan = migrationStatements(readFileSync(path.join(ROOT, "prisma", "migrations", migration.name, "migration.sql"), "utf8"));
        assert.ok(plan.length > 1, migration.name);
        for (let prefix = 1; prefix <= plan.length; prefix += 1) {
          await assert.rejects(
            drill.$transaction(async (tx) => {
              for (const statement of migration.reverse) await tx.$executeRawUnsafe(statement);
              for (const statement of plan.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
              await tx.$executeRawUnsafe(`SELECT * FROM m0508a_prefix_failure_${prefix}`);
            }, { timeout: 15_000 }),
            new RegExp(`m0508a_prefix_failure_${prefix}`),
            `${migration.name} prefixo ${prefix}`,
          );
          assert.deepEqual(await relationOids(), previousOids, `${migration.name} prefixo ${prefix} restaura os OIDs`);
        }
      }
    } finally {
      await drill?.$disconnect();
      if (databaseName) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.$disconnect();
    }
  });
}
