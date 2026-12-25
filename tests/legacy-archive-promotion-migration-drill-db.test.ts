// B-LEG-M14-03P — drill da migração que ativa a chave da promoção e amplia o tipo fechado da fila
// durável de aprovações. Nome citado literalmente para o guard G6 de
// `scripts/migration-transaction-guard.mjs` (migração nova com mais de uma sentença exige drill).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { grantStatements, provisionMigrationGrants } from "./helpers/migration-grant-statements.js";

const MIGRATION_NAME = "20261203020000_grant_legacy_archive_promotion";
const MIGRATION_URL = new URL(`../prisma/migrations/${MIGRATION_NAME}/migration.sql`, import.meta.url);
const ENTITIES = ["work_order", "checklist_run", "evidence", "legacy_archive_export", "legacy_archive_promotion"] as const;
// Papéis de ORGANIZAÇÃO: nenhum recebe a chave — a concessão da migração é só do tenant_admin.
// `super_admin` e `platform_admin` ficam FORA deste elenco porque o provisionamento do CI
// (`npm run db:seed`) persiste para eles o catálogo integral; a execução ainda os recusa no serviço (P2).
const TENANT_ROLES = ["manager", "operator", "finance", "inventory", "field_technician", "auditor", "support"] as const;
const PLATFORM_ROLES = ["super_admin", "platform_admin"] as const;

async function sql(): Promise<string> {
  return (await readFile(MIGRATION_URL, "utf8")).replaceAll("\r\n", "\n");
}

test("B-LEG-M14-03P M1: migração transacional ativa só a chave da promoção e a concede só ao administrador", async () => {
  const text = await sql();
  assert.match(text, /^--[\s\S]*?\nBEGIN;\n/, "comentário + BEGIN; no topo (D-MIGRACAO-COM-TRANSACAO-EXPLICITA)");
  assert.match(text, /\nCOMMIT;\s*$/, "COMMIT; no fim");
  assert.match(text, /\('legacy_archive:promote',/, "a chave nova é inserida");
  assert.match(text, /ON CONFLICT \(key\) DO NOTHING/, "reiniciar a migração não quebra");
  assert.match(text, /r\.key = 'tenant_admin'/, "concessão mínima: só o administrador da organização");
  for (const role of ["manager", "operator", "finance", "inventory", "field_technician", "auditor", "support", "super_admin", "platform_admin"]) {
    assert.equal(text.includes(`r.key = '${role}'`), false, `${role} NÃO recebe a chave da promoção`);
  }
  for (const future of ["legacy_import:read", "platform:legacy-import:read", "legacy_archive:read_financial", "impound:create"]) {
    assert.equal(text.includes(`('${future}'`), false, `${future} não entra de carona`);
  }
  assert.doesNotMatch(text, /DROP TABLE|TRUNCATE|DELETE FROM|UPDATE "/i, "aditiva: não apaga nem reescreve dado");
});

test("B-LEG-M14-03P M2: o CHECK da fila durável preserva as entidades anteriores e acrescenta a promoção", async () => {
  const text = await sql();
  assert.match(text, /DROP CONSTRAINT "operational_approvals_entity_type_check"/);
  assert.match(text, /ADD CONSTRAINT "operational_approvals_entity_type_check"/);
  for (const entity of ENTITIES) {
    assert.ok(text.includes(`'${entity}'`), `${entity} continua no tipo fechado`);
  }
});

test("B-LEG-M14-03P M3: catálogo PostgreSQL aplicado preserva o CHECK e a concessão mínima", async () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return;
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const db = createPrismaClient(databaseUrl);
  try {
    const constraints = await db.$queryRawUnsafe<Array<{ definition: string }>>(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = 'operational_approvals_entity_type_check'`,
    );
    const definition = constraints[0]?.definition ?? "";
    for (const entity of ENTITIES) assert.match(definition, new RegExp(entity), `${entity} no CHECK aplicado`);

    await provisionMigrationGrants(db, ["tenant_admin", "manager", "operator", "finance", "inventory", "field_technician", "auditor", "support"], grantStatements(MIGRATION_NAME));
    const grants = await db.$queryRawUnsafe<Array<{ role: string }>>(
      `SELECT r.key AS role FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE p.key = 'legacy_archive:promote' AND r.tenant_id IS NULL ORDER BY 1`,
    );
    const granted = grants.map((row) => row.role);
    assert.ok(granted.includes("tenant_admin"), "a migração concede a chave ao tenant_admin no banco");
    for (const role of TENANT_ROLES) {
      assert.equal(granted.includes(role), false, `${role} NÃO recebe a chave no banco`);
    }
    const foraDoContrato = granted.filter((role) => role !== "tenant_admin" && !(PLATFORM_ROLES as readonly string[]).includes(role));
    assert.deepEqual(foraDoContrato, [], "fora o tenant_admin, só os papéis de plataforma herdam a chave pelo catálogo integral");

    const permissions = await db.$queryRawUnsafe<Array<{ description: string }>>(
      `SELECT description FROM permissions WHERE key = 'legacy_archive:promote'`,
    );
    assert.equal(permissions.length, 1);
    assert.equal(permissions[0]!.description.includes("outro administrador"), true, "a descrição diz que outro administrador decide");
  } finally {
    await db.$disconnect();
  }
});
