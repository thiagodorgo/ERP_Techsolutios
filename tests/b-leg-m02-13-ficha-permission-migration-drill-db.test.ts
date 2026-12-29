import "dotenv/config";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// B-LEG-M02-13 (13b) — EM-B01: drill ESTÁTICO da migração de concessão da chave de tela
// `screen:patios:processo:ficha-avaliacao` (`20261214110000_add_impound_ficha_avaliacao_permission`).
// A migração é transacional (BEGIN/COMMIT), aditiva e idempotente (ON CONFLICT ... DO NOTHING) e concede
// EXATAMENTE aos papéis operacionais enumerados pela EM-M0213-DONO — sem negação e sem grant que neutralize a
// herança dos três administradores (super_admin/platform_admin/tenant_admin herdam pelo catálogo; a migração
// inclui o marcador `EM_M0213_TENANT_ADMIN_LIBERADO` documentando que o admin NÃO recebe linha aqui).
//
// O deploy real da migração é exercido pelo próprio job `backend-postgres` (`prisma migrate deploy` antes dos
// testes); o efetivo por papel é provado em `tests/b-leg-m02-13-ficha-effective-permission-db.test.ts`.
// Molde do drill estático: tests/b-leg-m02-13-assessment-fields-migration-drill-db.test.ts (T-A01a).

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATION_NAME = "20261214110000_add_impound_ficha_avaliacao_permission";
const MIGRATION = path.join(ROOT, "prisma", "migrations", MIGRATION_NAME, "migration.sql");
const MIGRACAO_ANTERIOR = "20261214100000_add_intake_inspection_assessment_fields";

const GRANTED_ROLES = [
  "manager",
  "operator",
  "legacy_yard_operator",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
] as const;
const ADMIN_ROLES = ["super_admin", "platform_admin", "tenant_admin"] as const;

const migrationSql = (): string => readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");

test("EM-B01 (estático): migração de concessão transacional, idempotente, exata e sem tocar a herança dos admins", () => {
  const sql = migrationSql();
  assert.match(sql, /^BEGIN;/m, "transação explícita abre");
  assert.match(sql, /^COMMIT;/m, "transação explícita fecha");
  assert.match(MIGRATION_NAME, /^\d{14}_add_impound_ficha_avaliacao_permission$/, "carimbo UTC de 14 dígitos + nome do bloco");
  assert.ok(MIGRATION_NAME.slice(0, 14) > MIGRACAO_ANTERIOR.slice(0, 14), `o carimbo vem depois de ${MIGRACAO_ANTERIOR}`);

  // Idempotência: as duas inserções convergem sem erro numa reaplicação.
  assert.match(sql, /INSERT INTO permissions \(key,\s*description\)[\s\S]*?ON CONFLICT \(key\) DO NOTHING/, "INSERT de permissions idempotente");
  assert.match(sql, /ON CONFLICT \(role_id,\s*permission_id\) DO NOTHING/, "grant de role_permissions idempotente");

  // Concessão exata: os SETE papéis operacionais, na ordem da EM-M0213-DONO, sem pedir mais que eles.
  const roleList = sql.match(/r\.key IN \(([\s\S]*?)\)/);
  assert.ok(roleList, "a migração lista os papéis concedidos por `r.key IN (...)`");
  const listed = [...(roleList![1].matchAll(/'([^']+)'/g))].map((m) => m[1]).filter((_k, i, a) => a.indexOf(_k) === i);
  assert.deepEqual(listed, [...GRANTED_ROLES], "exatamente os sete papéis operacionais enumerados");

  // Nenhum admin recebe linha aqui (a herança deles vem do catálogo, não da migração).
  for (const admin of ADMIN_ROLES) {
    assert.equal(listed.includes(admin), false, `${admin} NÃO é concedido na migração (herda pelo catálogo)`);
  }
  // O marcador que documenta a exceção da herança dos admins está presente (âncora da mutação M25).
  assert.match(sql, /EM_M0213_TENANT_ADMIN_LIBERADO/, "a migração declara que o admin da organização é liberado por herança");

  // A descrição da chave é informada.
  assert.match(sql, /Tela|Ficha de Avaliação|dossiê/i, "a permissão nasce com descrição em português");

  // Runbook de descida manual — nunca automático.
  assert.match(sql, /-- ROLLBACK/, "runbook de descida presente");
  assert.doesNotMatch(sql, /\bDROP\s+(TABLE|TRIGGER|ROLE)\b/i, "sem DDL destrutiva na migração");
});