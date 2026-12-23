import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CENSORED_TENANT_TABLES } from "../src/modules/subscription-billing/metering/censored-tables.js";
import { METERING_ATTACHMENT_MODELS } from "../src/modules/subscription-billing/metering/metering.types.js";

const migration = readFileSync("prisma/migrations/20261202230000_add_legacy_retention/migration.sql", "utf8");
const policy = readFileSync("docs/migracao-legado/lgpd-retencao.md", "utf8");

test("B-LEG-M14-12: migração é aditiva, transacional e tenant-scoped", () => {
  assert.match(migration, /BEGIN;[\s\S]*COMMIT;/);
  assert.doesNotMatch(migration, /^\s*(?:DROP|TRUNCATE|DELETE\s+FROM)\b/im);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /tenant_id = NULLIF\(current_setting\('app.current_tenant_id'/);
});

test("B-LEG-M14-12: ordem e bytes do arquivo entram no rateio", () => {
  assert.equal(CENSORED_TENANT_TABLES.includes("legacy_retention_orders" as never), true);
  assert.equal(METERING_ATTACHMENT_MODELS.includes("historical_attachments" as never), true);
});

test("B-LEG-M14-12: política declara classes, aprovação distinta, manifesto e proteção fiscal", () => {
  for (const marker of ["Fiscal", "Pessoal", "Técnico", "aprovador distinto", "manifesto", "backup oficial"]) {
    assert.equal(policy.includes(marker), true, marker);
  }
});
