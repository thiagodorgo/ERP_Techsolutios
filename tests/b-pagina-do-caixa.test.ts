// B-PAGINA-DO-CAIXA · fatia F1 · base do T-07 (CA-07)
//
// "so quem quita ve os movimentos e o historico do caixa"
//
// Prova, com o aplicativo REAL e token de sessão REAL (login → JWT, nunca x-role), que as duas rotas novas
// da página do caixa (/api/v1/yard-cash-sessions/movements e /history) usam a MESMA tranca dupla das quatro
// rotas do balcão (COUNTER_GATE = charging:settle + screen:impound_settlement): quem quita entra
// (200 da regra), os demais perfis recebem 403 — tudo com o módulo Financeiro DESLIGADO (só "patios").
//
// A matriz de perfis é a congelada em tests/b-fecha-balcao-caixa.test.ts (CA-17): a página NÃO alarga nem
// restringe quem vê o caixa. O que muda na F2 (a chave própria screen:patios.cash) entra neste mesmo
// arquivo, na Emenda 1 (papel próprio de organização e deny individual), sem tocar esta matriz.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import type { Server } from "node:http";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
  requestJson,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { completarSegundoFator } from "./helpers/users-seg-desativado-sessao.js";
import { LEGACY_FIXED_ACCESS_PROFILES } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

const connectionString = process.env.DATABASE_URL?.trim() ?? "";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";
process.env.CORE_SAAS_PERSISTENCE = "prisma";

// Matriz congelada (CA-17): perfis que quitam → 200; demais → 403 (mesma da base do balcão).
const ALLOW = [
  "tenant_admin",
  "manager",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
] as const;
const DENY = [
  "legacy_yard_operator",
  "legacy_unit_authority_manager",
  "operator",
  "technician",
  "finance",
  "legacy_finance",
] as const;

type Harness = {
  baseUrl: string;
  admin: PrismaClient;
  server: Server;
  role: EphemeralRole;
  tenantIds: string[];
};

let harnessPromise: Promise<Harness> | null = null;
function harness(): Promise<Harness> {
  harnessPromise ??= buildHarness();
  return harnessPromise;
}

async function buildHarness(): Promise<Harness> {
  const admin: PrismaClient = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  (globalThis as { prisma?: unknown }).prisma = role.client;

  const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
  ]);
  const service = new PrismaCoreSaasService(
    new PrismaCoreSaasStore(
      admin,
      new repos.TenantRepository(admin),
      new repos.UserRepository(admin),
      new repos.RoleRepository(admin),
      new repos.UserRoleRepository(admin),
      new repos.AuditLogRepository(admin),
    ),
    admin,
  );
  const server = createApp(service).listen(0);
  const baseUrl = await getBaseUrl(server);
  return { baseUrl, admin, server, role, tenantIds: [] };
}

async function concederCatalogo(admin: PrismaClient, roleId: string, roleKey: string): Promise<void> {
  const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  const keys = (ROLE_PERMISSIONS as Record<string, readonly string[]>)[roleKey];
  assert.ok(keys, `papel ${roleKey} fora do catálogo`);
  const ids: string[] = [];
  for (const key of keys) ids.push((await ensurePermission(admin, key)).id);
  await admin.rolePermission.createMany({
    data: ids.map((permission_id) => ({ role_id: roleId, permission_id })),
    skipDuplicates: true,
  });
}

type Org = { tenantId: string; email: string; password: string };

async function loginAs(h: Harness, org: Org): Promise<Record<string, string>> {
  let reply: { status: number; body: any } = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: { tenantId: org.tenantId, email: org.email, password: org.password },
  });
  if (reply.status === 401) reply = await completarSegundoFator(h.baseUrl, org.email, reply.body.error);
  assert.equal(reply.status, 200, `login falhou: ${JSON.stringify(reply.body)}`);
  const data = reply.body.data as { access_token?: string } | undefined;
  assert.ok(data?.access_token, `token de sessão ausente: ${JSON.stringify(reply.body)}`);
  return { authorization: `Bearer ${data.access_token}` };
}

const TESTE = "pagina do caixa: so quem quita ve movimentos e historico";

if (!connectionString) {
  test(TESTE, { skip: "Defina DATABASE_URL para executar este teste" }, () => undefined);
} else {
  test(TESTE, { timeout: 300_000 }, async () => {
    const h = await harness();

    // Pino estático do catálogo (CA-17): a tranca é dupla — nenhum perfil fixo pode ter só uma das duas chaves.
    for (const profile of LEGACY_FIXED_ACCESS_PROFILES) {
      const permissoes = profile.permissions as readonly string[];
      assert.equal(
        permissoes.includes("charging:settle"),
        permissoes.includes("screen:impound_settlement"),
        `perfil ${profile.key} tem apenas uma das chaves da tranca dupla do balcão`,
      );
    }

    const matrix: ReadonlyArray<[roleKey: string, allowed: boolean]> = [
      ...ALLOW.map((roleKey): [string, boolean] => [roleKey, true]),
      ...DENY.map((roleKey): [string, boolean] => [roleKey, false]),
    ];

    for (const [roleKey, allowed] of matrix) {
      const slug = `pcaixa-${randomUUID().slice(0, 12)}`;
      const org = await createOrgWithUser(h.admin, {
        name: "Atendente Página Caixa",
        slug,
        email: `${slug}@exemplo.test`,
        password: "SenhaForte#123",
        roleKey,
      });
      h.tenantIds.push(org.tenantId);
      await concederCatalogo(h.admin, org.roleId, roleKey);
      // A página funciona SÓ com o módulo de pátios ligado (mesmo princípio da CA-17).
      await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["patios"] } });
      const yard = await h.admin.yard.create({
        data: { tenant_id: org.tenantId, name: "Pátio Página", address: "Endereço 1" },
      });
      if (roleKey !== "tenant_admin") {
        await h.admin.userAccessScope.create({
          data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId },
        });
      }
      const headers = await loginAs(h, org);

      for (const rota of ["/api/v1/yard-cash-sessions/movements", "/api/v1/yard-cash-sessions/history"]) {
        const reply = await requestJson(h.baseUrl, rota, { headers });
        assert.equal(reply.status, allowed ? 200 : 403, `${rota} para ${roleKey}: ${JSON.stringify(reply.body)}`);
        if (allowed) {
          assert.ok((reply.body as { data?: unknown }).data !== undefined, `${rota} sem data para ${roleKey}`);
        }
      }
    }
  });

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await closeServer(h.server);
    try {
      const tables = await h.admin.$queryRawUnsafe<Array<{ table_name: string }>>(
        `SELECT DISTINCT table_name FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid' AND table_name <> 'roles'`,
      );
      for (const tenantId of h.tenantIds) {
        await h.admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
          for (const { table_name } of tables) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = $1::uuid`, tenantId);
          }
        });
      }
      await cleanupIdentityFixture(h.admin, h.tenantIds);
    } finally {
      try {
        await h.role.drop();
      } finally {
        await h.admin.$disconnect();
      }
    }
  });
}