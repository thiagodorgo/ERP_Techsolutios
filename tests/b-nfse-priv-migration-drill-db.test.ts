import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const sql = readFileSync(new URL("../prisma/migrations/20261230163000_nfse_private_providers/migration.sql", import.meta.url), "utf8");
test("T-MIG seleção privada conserva registros antigos e exige versão imutável", async () => {
  assert.ok(process.env.DATABASE_URL, "Este teste exige o PostgreSQL descartável do CI.");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const schema = `nfse_private_${randomUUID().replaceAll("-", "")}`;
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    await client.query("CREATE TABLE tenant_fiscal_settings (id integer PRIMARY KEY, tenant_id uuid NOT NULL)");
    const tenant = randomUUID();
    await client.query("INSERT INTO tenant_fiscal_settings (id, tenant_id) VALUES (1, $1)", [tenant]);
    await client.query(sql);
    const first = await client.query("SELECT provider_code, provider_environment, provider_contract_version, provider_route FROM tenant_fiscal_settings WHERE tenant_id = $1 AND id = 1", [tenant]);
    assert.deepEqual(first.rows, [{ provider_code: "NATIONAL", provider_environment: "sandbox", provider_contract_version: "1.02", provider_route: "national" }]);
    await assert.rejects(client.query("UPDATE tenant_fiscal_settings SET provider_code='FOCUSNFE', provider_contract_version='focus-v2' WHERE tenant_id=$1 AND id=1", [tenant]), { code: "23514" });
    await assert.rejects(client.query("INSERT INTO tenant_fiscal_settings(id,tenant_id,provider_code,provider_contract_version) VALUES (2,$1,'FOCUSNFE','1.02')", [tenant]), { code: "23514" });
    await assert.rejects(client.query("INSERT INTO tenant_fiscal_settings(id,tenant_id,provider_code,provider_contract_version) VALUES (3,$1,'NFEIO','nfeio-v1')", [tenant]), { code: "23514" });
    const records = await client.query("SELECT id,provider_code FROM tenant_fiscal_settings WHERE tenant_id=$1 ORDER BY id", [tenant]);
    assert.deepEqual(records.rows, [{ id: 1, provider_code: "NATIONAL" }]);
    await client.query("SET search_path TO public");
    const normalize = (value: string) => value.replace(/\s+|[()]/g, "").replaceAll("::text", "");
    const constraints = await client.query("SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass AND conname LIKE 'tenant_fiscal_settings_provider_%' ORDER BY conname", [`${schema}.tenant_fiscal_settings`]);
    assert.deepEqual(constraints.rows.map(row => ({ name: row.conname, definition: normalize(row.definition) })), [
      { name: "tenant_fiscal_settings_provider_contract_chk", definition: normalize("CHECK ((provider_code='NATIONAL' AND provider_contract_version='1.02' AND provider_route='national') OR (provider_code='FOCUSNFE' AND provider_contract_version='focus-v2') OR (provider_code='NFEIO' AND provider_contract_version='nfeio-v1' AND provider_emitter_id IS NOT NULL) OR (provider_code='PLUGNOTAS' AND provider_contract_version='2.4.2'))") },
      { name: "tenant_fiscal_settings_provider_emitter_chk", definition: normalize("CHECK (provider_emitter_id IS NULL OR provider_emitter_id ~ '^[a-zA-Z0-9_-]{1,160}$')") },
      { name: "tenant_fiscal_settings_provider_environment_chk", definition: normalize("CHECK (provider_environment = ANY (ARRAY['sandbox','production']))") },
      { name: "tenant_fiscal_settings_provider_profile_chk", definition: normalize("CHECK (provider_fiscal_profile IS NULL OR jsonb_typeof(provider_fiscal_profile) = 'object')") },
      { name: "tenant_fiscal_settings_provider_route_chk", definition: normalize("CHECK (provider_route = ANY (ARRAY['municipal','national']))") },
    ]);
    const trigger = await client.query("SELECT tgname, pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgrelid=$1::regclass AND NOT tgisinternal", [`${schema}.tenant_fiscal_settings`]);
    assert.deepEqual(trigger.rows, [{ tgname: "tenant_fiscal_settings_provider_immutable", definition: `CREATE TRIGGER tenant_fiscal_settings_provider_immutable BEFORE UPDATE ON ${schema}.tenant_fiscal_settings FOR EACH ROW EXECUTE FUNCTION ${schema}.guard_fiscal_provider_version()` }]);
  } finally {
    await client.query("RESET search_path");
    await client.end();
  }
});
