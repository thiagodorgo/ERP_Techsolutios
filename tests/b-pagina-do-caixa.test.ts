import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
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
import { readFileSync } from "node:fs";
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
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import { LEGACY_FIXED_ACCESS_PROFILES } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

const connectionString = process.env.DATABASE_URL?.trim() ?? "";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ||= "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";
process.env.CORE_SAAS_PERSISTENCE = "prisma";

// Matriz congelada (CA-17): perfis que quitam → 200; demais → 403 (mesma da base do balcão).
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
  religarServidor: () => Promise<void>;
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
  const h: Harness = {
    baseUrl: await getBaseUrl(server), admin, server, role, tenantIds: [],
    religarServidor: async () => {
      await closeServer(h.server);
      h.server = createApp(service).listen(0);
      h.baseUrl = await getBaseUrl(h.server);
    },
  };
  return h;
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

/** Organização só com Pátios, um pátio e uma pessoa com as chaves pedidas (papel do sistema ou próprio da organização). */
async function pessoaCom(h: Harness, roleKey: string, chaves: readonly string[] | "catalogo") {
  const slug = `pcaixa-${randomUUID().slice(0, 12)}`;
  const org = await createOrgWithUser(h.admin, { name: "Atendente Página Caixa", slug, email: `${slug}@exemplo.test`, password: "SenhaForte#123", roleKey });
  h.tenantIds.push(org.tenantId);
  if (chaves === "catalogo") await concederCatalogo(h.admin, org.roleId, roleKey);
  else for (const key of chaves) await h.admin.rolePermission.create({ data: { role_id: org.roleId, permission_id: (await ensurePermission(h.admin, key)).id } });
  await h.admin.tenant.update({ where: { id: org.tenantId }, data: { modules: ["patios"] } });
  const branchId = await insertFilialSql(h.admin, org.tenantId);
  const yard = await h.admin.yard.create({ data: { tenant_id: org.tenantId, branch_id: branchId, name: "Pátio Página", address: "Endereço 1" } });
  await h.admin.userAccessScope.create({
    data: { tenant_id: org.tenantId, user_id: org.userId, scope_type: "YARD", yard_id: yard.id, created_by: org.userId, updated_by: org.userId },
  });
  return { org, yardId: yard.id };
}

const CAIXA = "/api/v1/yard-cash-sessions";
const SEM_CAIXA = "11111111-1111-4111-8111-111111111111";
/** As quatro rotas do caixa que a quitação usa. Sem o portão, 403; com ele, a resposta é da regra (404, 422…). */
const rotasDoCaixa = (yardId: string): readonly { readonly path: string; readonly init?: { method: string; body: unknown } }[] => [
  { path: CAIXA },
  { path: `${CAIXA}/${SEM_CAIXA}` },
  { path: `${CAIXA}/open`, init: { method: "POST", body: { yard_id: yardId, opening_amount: "10.00" } } },
  { path: `${CAIXA}/${SEM_CAIXA}/close`, init: { method: "POST", body: { counted_amount: "10.00" } } },
];

async function caminhosDoMenu(h: Harness, headers: Record<string, string>): Promise<readonly string[]> {
  const reply = await requestJson(h.baseUrl, "/api/v1/navigation/menu?scope=tenant", { headers });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return [...JSON.stringify(reply.body.data).matchAll(/"path":"([^"]+)"/g)].map((match) => match[1]!);
}

async function loginAs(h: Harness, org: Org): Promise<Record<string, string>> {
  // O freio de entradas por endereço vive na memória do servidor: cada entrada começa num servidor novo.
  await h.religarServidor();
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

// F2 — sem banco: a tela só nasce para quem já quita, e a chave dela não puxa nenhuma outra.
test("pagina do caixa: a tela so nasce por concessao e vai so a quem ja quita", async () => {
  const [{ ROLE_PERMISSIONS }, { deriveScreenPermissions, screensForOperation }, { NAVIGATION_REGISTRY }] = await Promise.all([
    import("../src/modules/core-saas/permissions/catalog.js"),
    import("../src/modules/navigation/screen-access.registry.js"),
    import("../src/modules/navigation/navigation.registry.js"),
  ]);
  const comChave = Object.entries(ROLE_PERMISSIONS).filter(([, chaves]) => (chaves as readonly string[]).includes("screen:patios.cash")).map(([papel]) => papel);
  assert.deepEqual(comChave.sort(), [...ALLOW].sort());
  // Quem quita não ganha chave nenhuma por derivação: nem a da quitação, nem esta (é o que a mantém fora da plataforma).
  const doPatio = (chaves: readonly string[], modulos: readonly string[]) => deriveScreenPermissions(chaves, modulos).filter((chave) => chave === "screen:patios.cash" || chave === "screen:impound_settlement");
  assert.deepEqual(doPatio(["charging:settle"], ["patios"]), []);
  assert.deepEqual(doPatio(["charging:settle", "screen:patios.cash"], ["patios"]), ["screen:patios.cash"]);
  assert.deepEqual(doPatio(["charging:settle", "screen:patios.cash"], ["finance"]), [], "sem o módulo Pátios não há tela");
  const item = NAVIGATION_REGISTRY.find((entry) => entry.id === "patios.cash");
  assert.deepEqual([item?.path, item?.requiredPermissions, item?.requiredScreenPermissions, item?.requiredModules], ["/patios/caixa", ["charging:settle"], ["screen:patios.cash"], ["patios"]]);
  const telas = (metodo: string, caminho: string) => screensForOperation(metodo, `${CAIXA}${caminho}`, { routeTemplate: true }).map((tela) => tela.id);
  assert.deepEqual([telas("GET", "/movements"), telas("GET", "/history")], [["patios.cash"], ["patios.cash"]]);
  // As quatro do caixa são das duas telas: tirar uma delas de alguém não pode fechá-las (b-pagina-do-caixa-tela-desligada).
  for (const [metodo, caminho] of [["GET", ""], ["GET", "/:cashSessionId"], ["POST", "/open"], ["POST", "/:cashSessionId/close"]] as const) {
    assert.deepEqual(telas(metodo, caminho), ["patios.releases", "patios.cash"], `${metodo} ${caminho}`);
  }
});

test("pagina do caixa: o menu do servidor so oferece Caixa a quem a pagina aceita", async () => {
  const { getMenuForCurrentUser } = await import("../src/modules/navigation/navigation.service.js");
  const chaves = ["charging:settle", "screen:impound_settlement", "screen:patios.cash"];
  // A página lê a mesma lista; aqui ela é conferida no fonte, porque este job não instala as dependências do frontend. A regra
  // "exige todas" está provada em frontend/tests/b-pagina-do-caixa.test.tsx.
  const fonte = readFileSync(new URL("../frontend/src/layouts/appSidebarNav.ts", import.meta.url), "utf8");
  const lista = /YARD_CASH_PERMISSIONS = \[([^\]]+)\]/.exec(fonte)?.[1] ?? "";
  assert.deepEqual([...lista.matchAll(/"([^"]+)"/g)].map((match) => match[1]), chaves, "página e menu exigem as mesmas chaves");
  for (let soma = 0; soma < 2 ** chaves.length; soma += 1) {
    const permissions = chaves.filter((_, indice) => soma & (1 << indice));
    const menu = getMenuForCurrentUser({ tenantId: "org-teste", roles: ["manager"], permissions, enabledModules: ["patios"], scope: "tenant" });
    const noMenu = menu.some((item) => item.id === "patios.cash");
    assert.equal(noMenu, permissions.length === chaves.length, `menu com ${permissions.join(" + ") || "nenhuma chave"}`);
  }
});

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
        data: { tenant_id: org.tenantId, branch_id: await insertFilialSql(h.admin, org.tenantId), name: "Pátio Página", address: "Endereço 1" },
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

  test("pagina do caixa: papel proprio com a permissao de quitar e sem a tela da quitacao nao ganha a quitacao", { timeout: 300_000 }, async () => {
    const h = await harness();
    const { org, yardId } = await pessoaCom(h, `balcao_${randomUUID().slice(0, 8)}`, ["charging:settle", "impound:read"]);
    const headers = await loginAs(h, org);
    const processo = `/api/v1/impound-processes/${SEM_CAIXA}`;
    const negadas = [
      ...rotasDoCaixa(yardId),
      { path: `${CAIXA}/movements` },
      { path: `${CAIXA}/history` },
      { path: `${processo}/charges/settlement-preview` },
      { path: `${processo}/charges/settle`, init: { method: "POST", body: {} } },
      { path: `${processo}/settlement-receipt/${SEM_CAIXA}/reverse`, init: { method: "POST", body: { reason: "teste" } } },
    ];
    for (const { path, init } of negadas) {
      const reply = await requestJson(h.baseUrl, path, { headers, ...init });
      assert.equal(reply.status, 403, `${path}: ${JSON.stringify(reply.body)}`);
    }
  });

  // Supervisor de pátio (perfil do sistema antigo, que passa também pela conferência de tela) e Gestor.
  for (const roleKey of ["legacy_yard_supervisor", "manager"] as const) {
    test(`pagina do caixa: tirar a tela de uma pessoa (${roleKey}) fecha a pagina e nao mexe no caixa da quitacao`, { timeout: 300_000 }, async () => {
      const h = await harness();
      const { org, yardId } = await pessoaCom(h, roleKey, "catalogo");
      const paginas = [`${CAIXA}/movements`, `${CAIXA}/history`];
      const antes = await loginAs(h, org);
      assert.ok((await caminhosDoMenu(h, antes)).includes("/patios/caixa"), "com a chave, o item está no menu");
      for (const path of paginas) assert.equal((await requestJson(h.baseUrl, path, { headers: antes })).status, 200, path);

      await h.admin.userPermissionGrant.create({
        data: {
          tenant_id: org.tenantId, user_id: org.userId, permission_id: (await ensurePermission(h.admin, "screen:patios.cash")).id,
          effect: "deny", reason: "teste: tela Caixa desligada", created_by: org.userId, updated_by: org.userId,
        },
      });
      const headers = await loginAs(h, org);
      const menu = await caminhosDoMenu(h, headers);
      assert.equal(menu.includes("/patios/caixa"), false, "o item some do menu");
      assert.ok(menu.includes("/patios/liberacoes"), "Liberações continua");
      for (const path of paginas) assert.equal((await requestJson(h.baseUrl, path, { headers })).status, 403, path);
      for (const { path, init } of rotasDoCaixa(yardId)) {
        const reply = await requestJson(h.baseUrl, path, { headers, ...init });
        assert.notEqual(reply.status, 403, `${path}: ${JSON.stringify(reply.body)}`);
      }
      assert.equal((await requestJson(h.baseUrl, CAIXA, { headers })).status, 200, "o quadro abre");
    });
  }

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