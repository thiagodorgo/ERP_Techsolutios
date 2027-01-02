import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-FECHA-BALCAO-CAIXA · fatia C1a · T-23 (CA-17)
//
// "caixa: quem quita abre e fecha, os outros nao"
//
// Prova, com o aplicativo REAL e token de sessão REAL (login → JWT, nunca x-role), que as 4 rotas
// do balcão (/api/v1/yard-cash-sessions) usam a mesma tranca dupla da rota de quitação
// (charging:settle + screen:impound_settlement): quem quita entra (200/404/422 da regra),
// os demais perfis recebem 403 — e tudo isso com o módulo Financeiro DESLIGADO (só "patios"),
// que é a diferença central da C1a.
//
// VC (vermelho-controle): na base sem o código novo, as rotas do balcão não existem (404 de rota)
// e os ALLOW falham; além disso, o controle de verificação mostra que as rotas do Financeiro
// seguem trancadas (403 module_not_enabled) para quem quita quando só o módulo de pátios está ativo.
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

// Matriz congelada no plano (CA-17): perfis que quitam → 200; demais → 403.
// Nenhum perfil fixo tem apenas UMA das duas chaves (assert estático abaixo).
const ALLOW = [
  "operator",
  "finance",
  "legacy_finance",
  "tenant_admin",
  "manager",
  "legacy_release_operator",
  "legacy_yard_supervisor",
  "legacy_unit_manager",
] as const;
const DENY = [
  "legacy_yard_operator",
  "legacy_unit_authority_manager",
  "technician",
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

/** O papel da fixture nasce só com a chave: aqui ele recebe no banco as permissões do catálogo. */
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
  // Quem quita mexe com dinheiro e entra com o segundo fator: o teste atravessa o desafio pela API.
  if (reply.status === 401) reply = await completarSegundoFator(h.baseUrl, org.email, reply.body.error);
  assert.equal(reply.status, 200, `login falhou: ${JSON.stringify(reply.body)}`);
  const data = reply.body.data as { access_token?: string } | undefined;
  assert.ok(data?.access_token, `token de sessão ausente: ${JSON.stringify(reply.body)}`);
  return { authorization: `Bearer ${data.access_token}` };
}

function reasonOf(reply: { body: unknown }): string {
  const body = reply.body as { error?: { reason?: string } } | null;
  return body?.error?.reason ?? "";
}

const TESTE = "caixa: quem quita abre e fecha, os outros nao";

if (!connectionString) {
  test(TESTE, { skip: "Defina DATABASE_URL para executar este teste" }, () => undefined);
} else {
  test(TESTE, { timeout: 300_000 }, async () => {
    const h = await harness();

    // Pino estático do catálogo: a tranca do balcão é dupla — nenhum perfil fixo pode ter
    // apenas uma das duas chaves, senão a matriz 200/403 abaixo não representa a produção.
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
    const tokens: Record<string, Record<string, string>> = {};

    for (const [roleKey, allowed] of matrix) {
      const slug = `balcao-${randomUUID().slice(0, 12)}`;
      const org = await createOrgWithUser(h.admin, {
        name: "Atendente Balcão",
        slug,
        email: `${slug}@exemplo.test`,
        password: "SenhaForte#123",
        roleKey,
      });
      h.tenantIds.push(org.tenantId);
      await concederCatalogo(h.admin, org.roleId, roleKey);
      // O balcão funciona SÓ com o módulo de pátios ligado (CA-17): Financeiro desligado.
      await h.admin.tenant.update({
        where: { id: org.tenantId },
        data: { modules: ["patios"] },
      });
      // Pátio sem conta financeira: quem quita chega na regra (422); os demais nem chegam (403).
      const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, org.tenantId);
      const yard = await h.admin.yard.create({
        data: { tenant_id: org.tenantId, branch_id: branchId, name: "Pátio Balcão", address: "Endereço 1" },
      });
      // Todos com o pátio gravado, menos o administrador: sem alcance gravado ele vale como a empresa inteira.
      if (roleKey !== "tenant_admin") await h.admin.userAccessScope.create({
        data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId },
      });
      const headers = await loginAs(h, org);
      tokens[roleKey] = headers;
      const ghost = randomUUID();

      const quadro = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions", { headers });
      assert.equal(quadro.status, allowed ? 200 : 403, `quadro para ${roleKey}: ${JSON.stringify(quadro.body)}`);

      const detalhe = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${ghost}`, { headers });
      assert.equal(detalhe.status, allowed ? 404 : 403, `detalhe para ${roleKey}: ${JSON.stringify(detalhe.body)}`);
      if (allowed) assert.equal(reasonOf(detalhe), "cash_session_not_found", `detalhe ${roleKey}`);

      const abrir = await requestJson(h.baseUrl, "/api/v1/yard-cash-sessions/open", {
        method: "POST",
        headers,
        body: { yard_id: allowed ? yard.id : ghost, opening_amount: "0.00" },
      });
      assert.equal(abrir.status, allowed ? 422 : 403, `abertura para ${roleKey}: ${JSON.stringify(abrir.body)}`);
      if (allowed) assert.equal(reasonOf(abrir), "yard_account_missing", `abertura ${roleKey}`);

      const fechar = await requestJson(h.baseUrl, `/api/v1/yard-cash-sessions/${ghost}/close`, {
        method: "POST",
        headers,
        body: { counted_amount: "0.00" },
      });
      assert.equal(fechar.status, allowed ? 404 : 403, `fechamento para ${roleKey}: ${JSON.stringify(fechar.body)}`);
      if (allowed) assert.equal(reasonOf(fechar), "cash_session_not_found", `fechamento ${roleKey}`);
    }

    // Controle de verificação (VERDE na base, sem o código novo): com só o módulo de pátios
    // ativo, o caixa do Financeiro segue trancado para quem quita — a diferença da C1a é a
    // rota nova no módulo de pátios, não uma liberação do Financeiro.
    for (const roleKey of ["manager", "legacy_release_operator", "legacy_yard_supervisor", "legacy_unit_manager"]) {
      const reply = await requestJson(h.baseUrl, "/api/v1/financial-cash-sessions/current", {
        headers: tokens[roleKey] as Record<string, string>,
      });
      assert.equal(reply.status, 403, `Financeiro deveria seguir trancado para ${roleKey}: ${JSON.stringify(reply.body)}`);
      assert.equal(reasonOf(reply), "module_not_enabled", `Financeiro ${roleKey}`);
    }
  });

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await closeServer(h.server);
    try {
      // `roles` fica para `cleanupIdentityFixture`, com as chaves estrangeiras ligadas: em modo réplica a cascata não corre,
      // e as concessões dos papéis sobrariam órfãs em `role_permissions` para os drills de migração contarem.
      const tables = await h.admin.$queryRawUnsafe<Array<{ table_name: string }>>(
        `SELECT DISTINCT table_name FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid' AND table_name <> 'roles'`,
      );
      for (const tenantId of h.tenantIds) {
        await h.admin.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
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
