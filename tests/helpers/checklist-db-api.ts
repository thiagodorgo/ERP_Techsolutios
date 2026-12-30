import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { TODOS_OS_MODULOS } from "./san3-18-modulos.js";

// F21 — arnês HTTP do checklist contra o Postgres (mesma forma de `checklist-routes-db.test.ts`).
type PostgresChecklistContext = {
  readonly baseUrl: string;
  readonly client: import("@prisma/client").PrismaClient;
  readonly tenantId: string;
  /** Ator com o grant `checklist_runs:reopen` PERSISTIDO (papel de gestão). */
  readonly headers: Record<string, string>;
  /** Ator do mesmo tenant SEM o grant de reabertura (papel de campo). */
  readonly headersSemReabrir: Record<string, string>;
};

export function suffix(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

/**
 * Sobe o app REAL sobre o Postgres com o core-saas persistente, cria um tenant descartável com dois
 * papéis (um com reabertura, outro sem) e limpa tudo no final. A permissão vem da tabela — é justamente
 * o que este arquivo existe para exercer.
 */
export async function withPostgresChecklistApi(
  connection: string,
  callback: (context: PostgresChecklistContext) => Promise<void>,
): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  const [
    { PrismaPg },
    { PrismaClient },
    { createApp },
    { PrismaCoreSaasService },
    { PrismaCoreSaasStore },
    { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
    { resetChecklistRuntimeForTests },
    { CHECKLIST_PERMISSIONS },
    { signAccessToken },
  ] = await Promise.all([
    import("@prisma/adapter-pg"),
    import("@prisma/client"),
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../../src/modules/core-saas/repositories/index.js"),
    import("../../src/modules/checklists/index.js"),
    import("../../src/modules/checklists/checklist.permissions.js"),
    import("../../src/modules/auth/index.js"),
  ]);

  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: connection }) });
  const service = new PrismaCoreSaasService(
    new PrismaCoreSaasStore(
      client,
      new TenantRepository(client),
      new UserRepository(client),
      new RoleRepository(client),
      new UserRoleRepository(client),
      new AuditLogRepository(client),
    ),
  );

  const marca = suffix();
  let server: Server | undefined;
  let tenantId: string | undefined;

  resetChecklistRuntimeForTests();

  try {
    const tenant = await client.tenant.create({
      data: { name: `Checklist DB ${marca}`, slug: `checklist-db-${marca}`, modules: [...TODOS_OS_MODULOS] }, // B-SAN3-18: o gate de módulo exige as áreas que o teste usa
    });
    tenantId = tenant.id;

    const gestor = await client.user.create({
      data: { tenant_id: tenant.id, name: "Gestora do checklist", email: `checklist-db-gestor-${marca}@example.com` },
    });
    const campo = await client.user.create({
      data: { tenant_id: tenant.id, name: "Técnico de campo", email: `checklist-db-campo-${marca}@example.com` },
    });

    const papelGestao = await client.role.create({
      data: { tenant_id: tenant.id, key: "manager", name: `Gestão ${marca}`, scope: "tenant" },
    });
    const papelCampo = await client.role.create({
      data: { tenant_id: tenant.id, key: "field_technician", name: `Campo ${marca}`, scope: "tenant" },
    });

    // O papel de gestão recebe TUDO que a suíte exerce; o de campo recebe o mesmo MENOS a reabertura —
    // é a separação de funções que o RBAC_MATRIX descreve, provada contra a tabela.
    const doGestor = Object.values(CHECKLIST_PERMISSIONS) as readonly string[];
    const doCampo = doGestor.filter((key) => key !== CHECKLIST_PERMISSIONS.reopenRuns);

    for (const [papel, chaves] of [
      [papelGestao, doGestor],
      [papelCampo, doCampo],
    ] as const) {
      for (const key of chaves) {
        const permission = await client.permission.upsert({
          where: { key },
          update: {},
          create: { key, description: `Permissão ${key}` },
        });
        await client.rolePermission.create({ data: { role_id: papel.id, permission_id: permission.id } });
      }
    }

    await client.userRoleAssignment.createMany({
      data: [
        { tenant_id: tenant.id, user_id: gestor.id, role_id: papelGestao.id },
        { tenant_id: tenant.id, user_id: campo.id, role_id: papelCampo.id },
      ],
    });

    // F21: regra sem pátio vale para a organização inteira, e só a declara quem alcança a organização inteira.
    await client.userAccessScope.create({
      data: { tenant_id: tenant.id, user_id: gestor.id, scope_type: "ORGANIZATION", created_by: gestor.id, updated_by: gestor.id },
    });

    const app = createApp(service);
    server = app.listen(0);
    const baseUrl = await getBaseUrl(server);

    // JWT real: é o caminho de produção. O middleware persistente IGNORA os papéis do token e
    // resolve tudo da tabela `role_permissions` — se a permissão não estiver no banco, dá 403 aqui
    // exatamente como daria para o cliente.
    const tokenGestor = await signAccessToken({
      user_id: gestor.id,
      tenant_id: tenant.id,
      email: gestor.email,
      roles: ["manager"],
    });
    const tokenCampo = await signAccessToken({
      user_id: campo.id,
      tenant_id: tenant.id,
      email: campo.email,
      roles: ["field_technician"],
    });

    await callback({
      baseUrl,
      client,
      tenantId: tenant.id,
      headers: { authorization: `Bearer ${tokenGestor}` },
      headersSemReabrir: { authorization: `Bearer ${tokenCampo}` },
    });
  } finally {
    if (server) await closeServer(server);
    // Teardown ESCOPADO ao tenant descartável desta execução (nunca `delete` por wildcard em base viva —
    // P-JUNTA-LIMPEZA-BASE-VIVA). A ordem respeita as FKs RESTRICT do domínio.
    if (tenantId) {
      // O registro de consumo é best-effort/fire-and-forget: sem esperar as gravações em voo, a exclusão do
      // tenant abaixo corre contra elas e bate na FK `cloud_usage_events_tenant_id_fkey`.
      const { drainCloudUsageBestEffortForTests } = await import("../../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
      await client.$executeRawUnsafe("delete from checklist_run_answers where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from checklist_markers where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from checklist_attachments where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from checklist_acknowledgements where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe(
        "delete from checklist_runs where tenant_id = $1::uuid and reopened_from_run_id is not null",
        tenantId,
      );
      await client.$executeRawUnsafe("delete from checklist_runs where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from checklist_template_components where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from checklist_applicability_rules where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from checklist_templates where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from audit_logs where tenant_id = $1::uuid", tenantId);
      // Efeitos de domínio do tenant descartável (consumo faturável e fila de eventos) — FK para `tenants`.
      await client.$executeRawUnsafe("delete from cloud_usage_events where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from impound_outbox_events where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe(
        "delete from role_permissions where role_id in (select id from roles where tenant_id = $1::uuid)",
        tenantId,
      );
      await client.$executeRawUnsafe("delete from user_access_scopes where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from user_role_assignments where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from roles where tenant_id = $1::uuid", tenantId);
      await client.mobileActionReceipt.deleteMany({ where: { tenant_id: tenantId } });
      await client.$executeRawUnsafe("delete from users where tenant_id = $1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from tenants where id = $1::uuid", tenantId);
    }
    await client.$disconnect();
    resetChecklistRuntimeForTests();
  }
}

export async function requestJson(
  baseUrl: string,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

  const text = await response.text();
  return { status: response.status, body: text.length > 0 ? JSON.parse(text) : {} };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.once("listening", resolve);
  });

  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}
