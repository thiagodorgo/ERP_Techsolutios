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

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261204110000_add_notification_dispatches";
function statements() {
  return readFileSync(
    path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"),
    "utf8",
  )
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((value) => value.trim())
    .filter((value) => value && !/^(BEGIN|COMMIT)$/i.test(value));
}

if (!connectionString) {
  test(`B-LEG-M08-05: drill ${MIGRATION} exige DATABASE_URL`, {
    skip: "Defina DATABASE_URL.",
  });
} else {
  const shared = createPrismaClient(connectionString);
  test.after(async () => shared.$disconnect());
  test("B-LEG-M08-05 T-D1: catálogo tem RLS forçada, FKs tenant-first, índices parciais e CHECK da sequência", async () => {
    const [rls] = await shared.$queryRawUnsafe<
      Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >(
      `SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='process_notification_dispatches'::regclass`,
    );
    assert.equal(rls.relrowsecurity, true);
    assert.equal(rls.relforcerowsecurity, true);
    const constraints = await shared.$queryRawUnsafe<Array<{ def: string }>>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='process_notification_dispatches'::regclass`,
    );
    assert.ok(
      constraints.some((row) =>
        /FOREIGN KEY .*notification_id.*REFERENCES .*process_notifications/i.test(row.def),
      ),
    );
    assert.ok(
      constraints.some((row) =>
        /FOREIGN KEY .*recipient_contact_id.*REFERENCES .*party_contacts/i.test(row.def),
      ),
    );
    const indexes = await shared.$queryRawUnsafe<Array<{ indexdef: string }>>(
      `SELECT indexdef FROM pg_indexes WHERE tablename='process_notification_dispatches'`,
    );
    assert.ok(
      indexes.some((row) => /WHERE .*voided_at.*IS NULL/i.test(row.indexdef)),
    );
    assert.ok(
      indexes.some((row) =>
        /client_action_id.*WHERE .*client_action_id.*IS NOT NULL/i.test(row.indexdef),
      ),
    );
    // T-D1 (estudo §4.2, item 8 do §5) — o índice de "um envio em aberto por pessoa" conferido PELO NOME e pelo
    // texto inteiro (3 colunas; devolvido OU anulado libera a pessoa), nunca por `some(regex)`.
    const [open] = await shared.$queryRawUnsafe<Array<{ indexdef: string }>>(
      `SELECT indexdef FROM pg_indexes WHERE tablename='process_notification_dispatches' AND indexname='process_notification_dispatches_open_recipient_key'`,
    );
    assert.equal(
      open?.indexdef.replace(/\bpublic\./g, "").replace(/\s+/g, " "),
      "CREATE UNIQUE INDEX process_notification_dispatches_open_recipient_key ON process_notification_dispatches USING btree (tenant_id, notification_id, recipient_party_id) WHERE ((returned_at IS NULL) AND (voided_at IS NULL) AND (recipient_party_id IS NOT NULL))",
    );
    const [sequenceCheck] = await shared.$queryRawUnsafe<Array<{ def: string }>>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='process_notification_dispatches'::regclass AND conname='process_notification_dispatches_sequence_chk'`,
    );
    assert.equal(sequenceCheck?.def, "CHECK ((sequence >= 1))");
  });
  test("B-LEG-M08-05: cada prefixo quebrado reverte no banco descartável", async () => {
    const body = statements();
    assert.ok(body.length >= 10);
    const admin = createPrismaClient(connectionString);
    let drill: ReturnType<typeof createPrismaClient> | undefined;
    let databaseName: string | undefined;
    try {
      const source = new URL(connectionString);
      const base =
        decodeURIComponent(source.pathname.replace(/^\//, "")) || "postgres";
      databaseName =
        `${base}_m0805_${randomUUID().replaceAll("-", "").slice(0, 8)}`.slice(
          0,
          63,
        );
      assert.match(databaseName, /^[a-z0-9_]+$/);
      await admin.$executeRawUnsafe(
        `CREATE DATABASE "${databaseName}" TEMPLATE template0`,
      );
      const target = new URL(connectionString);
      target.pathname = `/${databaseName}`;
      const cli = createRequire(path.join(ROOT, "package.json")).resolve(
        "prisma/build/index.js",
      );
      execFileSync(process.execPath, [cli, "migrate", "deploy"], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: target.toString() },
        stdio: "pipe",
      });
      drill = createPrismaClient(target.toString());
      const [{ oidBefore }] = await drill.$queryRawUnsafe<
        Array<{ oidBefore: string }>
      >(
        `SELECT 'process_notification_dispatches'::regclass::oid::text AS "oidBefore"`,
      );
      const exercised: number[] = [];
      for (let prefix = 1; prefix <= body.length; prefix++) {
        await assert.rejects(
          drill.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(
              `DROP TABLE "process_notification_dispatches"`,
            );
            await tx.$executeRawUnsafe(
              `ALTER TABLE "party_contacts" DROP CONSTRAINT "party_contacts_tenant_party_id_key"`,
            );
            // A migração de apresentações passou a referenciar a chave removida neste ensaio.
            await tx.$executeRawUnsafe(
              `ALTER TABLE "impound_presentations" DROP CONSTRAINT "impound_presentations_tenant_process_notification_fk"`,
            );
            await tx.$executeRawUnsafe(
              `ALTER TABLE "process_notifications" DROP CONSTRAINT "process_notifications_tenant_process_id_key", DROP CONSTRAINT "process_notifications_issue_note_len_chk", DROP COLUMN "issue_note"`,
            );
            for (const statement of body.slice(0, prefix))
              await tx.$executeRawUnsafe(statement);
            await tx.$executeRawUnsafe(
              `SELECT * FROM notification_dispatch_prefix_failure_${prefix}`,
            );
          }),
          new RegExp(`notification_dispatch_prefix_failure_${prefix}`),
        );
        const [{ oidAfter }] = await drill.$queryRawUnsafe<
          Array<{ oidAfter: string }>
        >(
          `SELECT 'process_notification_dispatches'::regclass::oid::text AS "oidAfter"`,
        );
        assert.equal(oidAfter, oidBefore);
        exercised.push(prefix);
      }
      assert.deepEqual(
        exercised,
        body.map((_value, index) => index + 1),
      );
    } finally {
      await drill?.$disconnect();
      if (databaseName)
        await admin.$executeRawUnsafe(
          `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
        );
      await admin.$disconnect();
    }
  });
}
