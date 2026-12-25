import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { PrismaClient } from "@prisma/client";

import { ensureSharedGlobalRole } from "./shared-global-roles.js";

// -----------------------------------------------------------------------------------------------
// Corpo de concessão de uma migração: só as sentenças de permissão e de concessão (`permissions` e
// `role_permissions`). O drill re-aplica essas sentenças num banco que já rodou a migração inteira
// (job `backend`: `prisma migrate deploy` sem seed) para reproduzir o que a migração teria gravado se
// os papéis GLOBAIS já existissem na hora dela — a pré-condição de produção. DDL (CREATE/ALTER/POLICY/
// FORCE/INDEX) é deixada de fora de propósito: re-executar DDL falharia em banco já migrado.
// -----------------------------------------------------------------------------------------------

/** Uma sentença é de grant se escreve em `permissions` (chave) ou em `role_permissions` (concessão). */
function isGrantStatement(statement: string): boolean {
  return statement.includes("INSERT INTO permissions") || statement.includes("INSERT INTO role_permissions");
}

export function grantStatements(migrationName: string, rootDir?: string): string[] {
  const root = rootDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const sql = readFileSync(path.join(root, "prisma", "migrations", migrationName, "migration.sql"), "utf8").replace(/\r\n/g, "\n");

  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.replace(/;\s*$/, "").trim())
    .filter((statement) => statement && !/^(BEGIN|COMMIT)$/i.test(statement))
    .filter(isGrantStatement);
}

/**
 * Banco só migrado (job `backend`, sem seed): garante os papéis GLOBAIS que o drill mede (mesma trava do
 * provisionamento) e re-aplica o corpo de grant da própria migração. Idempotente.
 */
export async function provisionMigrationGrants(
  db: PrismaClient,
  roles: readonly string[],
  statements: readonly string[],
): Promise<void> {
  for (const key of roles) {
    await ensureSharedGlobalRole(db, { key });
  }
  await db.$transaction(statements.map((statement) => db.$executeRawUnsafe(statement)));
}
