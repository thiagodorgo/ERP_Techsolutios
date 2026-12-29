import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "pg";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createPrismaProviderAssignmentsRepository } from "../src/modules/provider-connections/provider-assignments-prisma.repository.js";
import type { ResolveProviderAssignmentScope } from "../src/modules/provider-connections/provider-assignments.repository.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

test("T-F3-04/17: vínculo por ambiente, unicidade da viva e troca com histórico", async () => {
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
    const seedBranch = async (tenantId: string) => {
      const { rows } = await db.query<{ id: string }>(
        "INSERT INTO public.branches (tenant_id, name, code) VALUES ($1, 'Filial F3', 'F3') RETURNING id",
        [tenantId],
      );
      return rows[0]!.id;
    };
    await db.query(
      "INSERT INTO public.yards (id, tenant_id, branch_id, name, address) VALUES ($1, $2, $3, 'Pátio F3', 'Rua de teste')",
      [yardId, tenantId, await seedBranch(tenantId)],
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

    const invoiceConnectionId = randomUUID();
    const otherTenantId = randomUUID();
    const otherYardId = randomUUID();
    await db.query(`
      INSERT INTO public.provider_connections (id, tenant_id, kind, provider, environment, label, created_by)
      VALUES ($1, $2, 'invoice', 'focusnfe', 'sandbox', 'Nota', $3)
    `, [invoiceConnectionId, tenantId, actorId]);
    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [otherTenantId]);
    await db.query("INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'T-F3-04', $1::uuid::text)", [otherTenantId]);
    await db.query(
      "INSERT INTO public.yards (id, tenant_id, branch_id, name, address) VALUES ($1, $2, $3, 'Pátio distinto', 'Rua de teste')",
      [otherYardId, otherTenantId, await seedBranch(otherTenantId)],
    );
    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
    await db.query("SAVEPOINT invalid_kind");
    await assert.rejects(assign(randomUUID(), invoiceConnectionId, "sandbox"), {
      code: "23503", constraint: "yard_provider_assignments_connection_fkey",
    });
    await db.query("ROLLBACK TO SAVEPOINT invalid_kind");
    await db.query("SAVEPOINT invalid_yard");
    await assert.rejects(db.query(`
      INSERT INTO public.yard_provider_assignments
        (tenant_id, yard_id, kind, environment, connection_id, assigned_by)
      VALUES ($1, $2, 'payment', 'sandbox', $3, $4)
    `, [tenantId, otherYardId, sandboxConnectionId, actorId]), {
      code: "23503", constraint: "yard_provider_assignments_yard_fkey",
    });
    await db.query("ROLLBACK TO SAVEPOINT invalid_yard");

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

test("T-F3-03/06/09/11/15/17: Prisma mantém histórico, trilha e ambientes na unidade do lote", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const repository = createPrismaProviderAssignmentsRepository(client);
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"] };
  const yardIds = Array.from({ length: 100 }, () => randomUUID());
  const [yardId, productionOnlyYardId] = yardIds;
  const [previousId, nextId, productionId] = Array.from({ length: 3 }, () => randomUUID());
  const sandbox = { kind: "payment", environment: "sandbox" } as const;
  const production = { kind: "payment", environment: "production" } as const;
  const organization = async () => ({ type: "organization" } as const);
  const scoped = <T>(work: Parameters<typeof withTenantRls<T>>[2]) => withTenantRls(client, tenantId, work);

  try {
    await scoped(async tx => {
      await tx.tenant.create({ data: { id: tenantId, slug: tenantId, name: "Organização F3" } });
      await tx.user.create({ data: {
        id: actor.userId, tenant_id: tenantId, name: "Operador F3", email: `${tenantId}@example.invalid`,
      } });
      const branchId = await insertFilialSql(tx, tenantId);
      await tx.yard.createMany({ data: yardIds.map(id => ({
        id, tenant_id: tenantId, branch_id: branchId, name: "Pátio F3", address: "Rua de teste",
      })) });
      await tx.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: actor.userId, scope_type: "YARD", yard_id: yardId,
        created_by: actor.userId, updated_by: actor.userId,
      } });
      await tx.providerConnection.createMany({ data: [previousId, nextId, productionId].map(id => ({
        id, tenant_id: tenantId, kind: "payment", provider: "stripe", label: "Conexão F3",
        environment: id === productionId ? "production" : "sandbox",
        status: "active", created_by: actor.userId,
      })) });
      await tx.yardProviderAssignment.createMany({ data: [
        { yard_id: yardId, environment: "sandbox", connection_id: previousId },
        { yard_id: yardId, environment: "production", connection_id: productionId },
        { yard_id: productionOnlyYardId, environment: "production", connection_id: productionId },
      ].map(row => ({ ...row, tenant_id: tenantId, kind: "payment", assigned_by: actor.userId })) });
    });

    const state = () => scoped(async tx => ({
      rows: await tx.yardProviderAssignment.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      audit: await tx.auditLog.findMany({ where: { tenant_id: tenantId, entity: "provider_assignment" } }),
    }));
    const initial = await state();
    assert.equal(initial.rows.length, 3);
    assert.deepEqual(initial.audit, []);

    const batch = { kind: "payment", connectionId: nextId, reason: "Troca de conta", yardIds: [yardId] } as const;
    await assert.rejects(repository.assignYards(actor, {
      ...batch, yardIds: [...yardIds.slice(0, 99), randomUUID()],
    }, organization), { code: "yard_not_found", status: 404 });
    assert.deepEqual(await state(), initial);

    // Gera falha na FK de audit_logs após o encerramento e a inserção na unidade real.
    await assert.rejects(repository.assignYards({ ...actor, userId: randomUUID() }, batch, organization),
      { code: "P2003" });
    assert.deepEqual(await state(), initial);

    assert.deepEqual(await repository.assignYards(actor, batch, organization), { changed: 1 });
    assert.deepEqual(await repository.assignYards(actor, batch, organization), { changed: 0 });
    const listed = await repository.listAssignments(actor, sandbox, organization);
    assert.equal(listed.length, 1);
    const [current] = listed;
    assert.deepEqual(current, {
      yardId, yardName: "Pátio F3", kind: "payment", connectionId: nextId,
      assignedAt: current.assignedAt, source: "yard",
    });
    assert.ok(current.assignedAt instanceof Date);
    const delegated: ResolveProviderAssignmentScope = scope => scope.readActorYardScope();
    assert.deepEqual((await repository.listAssignments(actor, production, delegated)).map(row => row.yardId), [yardId]);

    const other = { tenantId: randomUUID(), userId: randomUUID(), roles: ["tenant_admin"] };
    await withTenantRls(client, other.tenantId, tx => tx.tenant.create({
      data: { id: other.tenantId, name: "Outra organização F3", slug: other.tenantId },
    }));
    assert.deepEqual(await repository.listAssignments(other, sandbox, organization), []);

    assert.deepEqual(await repository.endAssignments(actor, {
      ...sandbox, reason: "Voltar ao padrão", yardIds: [productionOnlyYardId, yardId],
    }, organization), { changed: 1 });
    assert.deepEqual(await repository.listAssignments(actor, sandbox, organization), []);
    assert.deepEqual(
      (await repository.listAssignments(actor, production, organization)).map(row => row.yardId),
      [yardId, productionOnlyYardId].sort(),
    );
    const result = await state();
    const history = result.rows.filter(row => row.environment === "sandbox");
    assert.equal(history.length, 2);
    assert.ok(history.every(row => row.ended_at instanceof Date && row.ended_by === actor.userId));
    assert.equal(history.find(row => row.connection_id === previousId)?.reason, "Troca de conta");
    const replacement = history.find(row => row.connection_id === nextId);
    assert.equal(replacement?.reason, "Voltar ao padrão");
    assert.deepEqual(replacement?.assigned_at, current.assignedAt);
    assert.equal(result.audit.length, 2);
    const changed = result.audit.find(row => row.action === "provider_assignment.changed");
    const ended = result.audit.find(row => row.action === "provider_assignment.ended");
    assert.deepEqual(changed?.metadata, {
      action: "provider_assignment.changed", kind: "payment", environment: "sandbox", yardId, connectionId: nextId,
      fromConnectionId: previousId, toConnectionId: nextId, reason: "Troca de conta", actorRoles: ["tenant_admin"],
    });
    assert.deepEqual(ended?.metadata, {
      action: "provider_assignment.ended", kind: "payment", environment: "sandbox", yardId, connectionId: nextId,
      fromConnectionId: nextId, toConnectionId: null, reason: "Voltar ao padrão", actorRoles: ["tenant_admin"],
    });
  } finally {
    await client.$disconnect();
  }
});
