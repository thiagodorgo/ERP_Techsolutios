import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";
import { closeServer, createEphemeralRole, getBaseUrl } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { YARD_CHECKLIST_TEMPLATE_DEFINITIONS } from "../src/modules/checklists/yard-checklist.catalog.js";

test("T-REC-07 sugestão vigente, ausência, recorte e DTO mínimo", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const admin = createPrismaClient(process.env.DATABASE_URL!);
  const role = await createEphemeralRole(admin, process.env.DATABASE_URL!);
  let server: Server | undefined;
  try {
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/auth/index.js"),
    ]);
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client), role.client)).listen(0, "127.0.0.1");
    const url = await getBaseUrl(server);
    const tag = randomUUID().slice(0, 8);
    const org = await admin.tenant.create({ data: { name: `Teste ${tag}`, slug: `teste-${tag}`, modules: ["dashboard", "patios", "impound", "tenant_checklist", "work_orders"] } });
    const other = await admin.tenant.create({ data: { name: `Outra ${tag}`, slug: `outra-${tag}`, modules: ["dashboard", "patios", "impound"] } });
    const yard = await admin.yard.create({ data: { tenant_id: org.id, branch_id: await insertFilialSql(admin, org.id), name: "Pátio um", address: "Rua um" } });
    const yard2 = await admin.yard.create({ data: { tenant_id: org.id, branch_id: await insertFilialSql(admin, org.id), name: "Pátio dois", address: "Rua dois" } });
    async function actor(tenantId: string, yardId?: string) {
      const user = await admin.user.create({ data: { tenant_id: tenantId, name: "Responsável", email: `${randomUUID()}@example.test`, status: "active" } });
      const access = await admin.role.create({ data: { tenant_id: tenantId, key: "tenant_admin", name: "Administrador", scope: "tenant" } });
      const permission = await ensurePermission(admin as never, "impound:read");
      await admin.rolePermission.create({ data: { role_id: access.id, permission_id: permission.id } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: access.id } });
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, created_by: user.id, updated_by: user.id, ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }) } });
      const session = await admin.authSession.create({ data: { tenant_id: tenantId, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3600000) } });
      return { user, token: await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["tenant_admin"], session_id: session.id }) };
    }
    const principal = await actor(org.id, yard.id);
    const outside = await actor(other.id);
    const [profile] = await admin.$queryRaw<any[]>`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${org.id}::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id`;
    async function process(yardId: string) {
      const [row] = await admin.$queryRaw<any[]>`INSERT INTO impound_processes (tenant_id, profile_id, yard_id, vehicle_plate, origin_authority, status, entered_at) VALUES (${org.id}::uuid, ${profile.id}::uuid, ${yardId}::uuid, ${randomUUID().slice(0,7)}, 'Autoridade', 'RECEPTION', now()) RETURNING id`;
      return row.id as string;
    }
    const id = await process(yard.id);
    const inaccessible = await process(yard2.id);
    async function get(processId: string, token = principal.token) {
      const response = await fetch(`${url}/api/v1/impound-processes/${processId}/inspection/suggestion`, { headers: { authorization: `Bearer ${token}`, "x-screen-path": `/patios/processos/${processId}` } });
      return { status: response.status, body: await response.json() as any };
    }
    let response = await get(id);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body.data, { suggestion: null });
    assert.equal((await get(inaccessible)).status, 404);
    assert.equal((await get(id, outside.token)).status, 404);
    const component = YARD_CHECKLIST_TEMPLATE_DEFINITIONS.flatMap((d) => d.components).find((c) => c.sourceColumn === "vi_obs")!;
    const [template] = await admin.$queryRaw<any[]>`INSERT INTO checklist_templates (tenant_id, name, type, status, version, schema, published_at) VALUES (${org.id}::uuid, 'Entrada', 'custom', 'published', 1, '{}'::jsonb, now()) RETURNING id`;
    const [item] = await admin.$queryRaw<any[]>`INSERT INTO checklist_template_components (tenant_id, template_id, component_key, type, label, required, order_index, config, validation_rules, visibility_rules) VALUES (${org.id}::uuid, ${template.id}::uuid, ${component.key}, ${component.type}, ${component.label}, false, 0, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb) RETURNING id`;
    const [run] = await admin.$queryRaw<any[]>`INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status, completed_at, completed_by) VALUES (${org.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${id}, 'custody_yard', 'completed', '2026-12-20T12:00:00Z'::timestamptz, ${principal.user.id}::uuid) RETURNING id`;
    await admin.$executeRaw`INSERT INTO impound_process_checklist_links (tenant_id, process_id, checklist_run_id, link_source) VALUES (${org.id}::uuid, ${id}::uuid, ${run.id}::uuid, 'AUTO')`;
    await admin.$executeRaw`INSERT INTO checklist_run_answers (tenant_id, run_id, component_id, value, metadata) VALUES (${org.id}::uuid, ${run.id}::uuid, ${item.id}::uuid, ${JSON.stringify("Observação da entrada")}::jsonb, '{}'::jsonb)`;
    response = await get(id);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body.data.suggestion, { pneus: null, equipamentosAusentes: null, lataria: null, hodometro: null, observacoes: "Observação da entrada", origin: { completedAt: "2026-12-20T12:00:00.000Z", responsibleName: "Responsável" } });
    const [exit] = await admin.$queryRaw<any[]>`INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status) VALUES (${org.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${id}, 'custody_exit', 'completed') RETURNING id`;
    await admin.$executeRaw`INSERT INTO impound_process_checklist_links (tenant_id, process_id, checklist_run_id, link_source) VALUES (${org.id}::uuid, ${id}::uuid, ${exit.id}::uuid, 'AUTO')`;
    await admin.$executeRaw`INSERT INTO checklist_run_answers (tenant_id, run_id, component_id, value, metadata) VALUES (${org.id}::uuid, ${exit.id}::uuid, ${item.id}::uuid, ${JSON.stringify("Somente saída")}::jsonb, '{}'::jsonb)`;
    response = await get(id);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.data.suggestion.observacoes, "Observação da entrada");
    await admin.$executeRaw`INSERT INTO checklist_runs (tenant_id, template_id, template_version, related_entity_type, related_entity_id, role, status, reopened_from_run_id, reopen_reason) VALUES (${org.id}::uuid, ${template.id}::uuid, 1, 'impound_process', ${id}, 'custody_yard', 'in_progress', ${run.id}::uuid, 'Correção')`;
    response = await get(id);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body.data, { suggestion: null });
  } finally {
    if (server) await closeServer(server);
    await role.drop();
    await role.client.$disconnect();
    await admin.$disconnect();
  }
});
