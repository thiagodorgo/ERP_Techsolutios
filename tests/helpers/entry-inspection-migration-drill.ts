import assert from "node:assert/strict";

const KEY = "impound:record_entry_inspection";

/** Reexecuta a migração real num catálogo temporário próprio, não no estado mutável dos outros testes. */
export async function assertEntryInspectionMigration(connectionString: string, sql: string): Promise<void> {
  const { Client } = await import("pg");
  const client = new Client({ connectionString });
  await client.connect();
  try {
    // pg_temp precede public: mesmas colunas, defaults, checks e índices, mas sem linhas compartilhadas.
    for (const table of ["roles", "permissions", "role_permissions", "user_permission_grants"]) {
      await client.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    // Pares reais de papéis globais e de organização; não se aceita prova vacuamente sem papéis.
    for (const key of ["super_admin", "platform_admin", "tenant_admin", "operator", "manager", "finance", "auditor", "field_technician"]) {
      await client.query(
        `INSERT INTO roles (key, name, scope, tenant_id)
         VALUES ($1, $1, 'TENANT', NULL), ($1, $1, 'TENANT', $2::uuid)`,
        [key, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"],
      );
    }
    const roles = await client.query<{ global: number; org: number }>(
      `SELECT count(*) FILTER (WHERE tenant_id IS NULL)::int AS global,
              count(*) FILTER (WHERE tenant_id IS NOT NULL)::int AS org FROM roles`,
    );
    assert.deepEqual(roles.rows[0], { global: 8, org: 8 });

    for (let attempt = 1; attempt <= 2; attempt++) {
      await client.query(sql);
      const identities = await client.query<{ id: string }>(`SELECT id FROM permissions WHERE key = $1`, [KEY]);
      assert.equal(identities.rowCount, 1, `aplicação ${attempt}: uma identidade`);
      const bindings = await client.query<{ global: number; org: number }>(
        `SELECT count(*) FILTER (WHERE r.tenant_id IS NULL)::int AS global,
                count(*) FILTER (WHERE r.tenant_id IS NOT NULL)::int AS org
           FROM role_permissions rp
           JOIN roles r ON r.id = rp.role_id
           JOIN permissions p ON p.id = rp.permission_id
          WHERE p.key = $1`,
        [KEY],
      );
      assert.deepEqual(bindings.rows[0], { global: 0, org: 0 }, `aplicação ${attempt}: zero vínculos globais e de organização`);
      const grants = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM user_permission_grants g JOIN permissions p ON p.id = g.permission_id WHERE p.key = $1`,
        [KEY],
      );
      assert.equal(grants.rows[0].count, 0, `aplicação ${attempt}: zero concessões individuais`);
    }
  } finally {
    await client.end();
  }
}
