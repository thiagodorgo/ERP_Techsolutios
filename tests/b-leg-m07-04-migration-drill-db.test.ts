import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261212175500_fiscal_document_lifecycle";

function lifecycleStatements(): string[] {
  const sql = readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
  return splitStatements(sql)
    .map((statement) => statement.text.trim())
    .filter((statement) => statement.length > 0 && !/^(BEGIN|COMMIT)$/i.test(statement));
}

async function lifecycleCatalog(db: PrismaClient) {
  const [indexes, constraints, relations, functions, policies, triggers] = await Promise.all([
    db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
      "SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('fiscal_documents','fiscal_document_actions','fiscal_document_events') ORDER BY tablename,indexname",
    ),
    db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
      "SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = 'public' AND t.relname IN ('fiscal_documents','fiscal_document_actions','fiscal_document_events') ORDER BY t.relname,c.conname",
    ),
    db.$queryRawUnsafe<Array<{ name: string; enabled: boolean; forced: boolean }>>(
      "SELECT c.relname AS name,c.relrowsecurity AS enabled,c.relforcerowsecurity AS forced FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relname IN ('fiscal_documents','fiscal_document_actions','fiscal_document_events') ORDER BY c.relname",
    ),
    db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
      "SELECT p.proname AS name, pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='fiscal_document_events_block_mutation'",
    ),
    db.$queryRawUnsafe<Array<{ tableName: string; name: string; cmd: string; using: string; withCheck: string }>>(
      "SELECT tablename AS \"tableName\",policyname AS name,cmd,qual AS using,with_check AS \"withCheck\" FROM pg_policies WHERE schemaname='public' AND tablename IN ('fiscal_document_actions','fiscal_document_events') ORDER BY tablename,policyname",
    ),
    db.$queryRawUnsafe<Array<{ name: string; definition: string }>>(
      "SELECT tgname AS name,pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgname='fiscal_document_events_block_mutation'",
    ),
  ]);
  const normalize = (rows: Array<{ name: string; definition: string }>) => rows.map((row) => ({ name: row.name, definition: row.definition.replace(/\s+/g, " ").trim() }));
  return { indexes: normalize(indexes), constraints: normalize(constraints), relations, functions: normalize(functions), policies, triggers: normalize(triggers) };
}

test("T-10 cada prefixo quebrado da migração lifecycle reverte sem resíduo", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória para o drill PostgreSQL");
  const admin = new PrismaClient({ adapter: createPgAdapter(process.env.DATABASE_URL) });
  const source = new URL(process.env.DATABASE_URL);
  const databaseName = `m0704_drill_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(source);
  target.pathname = `/${databaseName}`;
  let db: PrismaClient | undefined;
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    const prismaCli = createRequire(path.join(ROOT, "package.json")).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: target.toString() },
      stdio: "pipe",
    });
    db = new PrismaClient({ adapter: createPgAdapter(target.toString()) });
    const complete = await lifecycleCatalog(db);
    assert.deepEqual(complete.relations, [
      { name: "fiscal_document_actions", enabled: true, forced: true },
      { name: "fiscal_document_events", enabled: true, forced: true },
      { name: "fiscal_documents", enabled: true, forced: true },
    ]);
    assert.equal(complete.indexes.find((row) => row.name === "fiscal_documents_live_charge_type_key")?.definition,
      "CREATE UNIQUE INDEX fiscal_documents_live_charge_type_key ON public.fiscal_documents USING btree (tenant_id, charge_id, document_type) WHERE (status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'CANCELLING'::text]))");
    assert.deepEqual(complete.indexes.filter((row) => row.name.startsWith("fiscal_document_actions_") || row.name.startsWith("fiscal_document_events_")), [
      { name: "fiscal_document_actions_pkey", definition: "CREATE UNIQUE INDEX fiscal_document_actions_pkey ON public.fiscal_document_actions USING btree (id)" },
      { name: "fiscal_document_actions_tenant_actor_action_key", definition: "CREATE UNIQUE INDEX fiscal_document_actions_tenant_actor_action_key ON public.fiscal_document_actions USING btree (tenant_id, actor_id, client_action_id)" },
      { name: "fiscal_document_actions_tenant_document_action_idx", definition: "CREATE INDEX fiscal_document_actions_tenant_document_action_idx ON public.fiscal_document_actions USING btree (tenant_id, document_id, action)" },
      { name: "fiscal_document_actions_tenant_id_id_key", definition: "CREATE UNIQUE INDEX fiscal_document_actions_tenant_id_id_key ON public.fiscal_document_actions USING btree (tenant_id, id)" },
      { name: "fiscal_document_events_pkey", definition: "CREATE UNIQUE INDEX fiscal_document_events_pkey ON public.fiscal_document_events USING btree (id)" },
      { name: "fiscal_document_events_tenant_document_occurred_idx", definition: "CREATE INDEX fiscal_document_events_tenant_document_occurred_idx ON public.fiscal_document_events USING btree (tenant_id, document_id, occurred_at)" },
      { name: "fiscal_document_events_tenant_id_id_key", definition: "CREATE UNIQUE INDEX fiscal_document_events_tenant_id_id_key ON public.fiscal_document_events USING btree (tenant_id, id)" },
    ]);
    assert.deepEqual(complete.constraints.filter((row) => row.name.startsWith("fiscal_document_actions_") || row.name.startsWith("fiscal_document_events_") || row.name.startsWith("fiscal_documents_cancel") || row.name === "fiscal_documents_archive_chk" || row.name === "fiscal_documents_status_chk"), [
      { name: "fiscal_document_actions_action_chk", definition: "CHECK ((action = ANY (ARRAY['cancel'::text, 'archive'::text])))" },
      { name: "fiscal_document_actions_actor_fkey", definition: "FOREIGN KEY (tenant_id, actor_id) REFERENCES users(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
      { name: "fiscal_document_actions_document_fkey", definition: "FOREIGN KEY (tenant_id, document_id) REFERENCES fiscal_documents(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
      { name: "fiscal_document_actions_pkey", definition: "PRIMARY KEY (id)" },
      { name: "fiscal_document_actions_state_chk", definition: "CHECK ((state = ANY (ARRAY['PENDING'::text, 'COMPLETED'::text, 'FAILED'::text])))" },
      { name: "fiscal_document_actions_tenant_fkey", definition: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT" },
      { name: "fiscal_document_events_actor_fkey", definition: "FOREIGN KEY (tenant_id, actor_id) REFERENCES users(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
      { name: "fiscal_document_events_document_fkey", definition: "FOREIGN KEY (tenant_id, document_id) REFERENCES fiscal_documents(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
      { name: "fiscal_document_events_pkey", definition: "PRIMARY KEY (id)" },
      { name: "fiscal_document_events_tenant_fkey", definition: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT" },
      { name: "fiscal_documents_archive_chk", definition: "CHECK (((archived_at IS NULL) OR (status = 'REJECTED'::text)))" },
      { name: "fiscal_documents_cancel_action_fkey", definition: "FOREIGN KEY (tenant_id, cancel_action_id) REFERENCES fiscal_document_actions(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT" },
      { name: "fiscal_documents_cancel_dispatch_chk", definition: "CHECK ((cancel_dispatch_state = ANY (ARRAY['NONE'::text, 'PENDING'::text, 'SENT'::text, 'UNKNOWN'::text, 'DONE'::text, 'FAILED'::text])))" },
      { name: "fiscal_documents_cancel_intent_reason_chk", definition: "CHECK (((cancel_dispatch_state <> ALL (ARRAY['PENDING'::text, 'SENT'::text, 'UNKNOWN'::text])) OR ((NULLIF(btrim(cancel_reason), ''::text) IS NOT NULL) AND (cancel_requested_at IS NOT NULL))))" },
      { name: "fiscal_documents_cancel_reason_chk", definition: "CHECK (((cancel_requested_at IS NULL) OR (cancel_reason IS NOT NULL)))" },
      { name: "fiscal_documents_cancelling_reason_chk", definition: "CHECK (((status <> 'CANCELLING'::text) OR (NULLIF(btrim(cancel_reason), ''::text) IS NOT NULL)))" },
      { name: "fiscal_documents_cancelling_requested_at_chk", definition: "CHECK (((status <> 'CANCELLING'::text) OR (cancel_requested_at IS NOT NULL)))" },
      { name: "fiscal_documents_status_chk", definition: "CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'REJECTED'::text, 'CANCELLING'::text, 'CANCELLED'::text])))" },
    ]);
    const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(complete.policies, [
      { tableName: "fiscal_document_actions", name: "fiscal_document_actions_tenant_isolation", cmd: "ALL", using: predicate, withCheck: predicate },
      { tableName: "fiscal_document_events", name: "fiscal_document_events_tenant_isolation", cmd: "ALL", using: predicate, withCheck: predicate },
    ]);
    assert.deepEqual(complete.triggers, [{ name: "fiscal_document_events_block_mutation", definition: "CREATE TRIGGER fiscal_document_events_block_mutation BEFORE DELETE OR UPDATE ON public.fiscal_document_events FOR EACH ROW EXECUTE FUNCTION fiscal_document_events_block_mutation()" }]);
    assert.deepEqual(complete.functions, [{
      name: "fiscal_document_events_block_mutation",
      definition: "CREATE OR REPLACE FUNCTION public.fiscal_document_events_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $function$ BEGIN RAISE EXCEPTION 'Fiscal document events are immutable' USING ERRCODE = '23001'; END; $function$",
    }]);

    await db.$transaction(async (tx) => {
      const statements = [
        'ALTER TABLE "fiscal_documents" DROP CONSTRAINT "fiscal_documents_cancel_action_fkey"',
        'DROP TABLE "fiscal_document_events"',
        'DROP TABLE "fiscal_document_actions"',
        'DROP FUNCTION fiscal_document_events_block_mutation()',
        'DROP INDEX "fiscal_documents_live_charge_type_key"',
        'DROP INDEX "fiscal_documents_tenant_refresh_due_idx"',
        'DROP INDEX "fiscal_documents_tenant_cancel_lease_idx"',
        'ALTER TABLE "fiscal_documents" DROP CONSTRAINT "fiscal_documents_status_chk", DROP CONSTRAINT "fiscal_documents_cancel_dispatch_chk", DROP CONSTRAINT "fiscal_documents_cancel_reason_chk", DROP CONSTRAINT "fiscal_documents_cancel_intent_reason_chk", DROP CONSTRAINT "fiscal_documents_cancelling_reason_chk", DROP CONSTRAINT "fiscal_documents_cancelling_requested_at_chk", DROP CONSTRAINT "fiscal_documents_archive_chk"',
        'ALTER TABLE "fiscal_documents" DROP COLUMN "number", DROP COLUMN "access_key", DROP COLUMN "confirmed_at", DROP COLUMN "cancelled_at", DROP COLUMN "rejection_message", DROP COLUMN "archived_at", DROP COLUMN "dispatch_generation", DROP COLUMN "refresh_lease_until", DROP COLUMN "refresh_generation", DROP COLUMN "next_refresh_at", DROP COLUMN "cancel_dispatch_state", DROP COLUMN "cancel_lease_until", DROP COLUMN "cancel_generation", DROP COLUMN "cancel_action_id", DROP COLUMN "cancel_reason", DROP COLUMN "cancel_requested_at", DROP COLUMN "cancel_failure_code"',
        "ALTER TABLE \"fiscal_documents\" ADD CONSTRAINT \"fiscal_documents_status_chk\" CHECK (\"status\" IN ('DRAFT','PROCESSING','UNKNOWN','CONFIRMED','REJECTED','CANCELLED'))",
        'CREATE UNIQUE INDEX "fiscal_documents_tenant_charge_type_key" ON "fiscal_documents" ("tenant_id", "charge_id", "document_type")',
      ];
      for (const sql of statements) await tx.$executeRawUnsafe(sql);
    });
    const baseline = await lifecycleCatalog(db);
    const statements = lifecycleStatements();
    assert.ok(statements.length >= 20, "o drill cobre os passos DDL do lifecycle");
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      await assert.rejects(db.$transaction(async (tx) => {
        for (const sql of statements.slice(0, prefix)) await tx.$executeRawUnsafe(sql);
        await tx.$executeRawUnsafe(`SELECT * FROM m0704_prefix_failure_${prefix}`);
      }), `prefixo ${prefix} deve falhar`);
      assert.deepEqual(await lifecycleCatalog(db), baseline, `prefixo ${prefix} não deixa resíduo`);
    }
  } finally {
    await db?.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.$disconnect();
  }
});

test("T-10 índice fiscal único cobre exatamente as situações vivas", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatória para o drill PostgreSQL");
  const admin = new PrismaClient({ adapter: createPgAdapter(process.env.DATABASE_URL) });
  const role = await createEphemeralRole(admin, process.env.DATABASE_URL);
  try {
    const flags = await role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }], "prova usa papel de aplicação sem bypass");
    const indexes = await role.client.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'fiscal_documents' ORDER BY indexname",
    );
    const actual = indexes.find((row) => row.indexname === "fiscal_documents_live_charge_type_key");
    assert.equal(
      actual?.indexdef.replace(/\s+/g, " ").trim(),
      "CREATE UNIQUE INDEX fiscal_documents_live_charge_type_key ON public.fiscal_documents USING btree (tenant_id, charge_id, document_type) WHERE (status = ANY (ARRAY['DRAFT'::text, 'PROCESSING'::text, 'UNKNOWN'::text, 'CONFIRMED'::text, 'CANCELLING'::text]))",
    );
    assert.equal(indexes.some((row) => row.indexname === "fiscal_documents_tenant_charge_type_key"), false);
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
