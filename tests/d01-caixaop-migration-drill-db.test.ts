import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Client } from "pg";
import { splitStatements } from "../scripts/migration-transaction-guard.mjs";
import { FLEET_PROFILE_DEFAULTS } from "../src/modules/core-saas/permissions/fleet-profile-policy.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";

// Executar na janela de banco: tabelas temporárias isolam o drill dos dados existentes.
test("T-DB-01 perfis existentes: migração idempotente, aditiva e revogação do operador de pátio", async () => {
  assert.ok(process.env.DATABASE_URL, "a janela fornece DATABASE_URL de teste");
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    for (const table of ["roles", "permissions", "role_permissions"]) {
      await client.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    const roles = ["operator", "finance", "legacy_finance", "manager", "inventory", "field_dispatcher", "tenant_admin", "legacy_yard_operator", "auditor"] as const;
    await client.query("INSERT INTO roles (key, name, scope) SELECT key, key, 'tenant' FROM unnest($1::text[]) keys(key)", [roles]);
    await client.query("INSERT INTO permissions (key, description) VALUES ('charging:settle', 'Receber'), ('financial_entries:reverse', 'Estorno financeiro')");
    // Concessões antigas que a decisão manda retirar; o estorno financeiro já existente é preservado.
    await client.query("INSERT INTO role_permissions (role_id, permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE (r.key='legacy_yard_operator' AND p.key='charging:settle') OR (r.key='finance' AND p.key='financial_entries:reverse')");
    const oldPairs = {
      legacy_yard_operator: ["provider_vehicles:read", "tow_drivers:read", "screen:registry.providerVehicles", "screen:registry.guincheiros"],
      manager: ["fines:read", "insurance_policies:read", "professional_statements:read"],
      operator: ["fuel_logs:read", "damages:create", "screen:fleet.purchase-orders"],
      inventory: ["yard:read", "suppliers:read"],
      finance: ["damages:read"],
    };
    for (const [role, keys] of Object.entries(oldPairs)) for (const key of keys) {
      await client.query("INSERT INTO permissions (key,description) VALUES ($1,$1) ON CONFLICT (key) DO NOTHING", [key]);
      await client.query("INSERT INTO role_permissions (role_id,permission_id) SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.key=$1 AND p.key=$2", [role,key]);
    }
    const snapshot = async () => (await client.query<{ pair: string }>("SELECT r.key || '|' || p.key AS pair FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id ORDER BY 1")).rows.map((row) => row.pair);
    const sql = await readFile(new URL("../prisma/migrations/20270120960100_d01_caixaop_profiles/migration.sql", import.meta.url), "utf8");
    const state = async () => ({ pairs: await snapshot(), permissions: (await client.query("SELECT key FROM permissions ORDER BY key")).rows });
    const before = await state();
    const body = splitStatements(sql).slice(1,-1);
    for (let prefix=1; prefix<=body.length; prefix++) {
      await client.query("BEGIN");
      try {
        for (const statement of body.slice(0,prefix)) await client.query(statement.text);
        await assert.rejects(client.query("SELECT 1/0"), { code: "22012" });
      } finally { await client.query("ROLLBACK"); }
      assert.deepEqual(await state(), before, `prefixo ${prefix}: nenhuma concessão ou chave ficou gravada`);
    }
    await client.query(sql);
    const first = await snapshot();
    for (const [role, keys] of Object.entries(oldPairs)) for (const key of keys) assert.equal(first.includes(`${role}|${key}`), false, `${role}|${key} retirado`);
    for (const [role, keys] of Object.entries(FLEET_PROFILE_DEFAULTS)) for (const key of keys) assert.ok(first.includes(`${role}|${key}`), `${role}|${key} provisionado`);
    assert.ok(first.includes("finance|financial_entries:reverse"));
    assert.equal(first.includes("legacy_yard_operator|charging:settle"), false);
    for (const role of roles) {
      const actual = first.filter((pair) => pair.startsWith(`${role}|`)).map((pair) => pair.slice(role.length + 1));
      for (const key of actual) assert.ok(ROLE_PERMISSIONS[role].includes(key as never), `${role}: ${key}`);
    }
    for (const role of ["operator", "finance", "legacy_finance"] as const) {
      assert.ok(first.includes(`${role}|charging:settle`));
      assert.ok(first.includes(`${role}|screen:patios.cash`));
      assert.equal(first.includes(`${role}|charging:reverse_settlement`), false);
    }
    assert.equal(first.includes("finance|purchase_quotes:approve"), false);
    assert.ok(first.includes("tenant_admin|purchase_quotes:approve"));
    const additions: Record<string, readonly string[]> = {
      operator: ["charging:settle", "screen:impound_settlement", "screen:patios.cash", "screen:financial_receipt_detail", "screen:registry.vehicles"],
      finance: ["impound:read", "screen:patios.processes", "charging:read", "charging:settle", "screen:impound_settlement", "screen:patios.cash", "screen:fleet.purchase-orders", "purchase_quotes:read"],
      legacy_finance: ["impound:read", "screen:patios.processes", "charging:read", "charging:settle", "screen:impound_settlement", "screen:patios.cash", "cheques:read", "screen:finance.cheques", "reports:read", "reports:money:read", "screen:reports.financialTitles"],
      manager: ["screen:registry.vehicles", "screen:fleet.purchase-orders", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share"],
      inventory: ["screen:fleet.purchase-orders", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share"],
      field_dispatcher: ["screen:registry.vehicles"],
      tenant_admin: ["screen:registry.vehicles", "purchase_quotes:read", "purchase_quotes:create", "purchase_quotes:share", "purchase_quotes:approve"],
    };
    for (const [role, keys] of Object.entries(additions)) {
      for (const key of keys) assert.ok(first.includes(`${role}|${key}`), `${role}: a organização existente recebe ${key}`);
    }
    for (const role of ["tenant_admin", "manager", "inventory", "finance"]) assert.ok(first.includes(`${role}|screen:fleet.purchase-quotes`), role);
    await client.query(sql);
    assert.deepEqual(await snapshot(), first, "segunda execução não duplica nem retira concessões");
    // Um papel particular de organização com nome coincidente não é perfil global do sistema.
    await client.query("INSERT INTO roles (tenant_id,key,name,scope) VALUES ($1,'operator','Papel particular','tenant')", [randomUUID()]);
    await client.query(sql);
    const custom = await client.query("SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp.role_id WHERE r.tenant_id IS NOT NULL");
    assert.equal(custom.rowCount, 0);
  } finally {
    await client.end();
  }
});
