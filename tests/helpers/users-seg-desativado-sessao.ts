import { RBAC_WRITE_LOCK_SQL } from "./rbac-table-locks.js";
import { request as httpRequest } from "node:http";
import type { Server } from "node:http";

import type { PrismaClient } from "@prisma/client";
import type { CreateAppOptions } from "../../src/app.js";
import { decodeJwt } from "jose";

import { createPrismaClient } from "../../src/database/pg-connection.js";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
  type EphemeralRole,
  type OrgFixture,
} from "./auth-identity-fixture.js";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole } from "./shared-global-roles.js";

// -----------------------------------------------------------------------------------------------
// B-USERS-SEG-DESATIVADO — arnês das suítes `-db` do bloco (sessão REAL: login pelo app, refresh e troca de
// organização de verdade). O app REAL (`createApp`) roda com o Prisma GLOBAL ligado ao papel EFÊMERO
// NOSUPERUSER NOBYPASSRLS (ou a um dublê dele, `embrulharCliente`, que só o `-orcamento-db` usa). O
// `DATABASE_URL` é o administrador do cluster e só monta, mexe na fixture e desmonta.
//
// QUEM CHAMA FORÇA O MODO: `process.env.CORE_SAAS_PERSISTENCE = "prisma"` fica NO ARQUIVO de teste, antes de
// qualquer import de `src/` (Emenda 1, E1.5 item 1), e o assert do modo e o do cliente (E1.5 item 2, A9) também
// ficam no arquivo, para o drill D-A4/D-A9 de cada suíte apagar a linha dela. Este arnês não força nada.
//
// Nada depende do seed (o job `backend` roda com o banco migrado e vazio): papel global que faltar nasce aqui.
// No teardown só sai o papel DESCARTÁVEL (chave fora do provisionamento, sem ninguém atribuído); papel de chave
// provisionada é catálogo compartilhado e fica (helpers/shared-global-roles.ts).
// -----------------------------------------------------------------------------------------------

export type SessaoRealHarness = {
  readonly admin: PrismaClient;
  readonly role: EphemeralRole;
  // O cliente posto no singleton global (`globalThis.prisma`): é ele que o portão e o app usam.
  readonly client: PrismaClient;
  readonly tenantIds: string[];
  readonly createdGlobalRoleIds: string[];
  baseUrl: string;
  server: Server;
  // Sobe um servidor novo com o mesmo banco: o freio de entradas por endereço vive na memória do servidor.
  readonly religarServidor: () => Promise<void>;
};

export type Sessao = {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly sessionId: string;
};

const TABELAS_DO_ARNES_DE_IDENTIDADE = new Set([
  "audit_logs",
  "auth_identity_link_events",
  "auth_identity_links",
  "auth_sessions",
  "local_auth_credentials",
  "roles",
  "user_role_assignments",
  "users",
]);

export async function montarSessaoReal(
  connectionString: string,
  options: {
    readonly appOptions?: CreateAppOptions;
    readonly embrulharCliente?: (client: PrismaClient) => PrismaClient;
    // Só o T10b (login sem organização): a função elevada `auth_login_candidates` não tem privilégio de execução
    // para o papel efêmero (a migração a deixa sem nenhum; em produção a ativação é ato humano do runbook, e este
    // arquivo não escreve catálogo). Com esta opção, SÓ a listagem de candidatos atravessa a função pela conexão do
    // administrador; a verificação da credencial, a sessão e a assinatura seguem no papel efêmero.
    readonly candidatosPeloAdministrador?: boolean;
    readonly criarCliente?: (url: string) => PrismaClient;
  } = {},
): Promise<SessaoRealHarness> {
  const criar = options.criarCliente ?? createPrismaClient;
  const admin = criar(connectionString);
  const role = await createEphemeralRole(admin, connectionString, criar);
  const client = options.embrulharCliente ? options.embrulharCliente(role.client) : role.client;

  (globalThis as { prisma?: unknown }).prisma = client;

  const [
    { createApp },
    { PrismaCoreSaasService },
    { PrismaCoreSaasStore },
    { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
  ] = await Promise.all([
    import("../../src/app.js"),
    import("../../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../../src/modules/core-saas/repositories/index.js"),
  ]);
  const service = new PrismaCoreSaasService(
    new PrismaCoreSaasStore(
      client,
      new TenantRepository(client),
      new UserRepository(client),
      new RoleRepository(client),
      new UserRoleRepository(client),
      new AuditLogRepository(client),
    ),
    client,
  );
  let servico: typeof service = service;

  if (options.candidatosPeloAdministrador) {
    const { listLoginCandidatesViaFunction } = await import(
      "../../src/modules/auth/repositories/login-candidates.repository.js"
    );

    servico = new Proxy(service, {
      get(target, prop) {
        if (prop === "listLoginCandidates") {
          return async (email: string) =>
            (await listLoginCandidatesViaFunction(admin, email)).map((row) => ({
              tenantId: row.tenant_id,
              userId: row.user_id,
            }));
        }

        const value = Reflect.get(target, prop, target) as unknown;

        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  const server = createApp(servico, options.appOptions).listen(0);

  const harness: SessaoRealHarness = {
    admin,
    role,
    client,
    tenantIds: [],
    createdGlobalRoleIds: [],
    baseUrl: await getBaseUrl(server),
    server,
    religarServidor: async () => {
      await closeServer(harness.server);
      harness.server = createApp(servico, options.appOptions).listen(0);
      harness.baseUrl = await getBaseUrl(harness.server);
    },
  };

  return harness;
}

export async function desmontarSessaoReal(h: SessaoRealHarness): Promise<void> {
  try {
    await closeServer(h.server);

    if (h.tenantIds.length > 0) {
      // O vermelho-controle (base, sem o portão) deixa o desativado escrever (OS pelo app, por exemplo). Tudo o
      // que tiver `tenant_id` destas organizações sai aqui, escopado aos ids da fixture, antes do teardown de
      // identidade (que cuida das tabelas dele e precisa ler os vínculos antes de apagá-los).
      const tables = await h.admin.$queryRaw<Array<{ table_name: string }>>`
        SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name
      `;

      await h.admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
        // Trava a organização antes de varrer: gravação paralela de outra suíte espera e não deixa linha órfã.
        await tx.$queryRaw`SELECT id FROM tenants WHERE id = ANY(${[...h.tenantIds]}::uuid[]) ORDER BY id FOR UPDATE`;
        await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;

        for (const { table_name } of tables) {
          if (TABELAS_DO_ARNES_DE_IDENTIDADE.has(table_name)) {
            continue;
          }

          await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, h.tenantIds);
        }
      }, { maxWait: 30_000, timeout: 200_000 });
    }

    await cleanupIdentityFixture(h.admin, h.tenantIds);

    // Papel de chave PROVISIONADA fica: é catálogo compartilhado entre as suítes (helpers/shared-global-roles.ts).
    await dropDisposableGlobalRoles(h.admin, h.createdGlobalRoleIds);
  } finally {
    await h.role.drop();
    await h.admin.$disconnect();
  }
}

export async function novaOrganizacao(
  h: SessaoRealHarness,
  tag: string,
  input: { readonly email?: string; readonly password?: string; readonly roleKey?: string } = {},
): Promise<OrgFixture> {
  const suffix = `${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const org = await createOrgWithUser(h.admin, {
    name: `Users Seg Desativado ${suffix}`,
    slug: `users-seg-desat-${suffix}`,
    email: input.email ?? `desat-${suffix}@example.com`,
    password: input.password ?? "SenhaDesativado!1",
    ...(input.roleKey ? { roleKey: input.roleKey } : {}),
  });

  h.tenantIds.push(org.tenantId);

  return org;
}

// Um usuário a mais na MESMA organização, com credencial e o papel indicado (papel da organização, criado se
// faltar). Devolve o par e a senha.
export async function novoUsuario(
  h: SessaoRealHarness,
  tenantId: string,
  tag: string,
  roleKey = "operator",
  password = "SenhaUsuarioExtra!1",
): Promise<{ readonly userId: string; readonly email: string; readonly password: string }> {
  const { LocalAuthCredentialRepository, LocalAuthCredentialService } = await import(
    "../../src/modules/auth/index.js"
  );
  const email = `desat-${tag}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  const role =
    (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key: roleKey } })) ??
    (await h.admin.role.create({ data: { tenant_id: tenantId, key: roleKey, name: `Papel ${roleKey}`, scope: "tenant" } }));
  const user = await h.admin.user.create({
    data: { tenant_id: tenantId, name: `Usuário ${tag}`, email, status: "active" },
  });

  await h.admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });

  const credentialService = new LocalAuthCredentialService(new LocalAuthCredentialRepository(h.admin), {
    findByIdForTenant: (userId: string, lookupTenantId: string) =>
      h.admin.user.findFirst({
        where: { id: userId, tenant_id: lookupTenantId },
        select: { id: true, tenant_id: true, email: true },
      }),
  });

  await credentialService.createCredentialForUser({ tenant_id: tenantId, user_id: user.id, email, password });

  return { userId: user.id, email, password };
}

// Administrador da organização com papel PERSISTIDO (users.manage, users.read, sessions:read e sessions:revoke).
// O token é assinado direto, sem `sid`, para um usuário que existe e está ativo: é a via sem `sid` do portão.
export async function administradorDe(
  h: SessaoRealHarness,
  tenantId: string,
  { senhaPropria = false }: { readonly senhaPropria?: boolean } = {},
): Promise<{ readonly userId: string; readonly headers: Record<string, string> }> {
  const { signAccessToken } = await import("../../src/modules/auth/index.js");
  const role =
    (await h.admin.role.findFirst({ where: { tenant_id: tenantId, key: "tenant_admin" } })) ??
    (await h.admin.role.create({
      data: { tenant_id: tenantId, key: "tenant_admin", name: "Papel tenant_admin", scope: "tenant" },
    }));

  for (const key of ["users.manage", "users.read", "sessions:read", "sessions:revoke"]) {
    const permission = await h.admin.permission.upsert({
      where: { key },
      update: {},
      create: { key, description: `Permissão ${key}` },
    });

    await h.admin.rolePermission.upsert({
      where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
      update: {},
      create: { role_id: role.id, permission_id: permission.id },
    });
  }

  const user = await h.admin.user.create({
    data: {
      tenant_id: tenantId,
      name: "Administrador",
      email: `admin-desat-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`,
      status: "active",
    },
  });

  await h.admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });

  if (senhaPropria) {
    const { hashPassword } = await import("../../src/modules/auth/services/password.service.js");
    await h.admin.localAuthCredential.create({
      data: {
        tenant_id: tenantId, user_id: user.id, email: user.email,
        ...await hashPassword("SenhaPropriaDaFixture!2027"),
      },
    });
  }

  const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: ["tenant_admin"] });

  return { userId: user.id, headers: { authorization: `Bearer ${token}` } };
}

export async function entrar(
  h: SessaoRealHarness,
  input: { readonly tenantId?: string; readonly email: string; readonly password: string },
): Promise<Sessao> {
  const login = await requestDaPessoa(h.baseUrl, input.email, "/api/v1/auth/login", {
    method: "POST",
    body: {
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
      email: input.email,
      password: input.password,
    },
  });

  // B-LEG-M11-05F (E4-4) — papel obrigado ao 2º fator devolve 401 com o passe do desafio: o helper
  // ATRAVESSA o desafio (cadastro + código, ou só o código) pela API, SEM trocar o papel do usuário.
  if (login.status === 401 && (login.body?.error?.code === "MFA_ENROLLMENT_REQUIRED" || login.body?.error?.code === "MFA_REQUIRED")) {
    const desafio = await completarSegundoFator(
      h.baseUrl,
      input.email,
      login.body.error as { code: string; challenge_token?: string },
    );

    if (desafio.status !== 200) {
      throw new Error(`fixture: desafio do 2º fator ${desafio.status} ${JSON.stringify(desafio.body).slice(0, 300)}`);
    }

    const dados = desafio.body.data as { access_token: string; refresh_token: string; session_id: string };

    return { accessToken: dados.access_token, refreshToken: dados.refresh_token, sessionId: dados.session_id };
  }

  if (login.status !== 200) {
    throw new Error(`fixture: login ${login.status} ${JSON.stringify(login.body).slice(0, 300)}`);
  }

  const data = login.body.data as { access_token: string; refresh_token: string; session_id: string };

  return { accessToken: data.access_token, refreshToken: data.refresh_token, sessionId: data.session_id };
}

// Cada pessoa da fixture usa uma origem de loopback estável, inclusive no desafio MFA.
// O servidor continua aplicando os mesmos limites reais por endereço e por conta.
const origensDaFixture = new Map<string, string>();
async function requestDaPessoa(baseUrl: string, chave: string, path: string, init: { method: string; body: Record<string, unknown> }): Promise<{ status: number; body: any }> {
  if (!origensDaFixture.has(chave)) {
    const n = origensDaFixture.size + 1;
    origensDaFixture.set(chave, `127.1.${Math.floor(n / 250)}.${n % 250 + 1}`);
  }
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(init.body);
    const request = httpRequest(new URL(path, baseUrl), {
      method: init.method, localAddress: origensDaFixture.get(chave),
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, response => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { text += chunk; });
      response.on("end", () => {
        try { resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) }); }
        catch (error) { reject(error); }
      });
      response.on("error", reject);
    });
    request.setTimeout(15_000, () => request.destroy(new Error("fixture: prazo HTTP excedido")));
    request.on("error", reject);
    request.end(body);
  });
}

// O segredo TOTP de cada usuário cadastrado fica só na memória do arnês (nunca em arquivo). A chave é o
// E-MAIL: o mesmo usuário entra com e sem organização, e o cadastro é do usuário, não da organização.
const segredosTotp = new Map<string, string>();

export async function completarSegundoFator(
  baseUrl: string,
  chave: string,
  erro: { readonly code: string; readonly challenge_token?: string },
): Promise<{ status: number; body: any }> {
  const challengeToken = String(erro.challenge_token ?? "");

  if (!challengeToken) {
    throw new Error("fixture: o 401 do 2º fator precisa trazer o passe do desafio");
  }

  const { generateTotp } = await import("../../src/modules/auth/services/account-security.crypto.js");
  let resposta: { status: number; body: any };

  if (erro.code === "MFA_ENROLLMENT_REQUIRED") {
    const inicio = await requestDaPessoa(baseUrl, chave, "/api/v1/auth/mfa/challenge/enroll", {
      method: "POST",
      body: { challengeToken },
    });

    if (inicio.status !== 201) {
      throw new Error(`fixture: cadastro do 2º fator ${inicio.status} ${JSON.stringify(inicio.body).slice(0, 300)}`);
    }

    const data = inicio.body.data;
    if (!data || typeof data !== "object" || !("secret" in data) || typeof data.secret !== "string") {
      throw new Error("fixture: cadastro do segundo fator sem segredo");
    }
    const secret = data.secret;

    resposta = await requestDaPessoa(baseUrl, chave, "/api/v1/auth/mfa/challenge/confirm", {
      method: "POST",
      body: { challengeToken, code: generateTotp(secret).code },
    });
    segredosTotp.set(chave, secret);
  } else {
    const secret = segredosTotp.get(chave);

    if (!secret) {
      throw new Error(`fixture: 2º fator exigido sem cadastro conhecido para ${chave}`);
    }

    resposta = await requestDaPessoa(baseUrl, chave, "/api/v1/auth/mfa/verify", {
      method: "POST",
      body: { challengeToken, code: generateTotp(secret).code },
    });
  }

  return resposta;
}

export function portador(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` };
}

export function sidDo(accessToken: string): unknown {
  return decodeJwt(accessToken).sid;
}

// Papel GLOBAL (tenant_id NULL) pela chave, criado se faltar (o job `backend` não tem seed). Nasce sob a trava
// do provisionamento de RBAC e, se a chave é de catálogo, NÃO sai no teardown (helpers/shared-global-roles.ts).
export async function papelGlobal(h: SessaoRealHarness, key: string, scope = "platform"): Promise<{ readonly id: string }> {
  const role = await ensureSharedGlobalRole(h.admin, { key, name: `Papel ${key} (users-seg-desativado)`, scope });

  if (role.created) {
    h.createdGlobalRoleIds.push(role.id);
  }

  return { id: role.id };
}
