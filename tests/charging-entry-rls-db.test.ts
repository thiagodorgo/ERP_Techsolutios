import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
const migrationSql = readFileSync(new URL("../prisma/migrations/20261211150000_m03_03c_entry_composition/migration.sql", import.meta.url), "utf8");

test("charging-entry-rls-db", async (t) => {
  assert.equal(migrationSql.split("ALTER TABLE charge_entry_receipts FORCE ROW LEVEL SECURITY;").length - 1, 1);
  assert.equal(migrationSql.split("USING (tenant_id = app_current_tenant_id())").length - 1, 1);
  if (!connectionString) return t.skip("PostgreSQL fixture required");
  const admin = new pg.Client({ connectionString }); await admin.connect();
  try {
    const flags = await admin.query("SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid='charge_entry_receipts'::regclass");
    assert.deepEqual(flags.rows, [{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policy = await admin.query("SELECT polname name,pg_get_expr(polqual,polrelid) using_expr,pg_get_expr(polwithcheck,polrelid) check_expr FROM pg_policy WHERE polrelid='charge_entry_receipts'::regclass");
    assert.deepEqual(policy.rows, [{ name: "charge_entry_receipts_tenant_isolation", using_expr: "(tenant_id = app_current_tenant_id())", check_expr: "(tenant_id = app_current_tenant_id())" }]);

    const a = await seed(admin, "a"); const b = await seed(admin, "b");
    const appUrl = new URL(connectionString); appUrl.username = "erp_app_m0303c"; appUrl.password = "local_test_only";
    const app = new pg.Client({ connectionString: appUrl.toString() }); await app.connect();
    try {
      await app.query("BEGIN"); await app.query("SELECT set_config('app.current_tenant_id',$1,true)", [a.tenant]);
      const rows = await app.query("SELECT tenant_id::text FROM charge_entry_receipts ORDER BY tenant_id");
      assert.deepEqual(rows.rows, [{ tenant_id: a.tenant }]);
      await assert.rejects(
        app.query("INSERT INTO charge_entry_receipts(tenant_id,actor_user_id,client_action_id,process_id,request_hash,exempt,exemption_reason,result_charge_ids) VALUES($1,$2,$3,$4,$5,false,NULL,'[]')", [b.tenant,b.actor,randomUUID(),b.process,"c".repeat(64)]),
        (error: any) => error.code === "42501",
      );
      await app.query("ROLLBACK");
    } finally { await app.end(); }
  } finally { await admin.end(); }
});

async function seed(client: pg.Client, tag: string) {
  const tenant = randomUUID(); const actor = randomUUID(); const profile = randomUUID(); const process = randomUUID();
  await client.query("INSERT INTO tenants(id,name,slug) VALUES($1,$2,$3)", [tenant, `Org ${tag}`, `m0303c-rls-${tag}-${randomUUID()}`]);
  await client.query("INSERT INTO users(id,tenant_id,name,email) VALUES($1,$2,'Operador',$3)", [actor,tenant,`${randomUUID()}@example.test`]);
  await client.query("INSERT INTO jurisdiction_profiles(id,tenant_id,name,scope) VALUES($1,$2,$3,'PUBLIC_AGREEMENT')", [profile,tenant,`Perfil ${tag}`]);
  await client.query("INSERT INTO impound_processes(id,tenant_id,profile_id,vehicle_unidentified,unidentified_reason,origin_authority) VALUES($1,$2,$3,true,'Aguardando','Autoridade')", [process,tenant,profile]);
  await client.query("INSERT INTO charge_entry_receipts(tenant_id,actor_user_id,client_action_id,process_id,request_hash,exempt,exemption_reason,result_charge_ids) VALUES($1,$2,$3,$4,$5,false,NULL,'[]')", [tenant,actor,randomUUID(),process,"a".repeat(64)]);
  return { tenant, actor, process };
}
