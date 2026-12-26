import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withRoleCatalogLock } from "./helpers/auth-identity-fixture.js";

// B-LEG-M02-05 (vfd-013) — drill da migração que acrescenta 'invalidated' à regra `attachments_status_check`.
// (1) No banco migrado, a regra aceita os cinco estados e recusa um estado fora da lista.
// (2) Todo prefixo quebrado do corpo da migração reverte inteiro: a regra original segue no lugar, sem buraco.

const connectionString = process.env.DATABASE_URL;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION = "20261130020000_allow_invalidated_attachment_status";
const STATUSES = ["stored", "rejected", "scan_failed", "pending_review", "invalidated"];

function bodyStatements(): string[] {
  return readFileSync(path.join(ROOT, "prisma", "migrations", MIGRATION, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement));
}

if (!connectionString) {
  test("B-LEG-M02-05: drill da migração do estado de invalidação exige DATABASE_URL", {
    skip: `Defina DATABASE_URL para executar o drill ${MIGRATION}.`,
  });
} else {
  const db = createPrismaClient(connectionString);
  test.after(async () => db.$disconnect());

  async function statusCheckDefinition(table: string): Promise<string | undefined> {
    const rows = (await db.$queryRawUnsafe(
      `SELECT pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = $1 AND c.conname = 'attachments_status_check'`,
      table,
    )) as Array<{ def: string }>;
    return rows[0]?.def;
  }

  test("B-LEG-M02-05: banco migrado aceita 'invalidated' e mantém os quatro estados anteriores", async () => {
    const def = await statusCheckDefinition("attachments");
    assert.ok(def, "a regra attachments_status_check existe");
    for (const status of STATUSES) assert.match(def, new RegExp(`'${status}'`), `a regra aceita ${status}`);

    // A regra continua fechada: um estado fora da lista é recusado (23514), dentro de transação que reverte.
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `CREATE TEMP TABLE m0205_status_probe (status TEXT, CONSTRAINT probe_check CHECK (${def.replace(/^CHECK\s*/i, "")}))`,
        );
        for (const status of STATUSES) await tx.$executeRawUnsafe(`INSERT INTO m0205_status_probe VALUES ($1)`, status);
        await tx.$executeRawUnsafe(`INSERT INTO m0205_status_probe VALUES ('deleted')`);
      }),
      /probe_check|23514|violates check constraint/,
    );
  });

  test("B-LEG-M02-05: todo prefixo quebrado da migração reverte integralmente", async () => {
    const statements = bodyStatements();
    assert.equal(statements.length, 2, "o drill acompanha as duas sentenças DDL da migração");

    // Arnês: tabela temporária com a regra ORIGINAL (a de 20260821000000_add_attachments), mesmo nome de regra.
    const drillStatements = statements.map((statement) => statement.replaceAll('"attachments"', '"m0205_attachments_drill"'));
    const original = `CHECK ((status = ANY (ARRAY['stored'::text, 'rejected'::text, 'scan_failed'::text, 'pending_review'::text])))`;
    const createHarness = `CREATE TEMP TABLE "m0205_attachments_drill" ("status" TEXT NOT NULL,
      CONSTRAINT "attachments_status_check" CHECK ("status" IN ('stored','rejected','scan_failed','pending_review')))`;

    for (let prefix = 1; prefix <= drillStatements.length; prefix += 1) {
      await assert.rejects(
        db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(createHarness);
          for (const statement of drillStatements.slice(0, prefix)) await tx.$executeRawUnsafe(statement);
          await tx.$executeRawUnsafe(`SELECT * FROM m0205_prefix_failure_${prefix}`);
        }),
        new RegExp(`m0205_prefix_failure_${prefix}`),
      );
      assert.equal(await statusCheckDefinition("m0205_attachments_drill"), undefined, `prefixo ${prefix}: nada sobra do arnês`);
    }

    // Prefixo 1 aplicado na tabela REAL e quebrado: a regra da tabela real volta intacta (nunca fica sem regra).
    // Sob a trava comum do catálogo: a concessão de permissão feita por outra suíte na mesma tabela disputaria a linha dela (XX000).
    const realBefore = await statusCheckDefinition("attachments");
    await assert.rejects(
      withRoleCatalogLock(db, async (tx) => {
        await tx.$executeRawUnsafe(statements[0]);
        const [{ count }] = (await tx.$queryRawUnsafe(
          `SELECT count(*)::int AS count FROM pg_constraint WHERE conname = 'attachments_status_check'
             AND conrelid = 'attachments'::regclass`,
        )) as Array<{ count: number }>;
        assert.equal(count, 0, "dentro da transação o prefixo 1 tirou a regra");
        throw new Error("prefix-real-failure");
      }),
      /prefix-real-failure/,
    );
    assert.equal(await statusCheckDefinition("attachments"), realBefore, "a regra da tabela real sobrevive ao prefixo quebrado");

    // Corpo completo no arnês: sai da regra original para a nova, que aceita 'invalidated'.
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(createHarness);
        const [{ def: before }] = (await tx.$queryRawUnsafe(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'attachments_status_check'
             AND conrelid = 'm0205_attachments_drill'::regclass`,
        )) as Array<{ def: string }>;
        assert.equal(before, original);
        for (const statement of drillStatements) await tx.$executeRawUnsafe(statement);
        await tx.$executeRawUnsafe(`INSERT INTO "m0205_attachments_drill" VALUES ('invalidated')`);
        throw new Error("rollback-control");
      }),
      /rollback-control/,
    );
  });
}
