import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "pg";

test("T-F3-17: vínculo por ambiente, unicidade da viva e troca com histórico", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query("BEGIN");

    const tenantId = randomUUID();
    const yardId = randomUUID();
    const actorId = randomUUID();
    const sandboxConnectionId = randomUUID();
    const replacementConnectionId = randomUUID();
    const productionConnectionId = randomUUID();

    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    await db.query("INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'T-F3-17', $1::uuid::text)", [tenantId]);
    await db.query(
      "INSERT INTO public.yards (id, tenant_id, name, address) VALUES ($1, $2, 'Pátio F3', 'Rua de teste')",
      [yardId, tenantId],
    );
    await db.query(`
      INSERT INTO public.provider_connections (id, tenant_id, kind, provider, environment, label, status, created_by)
      VALUES ($1, $4, 'payment', 'stripe', 'sandbox', 'Teste', 'active', $5),
             ($2, $4, 'payment', 'stripe', 'sandbox', 'Substituta', 'active', $5),
             ($3, $4, 'payment', 'stripe', 'production', 'Produção', 'active', $5)
    `, [sandboxConnectionId, replacementConnectionId, productionConnectionId, tenantId, actorId]);

    const assign = (id: string, connectionId: string, environment: "sandbox" | "production") =>
      db.query(`
        INSERT INTO public.yard_provider_assignments
          (id, tenant_id, yard_id, kind, connection_id, environment, assigned_by)
        VALUES ($1, $2, $3, 'payment', $4, $5, $6)
      `, [id, tenantId, yardId, connectionId, environment, actorId]);

    await db.query("SAVEPOINT invalid_environment");
    await assert.rejects(assign(randomUUID(), sandboxConnectionId, "production"), {
      code: "23503",
      constraint: "yard_provider_assignments_connection_fkey",
    });
    await db.query("ROLLBACK TO SAVEPOINT invalid_environment");

    const firstId = randomUUID();
    const replacementId = randomUUID();
    const productionId = randomUUID();

    await assign(firstId, sandboxConnectionId, "sandbox");
    await db.query("SAVEPOINT duplicate_live");
    await assert.rejects(assign(replacementId, replacementConnectionId, "sandbox"), {
      code: "23505",
      constraint: "yard_provider_assignments_live_key",
    });
    await db.query("ROLLBACK TO SAVEPOINT duplicate_live");

    await assign(productionId, productionConnectionId, "production");
    const ended = await db.query(`
      UPDATE public.yard_provider_assignments
      SET ended_at = now(), ended_by = $3, reason = 'Troca de conexão'
      WHERE tenant_id = $1 AND id = $2 AND ended_at IS NULL
    `, [tenantId, firstId, actorId]);
    assert.equal(ended.rowCount, 1);
    await assign(replacementId, replacementConnectionId, "sandbox");

    const { rows: assignments } = await db.query(`
      SELECT id, connection_id, environment, ended_at IS NULL AS live, ended_by, reason
      FROM public.yard_provider_assignments
      WHERE tenant_id = $1 AND yard_id = $2 AND kind = 'payment'
      ORDER BY environment, ended_at NULLS LAST
    `, [tenantId, yardId]);
    assert.deepEqual(assignments, [
      { id: productionId, connection_id: productionConnectionId, environment: "production", live: true, ended_by: null, reason: null },
      { id: firstId, connection_id: sandboxConnectionId, environment: "sandbox", live: false, ended_by: actorId, reason: "Troca de conexão" },
      { id: replacementId, connection_id: replacementConnectionId, environment: "sandbox", live: true, ended_by: null, reason: null },
    ]);

    const { rows: indexes } = await db.query<{ indexdef: string }>(`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'yard_provider_assignments'
        AND indexname = 'yard_provider_assignments_live_key'
    `);
    assert.deepEqual(indexes.map(({ indexdef }) => indexdef.replace(/\s+/g, " ").trim()), [
      "CREATE UNIQUE INDEX yard_provider_assignments_live_key ON public.yard_provider_assignments " +
        "USING btree (tenant_id, yard_id, kind, environment) WHERE (ended_at IS NULL)",
    ]);

    const { rows: tables } = await db.query(`
      SELECT relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE oid = 'public.yard_provider_assignments'::regclass
    `);
    assert.deepEqual(tables, [{ relrowsecurity: true, relforcerowsecurity: true }]);
  } finally {
    try {
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  }
});
