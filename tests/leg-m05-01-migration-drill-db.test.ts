import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = path.join(
  root,
  "prisma",
  "migrations",
  "20261205010000_b_leg_m05_01_payout_rules",
  "migration.sql",
);
const migration = fs.readFileSync(migrationPath, "utf8");
const statements = splitSqlStatements(migration).filter(
  (statement) =>
    statement.toUpperCase() !== "BEGIN" && statement.toUpperCase() !== "COMMIT",
);
const connectionString = process.env.DATABASE_URL;
let prismaPromise: Promise<PrismaClient> | undefined;

function getPrisma(): Promise<PrismaClient> {
  return (prismaPromise ??= import("../src/database/prisma.js").then(
    ({ prisma }) => prisma as PrismaClient,
  ));
}

test("T-10 migração declara transação, RLS forçado e contexto canônico", () => {
  assert.match(migration, /^BEGIN;\s*$/m);
  assert.match(migration, /^COMMIT;\s*$/m);
  assert.doesNotMatch(migration, /^\s*DROP\s/im);
  assert.equal(
    countLiteral(
      migration,
      'ALTER TABLE "payout_recipients" ENABLE ROW LEVEL SECURITY',
    ),
    1,
  );
  assert.equal(
    countLiteral(
      migration,
      'ALTER TABLE "payout_recipients" FORCE ROW LEVEL SECURITY',
    ),
    1,
  );
  assert.equal(
    countLiteral(
      migration,
      'ALTER TABLE "payout_rules" ENABLE ROW LEVEL SECURITY',
    ),
    1,
  );
  assert.equal(
    countLiteral(
      migration,
      'ALTER TABLE "payout_rules" FORCE ROW LEVEL SECURITY',
    ),
    1,
  );
  assert.equal(
    countLiteral(
      migration,
      "current_setting('app.current_tenant_id', true)::uuid",
    ),
    4,
  );
  assert.ok(
    statements.length >= 20,
    "o drill deve enxergar todas as sentenças, inclusive funções PL/pgSQL",
  );
});

if (!connectionString) {
  test("T-10 catálogos e prefixos exigem DATABASE_URL", {
    skip: "Roda no job backend-postgres.",
  });
} else {
  test("T-10 cada prefixo com falha sentinela reverte todos os objetos", async () => {
    const admin = await getPrisma();
    for (let prefix = 1; prefix <= statements.length; prefix += 1) {
      const schema = `m0501_prefix_${prefix}_${randomUUID().replaceAll("-", "")}`;
      await assert.rejects(
        admin.$transaction(
          async (tx) => {
            await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
            await tx.$executeRawUnsafe(
              `SET LOCAL search_path TO "${schema}", public`,
            );
            await tx.$executeRawUnsafe(
              "CREATE TABLE tenants (id uuid PRIMARY KEY)",
            );
            await tx.$executeRawUnsafe(
              "CREATE TABLE yards (id uuid NOT NULL, tenant_id uuid NOT NULL, PRIMARY KEY (id), UNIQUE (tenant_id, id))",
            );
            await tx.$executeRawUnsafe(
              "CREATE TABLE yard_price_sheets (id uuid NOT NULL, tenant_id uuid NOT NULL, yard_id uuid NOT NULL, PRIMARY KEY (id), UNIQUE (tenant_id, id))",
            );
            await tx.$executeRawUnsafe(
              "CREATE TABLE yard_price_sheet_items (id uuid NOT NULL, tenant_id uuid NOT NULL, yard_price_sheet_id uuid NOT NULL, PRIMARY KEY (id), UNIQUE (tenant_id, id))",
            );
            for (const statement of statements.slice(0, prefix)) {
              await tx.$executeRawUnsafe(statement);
            }
            throw new Error(`sentinela_prefixo_${prefix}`);
          },
          { timeout: 60_000, maxWait: 30_000 },
        ),
        new RegExp(`sentinela_prefixo_${prefix}`),
      );
      const residue = await admin.$queryRaw<
        Array<{ namespace: string | null }>
      >`
        SELECT to_regnamespace(${schema})::text AS namespace
      `;
      assert.equal(
        residue[0]?.namespace,
        null,
        `prefixo ${prefix} deixou schema parcial`,
      );
    }
  });

  test("T-10 catálogos conferem RLS/policies por nome e papel sem bypass", async () => {
    const admin = await getPrisma();
    const tables = await admin.$queryRaw<
      Array<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>
    >`
      SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relname IN ('payout_recipients', 'payout_rules')
      ORDER BY relname
    `;
    assert.deepEqual(tables, [
      {
        relname: "payout_recipients",
        relrowsecurity: true,
        relforcerowsecurity: true,
      },
      {
        relname: "payout_rules",
        relrowsecurity: true,
        relforcerowsecurity: true,
      },
    ]);

    const policies = await admin.$queryRaw<
      Array<{ policyname: string; qual: string; with_check: string }>
    >`
      SELECT policyname, qual, with_check
      FROM pg_policies
      WHERE schemaname = 'public'
        AND policyname IN ('payout_recipients_tenant_isolation', 'payout_rules_tenant_isolation')
      ORDER BY policyname
    `;
    const expectedPredicate =
      "(tenant_id = (current_setting('app.current_tenant_id'::text, true))::uuid)";
    assert.deepEqual(policies, [
      {
        policyname: "payout_recipients_tenant_isolation",
        qual: expectedPredicate,
        with_check: expectedPredicate,
      },
      {
        policyname: "payout_rules_tenant_isolation",
        qual: expectedPredicate,
        with_check: expectedPredicate,
      },
    ]);

    const role = await createEphemeralRole(admin, connectionString);
    try {
      const attributes = await admin.$queryRawUnsafe<
        Array<{ rolsuper: boolean; rolbypassrls: boolean }>
      >(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.deepEqual(attributes, [{ rolsuper: false, rolbypassrls: false }]);
    } finally {
      await role.drop();
    }
  });
}

function countLiteral(source: string, literal: string): number {
  return source.split(literal).length - 1;
}

function splitSqlStatements(source: string): string[] {
  const statementsOut: string[] = [];
  let current = "";
  let singleQuoted = false;
  let doubleQuoted = false;
  let dollarTag: string | undefined;
  let lineComment = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (lineComment) {
      current += char;
      if (char === "\n") lineComment = false;
      continue;
    }
    if (
      !singleQuoted &&
      !doubleQuoted &&
      !dollarTag &&
      char === "-" &&
      next === "-"
    ) {
      lineComment = true;
      current += char;
      continue;
    }
    if (!singleQuoted && !doubleQuoted && char === "$") {
      const tag = source.slice(index).match(/^\$[A-Za-z_0-9]*\$/)?.[0];
      if (tag && (!dollarTag || tag === dollarTag)) {
        dollarTag = dollarTag ? undefined : tag;
        current += tag;
        index += tag.length - 1;
        continue;
      }
    }
    if (
      !dollarTag &&
      !doubleQuoted &&
      char === "'" &&
      next === "'" &&
      singleQuoted
    ) {
      current += "''";
      index += 1;
      continue;
    }
    if (!dollarTag && !doubleQuoted && char === "'")
      singleQuoted = !singleQuoted;
    if (!dollarTag && !singleQuoted && char === '"')
      doubleQuoted = !doubleQuoted;
    if (!singleQuoted && !doubleQuoted && !dollarTag && char === ";") {
      const statement = current.trim();
      if (statement) statementsOut.push(statement);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) statementsOut.push(current.trim());
  return statementsOut;
}
