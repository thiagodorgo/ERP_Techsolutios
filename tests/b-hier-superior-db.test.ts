import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import {
  cleanupIdentityFixture,
  closeServer,
  createEphemeralRole,
  createOrgWithUser,
  getBaseUrl,
} from "./helpers/auth-identity-fixture.js";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

// -----------------------------------------------------------------------------------------------
// B-HIER-SUPERIOR (D-DONO-2212-RODADA-9 item 2; RODADA-15 item 2; HIERARQUIA-PELO-CARGO) — as rotas reais de usuário e de
// redefinição sobre o Postgres. O app fala com o banco por um papel NOSUPERUSER NOBYPASSRLS; quem age entra por token
// assinado e as permissões vêm do banco. Toda recusa compara a fotografia da organização antes e depois.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const MENSAGEM =
  "Esta pessoa tem cargo igual ou maior que o seu, é de outra unidade ou cuida de acessos que você não pode mudar. Peça ao administrador da organização para fazer esta mudança.";
const MENSAGEM_RESET = "This account cannot be managed by an organization administrator.";
const GESTORES = ["legacy_unit_manager", "legacy_unit_authority_manager"];

// Chave pedida pela rota: o serviço a resolve pela linha GLOBAL, que nasce aqui, sem depender de seed.
const PAPEIS_PEDIDOS = ["viewer", "support", "manager"];

const ATOS = ["desativar", "reativar", "renomear", "tirar perfil"] as const;
type Ato = (typeof ATOS)[number];

if (!connectionString) {
  test("B-HIER-SUPERIOR db exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte.",
  });
} else {
  test("B-HIER-SUPERIOR db", async (t) => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";

    const [
      { createPrismaClient },
      { default: express },
      { IdentityLinkService, attachAuthenticatedActor, createAuthRouter, getLocalAuthLoginService, signAccessToken, verifyPassword },
      { PrismaCoreSaasService },
      { PrismaCoreSaasStore },
      { AuditLogRepository },
      { createPersistentAuthorizationResolver, createPersistentRbacContextMiddleware },
      { tenantContextMiddleware },
      { createUsersRouter },
      { PLATFORM_ROLES },
    ] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
      import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
      import("../src/modules/core-saas/routes/users.routes.js"),
      import("../src/modules/core-saas/permissions/catalog.js"),
    ]);

    const admin = createPrismaClient(connectionString);
    const runtime = await createEphemeralRole(admin, connectionString);
    const tenantIds: string[] = [];
    const groupIds: string[] = [];
    const globalRoleIds: string[] = [];
    let server: Server | undefined;
    let seq = 0;
    const tag = `${Date.now().toString(36)}${Math.random().toString(16).slice(2, 8)}`;
    const next = () => `${tag}-${(seq += 1)}`;

    try {
      const [papelDoApp] = await runtime.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
      `;
      assert.deepEqual(papelDoApp, { rolsuper: false, rolbypassrls: false }, "o app roda sem superusuário e sem bypass de RLS");

      const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime.client), runtime.client);
      const identityLinks = new IdentityLinkService(
        runtime.client,
        async (input) => (await getLocalAuthLoginService()).authenticateLocalCredential(input),
        (tx) => new AuditLogRepository(tx),
        verifyPassword,
      );
      const resolveAuthorization = createPersistentAuthorizationResolver(runtime.client);
      const app = express();
      app.use(express.json());
      app.use(
        "/api/v1/auth",
        createAuthRouter({
          getCoreSaasService: async () => service,
          getIdentityLinkService: async () => identityLinks,
          resolvePersistentAuthorization: resolveAuthorization,
        }),
      );
      app.use(
        "/api/v1/users",
        attachAuthenticatedActor(),
        tenantContextMiddleware,
        createPersistentRbacContextMiddleware({ resolveAuthorization }),
        createUsersRouter(service),
      );
      server = app.listen(0);
      const baseUrl = await getBaseUrl(server);

      const papelGlobal = async (key: string, scope: string): Promise<string> => {
        const role = await ensureSharedGlobalRole(admin, { key, name: `Papel ${key}`, scope });
        if (role.created) globalRoleIds.push(role.id);
        return role.id;
      };
      for (const key of PAPEIS_PEDIDOS) await papelGlobal(key, "system");

      const permissionId = async (key: string): Promise<string> => {
        await admin.permission.createMany({ data: [{ key, description: `Permissão ${key}` }], skipDuplicates: true });
        return (await admin.permission.findUniqueOrThrow({ where: { key }, select: { id: true } })).id;
      };

      // Toda organização nasce com um administrador ativo que não participa do caso: a trava do último nunca decide.
      const organizacao = async (label: string) => {
        const k = next();
        const org = await createOrgWithUser(admin, {
          name: `Org ${label} ${k}`,
          slug: `hier-sup-${label}-${k}`,
          email: `base-${k}@example.test`,
          password: "Senha-Hier-Sup-123!",
          roleKey: "tenant_admin",
        });
        tenantIds.push(org.tenantId);
        return org;
      };

      const papelDaOrganizacao = async (tenantId: string, key: string): Promise<string> =>
        (
          (await admin.role.findFirst({ where: { tenant_id: tenantId, key }, select: { id: true } })) ??
          (await admin.role.create({ data: { tenant_id: tenantId, key, name: `Papel ${key}`, scope: "tenant" }, select: { id: true } }))
        ).id;

      const permissaoNoPapel = async (tenantId: string, roleKey: string, permissionKey: string): Promise<void> => {
        await admin.rolePermission.createMany({
          data: [{ role_id: await papelDaOrganizacao(tenantId, roleKey), permission_id: await permissionId(permissionKey) }],
          skipDuplicates: true,
        });
      };

      const conceder = async (
        tenantId: string,
        userId: string,
        permissionKey: string,
        options: { readonly effect?: string; readonly revogada?: boolean; readonly vencida?: boolean } = {},
      ): Promise<void> => {
        await admin.userPermissionGrant.create({
          data: {
            tenant_id: tenantId,
            user_id: userId,
            permission_id: await permissionId(permissionKey),
            effect: options.effect ?? "allow",
            starts_at: new Date(Date.now() - 7_200_000),
            expires_at: new Date(Date.now() + (options.vencida ? -3_600_000 : 3_600_000)),
            revoked_at: options.revogada ? new Date(Date.now() - 60_000) : null,
            reason: "concessão individual do teste",
            created_by: userId,
            updated_by: userId,
          },
        });
      };

      const pessoa = async (tenantId: string, roles: readonly string[], status = "active") => {
        const user = await admin.user.create({
          data: { tenant_id: tenantId, name: `Pessoa ${roles.join("+")}`, email: `p-${next()}@example.test`, status },
        });
        for (const key of roles) {
          await admin.userRoleAssignment.create({
            data: { tenant_id: tenantId, user_id: user.id, role_id: await papelDaOrganizacao(tenantId, key) },
          });
        }
        if (status === "active") {
          await admin.authSession.create({
            data: {
              tenant_id: tenantId,
              user_id: user.id,
              refresh_token_hash: createHash("sha256").update(randomUUID()).digest("hex"),
              expires_at: new Date(Date.now() + 600_000),
            },
          });
        }
        return user;
      };

      const sessaoDe = async (user: { id: string; email: string }, tenantId: string, roles: readonly string[]) => ({
        id: user.id,
        headers: {
          authorization: `Bearer ${await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [...roles] })}`,
          "x-screen-path": "/users",
        },
      });

      type Recurso = { readonly scope_type: string; readonly branch_id?: string; readonly yard_id?: string };
      const EMPRESA_INTEIRA: Recurso = { scope_type: "ORGANIZATION" };
      const alcancar = async (tenantId: string, userId: string, ...recursos: readonly Recurso[]): Promise<void> => {
        for (const recurso of recursos) {
          await admin.userAccessScope.create({
            data: { tenant_id: tenantId, user_id: userId, ...recurso, created_by: userId, updated_by: userId } as never,
          });
        }
      };

      // Gestão de usuários pelo PERFIL (gestor de unidade, administrador) ou por concessão individual (os demais).
      // Todos nascem vendo a empresa inteira: só o caso do alcance tira isso, e nele o alcance é o que decide.
      const atorCom = async (tenantId: string, roles: readonly string[], recursos: readonly Recurso[] = [EMPRESA_INTEIRA]) => {
        const user = await pessoa(tenantId, roles);
        await alcancar(tenantId, user.id, ...recursos);
        const pelo = roles.find((role) => role === "tenant_admin" || GESTORES.includes(role));
        if (pelo) await permissaoNoPapel(tenantId, pelo, "users.manage");
        else await conceder(tenantId, user.id, "users.manage");
        // Perfil legado só abre a rota pela tela que o próprio perfil carrega.
        if (roles.some((role) => role.startsWith("legacy_"))) {
          await permissaoNoPapel(tenantId, pelo ?? roles[0]!, "screen:tenant.usersWeb");
        }
        return sessaoDe(user, tenantId, roles);
      };

      const chamar = async (method: string, path: string, headers: Record<string, string>, body: unknown) => {
        const response = await fetch(`${baseUrl}/api/v1${path}`, {
          method,
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json()) as { data?: any; error?: { reason?: string; message?: string } } };
      };

      const papeisDe = async (tenantId: string, userId: string): Promise<string[]> =>
        (
          await admin.userRoleAssignment.findMany({
            where: { tenant_id: tenantId, user_id: userId },
            select: { role: { select: { key: true } } },
          })
        ).map((row) => row.role.key).sort();

      const sessoesVivas = (tenantId: string, userId: string) =>
        admin.authSession.count({ where: { tenant_id: tenantId, user_id: userId, revoked_at: null } });

      const foto = async (tenantId: string) => ({
        usuarios: await admin.user.findMany({
          where: { tenant_id: tenantId },
          select: { id: true, name: true, status: true, updated_at: true },
          orderBy: { id: "asc" },
        }),
        papeis: await admin.userRoleAssignment.findMany({
          where: { tenant_id: tenantId },
          select: { id: true, user_id: true, role_id: true },
          orderBy: { id: "asc" },
        }),
        sessoes: await admin.authSession.findMany({
          where: { tenant_id: tenantId },
          select: { id: true, revoked_at: true },
          orderBy: { id: "asc" },
        }),
        credenciais: await admin.localAuthCredential.findMany({
          where: { tenant_id: tenantId },
          select: { id: true, password_hash: true, must_change_password: true },
          orderBy: { id: "asc" },
        }),
        segundoFator: await admin.mfaEnrollment.findMany({
          where: { tenant_id: tenantId },
          select: { id: true, status: true, revoked_at: true },
          orderBy: { id: "asc" },
        }),
        auditorias: await admin.auditLog.count({ where: { tenant_id: tenantId, action: { startsWith: "user." } } }),
      });

      const recusa = async (
        rotulo: string,
        organizacoes: readonly string[],
        pedir: () => ReturnType<typeof chamar>,
        mensagem: string = MENSAGEM,
      ): Promise<void> => {
        const antes = await Promise.all(organizacoes.map(foto));
        const response = await pedir();
        assert.equal(response.status, 403, `${rotulo}: ${JSON.stringify(response.body)}`);
        assert.equal(response.body.error?.reason, "target_not_manageable", rotulo);
        assert.equal(response.body.error?.message, mensagem, rotulo);
        assert.deepEqual(await Promise.all(organizacoes.map(foto)), antes, `${rotulo}: banco intacto`);
      };

      const corpoDo = (ato: Ato) =>
        ({
          desativar: { status: "inactive" },
          reativar: { status: "active" },
          renomear: { name: "Outro Nome" },
          "tirar perfil": { roles: ["support"] },
        })[ato];

      // "support" fica com a pessoa depois de "tirar perfil": é o perfil que o pedido mantém, nunca o que ele acrescenta.
      const armar = async (tenantId: string, papeis: readonly string[], ato: Ato) =>
        pessoa(tenantId, ato === "tirar perfil" ? [...papeis, "support"] : papeis, ato === "reativar" ? "inactive" : "active");

      const aceita = async (rotulo: string, tenantId: string, actor: { headers: Record<string, string> }, alvoId: string, ato: Ato) => {
        const body = corpoDo(ato);
        const response = await chamar("PATCH", `/users/${alvoId}`, actor.headers, {
          ...body, ...("roles" in body ? { expected_roles: await papeisDe(tenantId, alvoId) } : {}),
        });
        assert.equal(response.status, 200, `${rotulo}: ${JSON.stringify(response.body)}`);
        const gravado = await admin.user.findUniqueOrThrow({ where: { id: alvoId }, select: { name: true, status: true } });
        if (ato === "desativar") {
          assert.equal(gravado.status, "inactive", rotulo);
          assert.equal(await sessoesVivas(tenantId, alvoId), 0, `${rotulo}: as sessões caem`);
        }
        if (ato === "reativar") assert.equal(gravado.status, "active", rotulo);
        if (ato === "renomear") assert.equal(gravado.name, "Outro Nome", rotulo);
        if (ato === "tirar perfil") assert.deepEqual(await papeisDe(tenantId, alvoId), ["support"], rotulo);
      };

      await t.test(
        "T-02 pela rota: desativar, reativar, renomear e tirar perfil de igual ou maior da 403 com o banco intacto",
        async () => {
          for (const [papel, alvos] of [
            ["legacy_unit_manager", ["legacy_unit_manager", "legacy_unit_authority_manager", "manager", "tenant_admin"]],
            ["legacy_unit_authority_manager", ["legacy_unit_manager", "manager", "tenant_admin"]],
            ["manager", ["manager", "legacy_unit_manager", "tenant_admin"]],
            ["finance", ["finance", "operator", "manager", "tenant_admin"]],
          ] as const) {
            const { tenantId } = await organizacao("igual");
            const actor = await atorCom(tenantId, [papel]);
            for (const alvo of alvos) {
              for (const ato of ATOS) {
                const pessoaAlvo = await armar(tenantId, [alvo], ato);
                if (ato !== "reativar") assert.equal(await sessoesVivas(tenantId, pessoaAlvo.id), 1, "o alvo tem sessão viva");
                await recusa(`${papel} ${ato} ${alvo}`, [tenantId], () =>
                  chamar("PATCH", `/users/${pessoaAlvo.id}`, actor.headers, corpoDo(ato)),
                );
              }
            }

            // Um pedido só com uma parte proibida: nada é gravado.
            const chefe = await pessoa(tenantId, ["manager", "support"]);
            await recusa(`${papel} renomeia e reenvia os perfis`, [tenantId], () =>
              chamar("PATCH", `/users/${chefe.id}`, actor.headers, { name: "Outro", roles: ["manager", "support"] }),
            );
            await recusa(`${papel} reenvia o nome e tira o perfil`, [tenantId], () =>
              chamar("PATCH", `/users/${chefe.id}`, actor.headers, { name: chefe.name, roles: ["support"] }),
            );
          }
        },
      );

      await t.test("T-03 pela rota: gestor de unidade cuida de quem esta abaixo, com perfil somado", async () => {
        for (const papeis of [
          ["legacy_unit_manager"],
          ["legacy_unit_authority_manager"],
          ["legacy_unit_manager", "legacy_yard_operator"],
          ["legacy_yard_supervisor", "legacy_unit_authority_manager"],
          ["legacy_complement_manage_users", "legacy_unit_manager"],
        ]) {
          const caso = papeis.join("+");
          const { tenantId } = await organizacao("abaixo");
          const actor = await atorCom(tenantId, papeis);
          for (const alvo of ["viewer", "operator", "legacy_yard_operator"]) {
            for (const ato of ATOS) {
              const pessoaAlvo = await armar(tenantId, [alvo], ato);
              await aceita(`${caso} ${ato} ${alvo}`, tenantId, actor, pessoaAlvo.id, ato);
            }
          }
        }

        // Quem tem a gestão de usuários à parte também cuida de quem está abaixo dele.
        const { tenantId } = await organizacao("concessao");
        const finance = await atorCom(tenantId, ["finance"]);
        for (const ato of ATOS) {
          const pessoaAlvo = await armar(tenantId, ["viewer"], ato);
          await aceita(`finance ${ato} viewer`, tenantId, finance, pessoaAlvo.id, ato);
        }
      });

      await t.test("T-04 alvo que cuida de acessos: para o gestor de unidade vale o cargo, sem poder que ele nao tenha", async () => {
        const { tenantId } = await organizacao("poder");
        const actor = await atorCom(tenantId, ["legacy_unit_manager"]);
        // O perfil "auditor" DESTA organização carrega a gestão da organização; o nome dele continua baixo.
        await permissaoNoPapel(tenantId, "auditor", "tenant.manage");
        // Quem só tem a gestão de usuários à parte não ganha a exceção, nem vendo a empresa inteira.
        const semCargo = [
          ["finance", await atorCom(tenantId, ["finance"])],
          ["supervisor com Gestão de usuários", await atorCom(tenantId, ["legacy_yard_supervisor", "legacy_complement_manage_users"])],
        ] as const;

        for (const ato of ATOS) {
          const porConcessao = await armar(tenantId, ["viewer"], ato);
          await conceder(tenantId, porConcessao.id, "users.manage");
          const porConcessaoVencida = await armar(tenantId, ["viewer"], ato);
          await conceder(tenantId, porConcessaoVencida.id, "users.manage", { vencida: true });

          const operador = await armar(tenantId, ["legacy_yard_operator", "legacy_complement_manage_users"], ato);
          for (const [quem, outro] of semCargo) {
            await recusa(`${quem} ${ato} operador com Gestão de usuários`, [tenantId], () =>
              chamar("PATCH", `/users/${operador.id}`, outro.headers, corpoDo(ato)),
            );
          }
          for (const [rotulo, alvo] of [
            ["concessão individual", porConcessao],
            ["concessão vencida e não revogada", porConcessaoVencida],
            ["operador de pátio com Gestão de usuários", operador],
          ] as const) {
            await aceita(`${ato} alvo com ${rotulo}`, tenantId, actor, alvo.id, ato);
          }

          const comPoder = async (chave: string) => {
            const alvo = await armar(tenantId, ["viewer"], ato);
            await conceder(tenantId, alvo.id, chave);
            return alvo;
          };
          for (const [rotulo, alvo] of [
            ["poder que o gestor não tem, pelo perfil", await armar(tenantId, ["auditor"], ato)],
            ["roles.manage, que este gestor não tem", await comPoder("roles.manage")],
            ["encerrar sessões", await comPoder("sessions:revoke")],
            ["credencial de autoridade", await comPoder("authority_credentials:manage")],
            ["criar administrador", await comPoder("platform:users:create_admin")],
            ["outro gestor", await armar(tenantId, ["legacy_unit_authority_manager"], ato)],
            ["administrador", await armar(tenantId, ["tenant_admin"], ato)],
            ["cargo igual com Gestão de usuários", await armar(tenantId, ["manager", "legacy_complement_manage_users"], ato)],
            ["perfil fora do catálogo", await armar(tenantId, ["perfil_fora_do_catalogo", "viewer"], ato)],
            ["perfil fora da forma exata", await armar(tenantId, ["Viewer"], ato)],
          ] as const) {
            await recusa(`${ato} alvo com ${rotulo}`, [tenantId], () =>
              chamar("PATCH", `/users/${alvo.id}`, actor.headers, corpoDo(ato)),
            );
          }

          const revogada = await armar(tenantId, ["viewer"], ato);
          await conceder(tenantId, revogada.id, "users.manage", { revogada: true });
          await aceita(`${ato} alvo com concessão revogada`, tenantId, actor, revogada.id, ato);
          const negada = await armar(tenantId, ["viewer"], ato);
          await conceder(tenantId, negada.id, "users.manage", { effect: "deny" });
          await aceita(`${ato} alvo com negação individual`, tenantId, actor, negada.id, ato);
        }
      });

      await t.test("T-11 a excecao do cargo so vale para quem esta inteiro na unidade do gestor", async () => {
        const { tenantId } = await organizacao("unidade");
        const filial = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial A", code: `A-${next()}` } });
        const patio = async (nome: string, branchId?: string) =>
          admin.yard.create({
            data: { tenant_id: tenantId, name: `Pátio ${nome} ${next()}`, address: `Rua ${nome}`, address_city: "Cidade", address_state: "SP", branch_id: branchId ?? await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId) },
          });
        const dele = await patio("A", filial.id);
        const deOutra = await patio("B");
        const noA: Recurso = { scope_type: "YARD", yard_id: dele.id };
        const noB: Recurso = { scope_type: "YARD", yard_id: deOutra.id };
        const pelaFilial = await atorCom(tenantId, ["legacy_unit_manager"], [{ scope_type: "BRANCH", branch_id: filial.id }]);
        const peloPatio = await atorCom(tenantId, ["legacy_yard_operator", "legacy_unit_authority_manager"], [noA]);
        const semAlcance = await atorCom(tenantId, ["legacy_unit_manager"], []);

        for (const ato of ATOS) {
          const alvoEm = async (...recursos: readonly Recurso[]) => {
            const alvo = await armar(tenantId, ["legacy_release_operator", "legacy_complement_manage_users"], ato);
            await alcancar(tenantId, alvo.id, ...recursos);
            return alvo;
          };
          await aceita(`gestor da filial ${ato} operador do pátio dela`, tenantId, pelaFilial, (await alvoEm(noA)).id, ato);
          await aceita(`gestor do pátio ${ato} operador do mesmo pátio`, tenantId, peloPatio, (await alvoEm(noA)).id, ato);

          // Quem o gestor não vê responde como quem não existe (B-USUARIOS-POR-PATIO).
          for (const [rotulo, actor, alvo] of [
            ["de outra unidade", pelaFilial, await alvoEm(noB)],
            ["sem unidade", pelaFilial, await alvoEm()],
            ["da unidade A, por gestor sem unidade", semAlcance, await alvoEm(noA)],
          ] as const) {
            const antes = await foto(tenantId);
            const inventado = randomUUID();
            const [resposta, inexistente] = [
              await chamar("PATCH", `/users/${alvo.id}`, actor.headers, corpoDo(ato)),
              await chamar("PATCH", `/users/${inventado}`, actor.headers, corpoDo(ato)),
            ];
            assert.equal(resposta.status, 404, `${ato} operador ${rotulo}: ${JSON.stringify(resposta.body)}`);
            assert.equal(JSON.stringify(resposta).replaceAll(alvo.id, "ID"), JSON.stringify(inexistente).replaceAll(inventado, "ID"), rotulo);
            assert.deepEqual(await foto(tenantId), antes, `${ato} operador ${rotulo}: banco intacto`);
          }
          for (const [rotulo, actor, alvo] of [
            ["também de outra unidade", pelaFilial, await alvoEm(noA, noB)],
            ["da empresa inteira", pelaFilial, await alvoEm(EMPRESA_INTEIRA)],
          ] as const) {
            await recusa(`${ato} operador ${rotulo}`, [tenantId], () =>
              chamar("PATCH", `/users/${alvo.id}`, actor.headers, corpoDo(ato)),
            );
          }
        }
      });

      await t.test("T-12 o poder de quem age vem dos perfis dele, menos o que lhe foi negado", async () => {
        const { tenantId } = await organizacao("poder-do-ator");
        const alvo = await pessoa(tenantId, ["viewer"]);
        await conceder(tenantId, alvo.id, "sessions:revoke");
        const renomear = (actor: { headers: Record<string, string> }) => () =>
          chamar("PATCH", `/users/${alvo.id}`, actor.headers, { name: `Nome ${next()}` });

        const soConcessao = await atorCom(tenantId, ["legacy_unit_manager"]);
        await conceder(tenantId, soConcessao.id, "sessions:revoke");
        await recusa("poder por concessão individual não conta", [tenantId], renomear(soConcessao));

        await permissaoNoPapel(tenantId, "legacy_unit_authority_manager", "sessions:revoke");
        const peloPerfil = await atorCom(tenantId, ["legacy_unit_authority_manager"]);
        assert.equal((await renomear(peloPerfil)()).status, 200, "poder pelo perfil conta");
        await conceder(tenantId, peloPerfil.id, "sessions:revoke", { effect: "deny" });
        await recusa("poder negado não conta", [tenantId], renomear(peloPerfil));
      });

      await t.test("T-13 renomear espera a fila da organizacao e decide pelo cargo ja gravado", async () => {
        const { tenantId } = await organizacao("fila");
        const actor = await atorCom(tenantId, ["legacy_unit_manager"]);
        const alvo = await pessoa(tenantId, ["viewer"]);
        const chefia = await papelDaOrganizacao(tenantId, "manager");
        let pedido: ReturnType<typeof chamar> | undefined;

        await admin.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM "tenants" WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
            let respondeu = false;
            pedido = chamar("PATCH", `/users/${alvo.id}`, actor.headers, { name: "Fora da fila" });
            void pedido.finally(() => { respondeu = true; });
            const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
            const esperando = async () =>
              (await admin.$queryRaw<Array<{ n: number }>>`
                SELECT count(*)::int AS n FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
              `)[0]!.n > 0;
            while (!respondeu && !(await esperando())) await new Promise((resolve) => setImmediate(resolve));
            await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: alvo.id, role_id: chefia } });
          },
          { maxWait: 10_000, timeout: 30_000 },
        );

        const response = await pedido!;
        assert.equal(response.status, 403, JSON.stringify(response.body));
        assert.equal((await admin.user.findUniqueOrThrow({ where: { id: alvo.id } })).name, alvo.name, "o nome não muda");
      });

      await t.test("T-05b administrador, segundo administrador e plataforma pela rota; o ultimo segue com 409", async () => {
        const org = await organizacao("admin");
        const { tenantId } = org;
        const primeiro = await sessaoDe({ id: org.userId, email: org.email }, tenantId, ["tenant_admin"]);
        const segundo = await atorCom(tenantId, ["tenant_admin", "legacy_yard_operator"]);
        const chavePlataforma = PLATFORM_ROLES[0]!;
        const pessoaPlataforma = await pessoa(tenantId, []);
        await admin.userRoleAssignment.create({
          data: { tenant_id: tenantId, user_id: pessoaPlataforma.id, role_id: await papelGlobal(chavePlataforma, "platform") },
        });
        await conceder(tenantId, pessoaPlataforma.id, "users.manage");
        await alcancar(tenantId, pessoaPlataforma.id, EMPRESA_INTEIRA);
        const plataforma = await sessaoDe(pessoaPlataforma, tenantId, [chavePlataforma]);

        for (const [rotulo, actor] of [["primeiro", primeiro], ["segundo", segundo], ["plataforma", plataforma]] as const) {
          for (const alvo of ["tenant_admin", "manager", "legacy_unit_manager", "legacy_complement_manage_users", "viewer"]) {
            for (const ato of ATOS) {
              const pessoaAlvo = await armar(tenantId, [alvo], ato);
              await aceita(`${rotulo} ${ato} ${alvo}`, tenantId, actor, pessoaAlvo.id, ato);
            }
          }
        }

        const conflito = async (rotulo: string, pedir: () => ReturnType<typeof chamar>, reason: string): Promise<void> => {
          const antes = await foto(tenantId);
          const response = await pedir();
          assert.equal(response.status, 409, `${rotulo}: ${JSON.stringify(response.body)}`);
          assert.equal(response.body.error?.reason, reason, rotulo);
          assert.deepEqual(await foto(tenantId), antes, `${rotulo}: banco intacto`);
        };
        await conflito("desativar a si", () => chamar("PATCH", `/users/${segundo.id}`, segundo.headers, { status: "inactive" }), "cannot_deactivate_self");
        await conflito("rebaixar a si", () => chamar("PATCH", `/users/${segundo.id}`, segundo.headers, { roles: ["viewer"] }), "cannot_demote_self");

        // Tira de cena todo outro administrador: sobra o segundo, e nem a plataforma o derruba.
        await admin.user.updateMany({
          where: { tenant_id: tenantId, id: { notIn: [segundo.id, pessoaPlataforma.id] } },
          data: { status: "inactive" },
        });
        for (const corpo of [{ status: "inactive" }, { roles: ["viewer"] }]) {
          await conflito("último administrador", () => chamar("PATCH", `/users/${segundo.id}`, plataforma.headers, corpo), "last_tenant_admin");
        }
        const renomeado = await chamar("PATCH", `/users/${segundo.id}`, segundo.headers, { name: "Último Administrador" });
        assert.equal(renomeado.status, 200, "o último administrador segue editando o próprio nome");
      });

      await t.test("T-06 reenviar igual e trocar o proprio nome continuam", async () => {
        const { tenantId } = await organizacao("igual-dados");
        const chefe = await pessoa(tenantId, ["manager", "support"]);

        for (const papeis of [["finance"], ["manager"], ["legacy_unit_manager"], ["legacy_unit_manager", "legacy_yard_operator"]]) {
          const caso = papeis.join("+");
          const actor = await atorCom(tenantId, papeis);
          const igual = await chamar("PATCH", `/users/${chefe.id}`, actor.headers, {
            name: `  ${chefe.name}  `,
            status: "active",
            roles: ["support", "manager"],
            expected_roles: ["manager", "support"],
          });
          assert.equal(igual.status, 200, `${caso}: ${JSON.stringify(igual.body)}`);
          assert.deepEqual(await papeisDe(tenantId, chefe.id), ["manager", "support"], caso);
          assert.equal(await sessoesVivas(tenantId, chefe.id), 1, `${caso}: nada mudou, a sessão fica`);

          const proprio = await chamar("PATCH", `/users/${actor.id}`, actor.headers, { name: `Meu Nome ${caso}` });
          assert.equal(proprio.status, 200, `${caso}: ${JSON.stringify(proprio.body)}`);
          assert.equal((await admin.user.findUniqueOrThrow({ where: { id: actor.id } })).name, `Meu Nome ${caso}`);
        }
      });

      await t.test("T-07 pessoa de outra organizacao responde como inexistente", async () => {
        const minha = await organizacao("minha");
        const outra = await organizacao("outra");
        const actor = await atorCom(minha.tenantId, ["legacy_unit_manager"]);

        for (const alvo of [await pessoa(outra.tenantId, ["viewer"]), await pessoa(outra.tenantId, ["tenant_admin"])]) {
          for (const corpo of [{ status: "inactive" }, { name: "Outro" }, { roles: ["support"] }]) {
            const antes = await foto(outra.tenantId);
            const inventado = randomUUID();
            const deFora = await chamar("PATCH", `/users/${alvo.id}`, actor.headers, corpo);
            const inexistente = await chamar("PATCH", `/users/${inventado}`, actor.headers, corpo);
            assert.equal(deFora.status, 404, JSON.stringify(deFora.body));
            assert.equal(deFora.body.error?.reason, "user_not_found");
            assert.equal(
              JSON.stringify(deFora.body).replaceAll(alvo.id, "ID"),
              JSON.stringify(inexistente.body).replaceAll(inventado, "ID"),
              "mesmo corpo do inexistente",
            );
            assert.deepEqual(await foto(outra.tenantId), antes, "a outra organização fica intacta");
          }
        }
      });

      const armarSegundoFator = (tenantId: string, userId: string) =>
        admin.mfaEnrollment.create({
          data: {
            tenant_id: tenantId,
            user_id: userId,
            encrypted_secret: "cifra-de-teste",
            secret_iv: "iv-de-teste",
            secret_auth_tag: "tag-de-teste",
            status: "active",
            verified_at: new Date(),
          },
        });

      const redefinir = (qual: "senha" | "segundo fator", userId: string, headers: Record<string, string>) =>
        chamar("POST", `/auth/users/${userId}/${qual === "senha" ? "reset-password" : "reset-second-factor"}`, headers, {});

      const conferirRedefinicao = async (rotulo: string, qual: "senha" | "segundo fator", tenantId: string, userId: string) => {
        assert.equal(await sessoesVivas(tenantId, userId), 0, `${rotulo}: as sessões caem`);
        if (qual === "senha") {
          const credencial = await admin.localAuthCredential.findFirstOrThrow({ where: { tenant_id: tenantId, user_id: userId } });
          assert.equal(credencial.must_change_password, true, `${rotulo}: troca obrigatória ligada`);
        } else {
          const cadastro = await admin.mfaEnrollment.findFirstOrThrow({ where: { tenant_id: tenantId, user_id: userId } });
          assert.equal(cadastro.status, "revoked", rotulo);
        }
      };

      await t.test("T-09 gestor de unidade com outro perfil somado redefine senha e segundo fator so de quem esta abaixo", async () => {
        for (const papeis of [
          ["legacy_unit_manager", "legacy_yard_operator"],
          ["legacy_complement_manage_users", "legacy_unit_authority_manager"],
        ]) {
          const caso = papeis.join("+");
          const { tenantId } = await organizacao("redefine");
          const actor = await atorCom(tenantId, papeis);

          for (const qual of ["senha", "segundo fator"] as const) {
            for (const alvo of ["operator", "legacy_yard_supervisor", "viewer"]) {
              const abaixo = await pessoa(tenantId, [alvo]);
              await armarSegundoFator(tenantId, abaixo.id);
              const response = await redefinir(qual, abaixo.id, actor.headers);
              assert.equal(response.status, 200, `${caso} ${qual} ${alvo}: ${JSON.stringify(response.body)}`);
              await conferirRedefinicao(`${caso} ${qual} ${alvo}`, qual, tenantId, abaixo.id);
            }

            const comConcessao = await pessoa(tenantId, ["viewer"]);
            await conceder(tenantId, comConcessao.id, "users.manage");
            for (const [rotulo, protegido] of [
              ["manager", await pessoa(tenantId, ["manager"])],
              ["gestor de unidade", await pessoa(tenantId, ["legacy_unit_manager"])],
              ["administrador", await pessoa(tenantId, ["tenant_admin"])],
              ["quem cuida de acessos", comConcessao],
            ] as const) {
              await armarSegundoFator(tenantId, protegido.id);
              await recusa(`${caso} ${qual} ${rotulo}`, [tenantId], () => redefinir(qual, protegido.id, actor.headers), MENSAGEM_RESET);
            }
          }
        }

        // Sem o perfil de gestor de unidade, outro perfil legado somado continua sem alcance nenhum.
        const { tenantId } = await organizacao("sem-gestor");
        const alvo = await pessoa(tenantId, ["viewer"]);
        for (const papeis of [["legacy_yard_supervisor", "legacy_yard_operator"], ["operator", "legacy_complement_manage_users"]]) {
          const actor = await atorCom(tenantId, papeis);
          for (const qual of ["senha", "segundo fator"] as const) {
            await recusa(`${papeis.join("+")} ${qual}`, [tenantId], () => redefinir(qual, alvo.id, actor.headers), MENSAGEM_RESET);
          }
        }
      });

      await t.test("T-09b no grupo, a mesma pessoa em outra organizacao so e alcancada se la tambem estiver abaixo", async () => {
        for (const qual of ["senha", "segundo fator"] as const) {
          for (const [papelNaIrma, pode] of [["legacy_yard_operator", true], ["manager", false]] as const) {
            const casa = await organizacao("casa");
            const irma = await organizacao("irma");
            const email = `grupo-${next()}@example.test`;
            const identity = await admin.authIdentity.create({ data: { id: randomUUID() } });
            const group = await admin.economicGroup.create({ data: { name: `Grupo ${next()}` } });
            groupIds.push(group.id);
            const pares: Array<{ tenantId: string; userId: string }> = [];

            for (const [tenantId, papel, via] of [
              [casa.tenantId, "legacy_yard_operator", "backfill"],
              [irma.tenantId, papelNaIrma, "concessao"],
            ] as const) {
              const user = await pessoa(tenantId, [papel]);
              await admin.user.update({ where: { id: user.id }, data: { email } });
              await armarSegundoFator(tenantId, user.id);
              await admin.authIdentityLink.create({
                data: { identity_id: identity.id, tenant_id: tenantId, user_id: user.id, attached_via: via },
              });
              await admin.economicGroupMember.create({
                data: { tenant_id: tenantId, group_id: group.id, valid_from: new Date("2026-01-01T00:00:00Z"), valid_to: null },
              });
              pares.push({ tenantId, userId: user.id });
            }
            await admin.userCreationLog.create({
              data: {
                tenant_id: irma.tenantId,
                user_id: pares[1]!.userId,
                origin_tenant_id: casa.tenantId,
                state: "concessao",
                email_key: createHash("sha256").update(email).digest("hex"),
              },
            });

            const actor = await atorCom(casa.tenantId, ["legacy_unit_manager", "legacy_yard_operator"]);
            const rotulo = `${qual}, ${papelNaIrma} na outra organização`;
            if (!pode) {
              await recusa(rotulo, [casa.tenantId, irma.tenantId], () => redefinir(qual, pares[0]!.userId, actor.headers), MENSAGEM_RESET);
              continue;
            }
            const response = await redefinir(qual, pares[0]!.userId, actor.headers);
            assert.equal(response.status, 200, `${rotulo}: ${JSON.stringify(response.body)}`);
            assert.equal(response.body.data.affected_patios, 2, rotulo);
            for (const par of pares) await conferirRedefinicao(rotulo, qual, par.tenantId, par.userId);
          }
        }
      });
    } finally {
      if (server) await closeServer(server);
      if (tenantIds.length > 0) {
        await admin.userPermissionGrant.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.mfaEnrollment.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.yard.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.branch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
      }
      if (groupIds.length > 0) {
        await admin.economicGroupMember.deleteMany({ where: { group_id: { in: groupIds } } });
        await admin.economicGroup.deleteMany({ where: { id: { in: groupIds } } });
      }
      await cleanupIdentityFixture(admin, tenantIds);
      await dropDisposableGlobalRoles(admin, globalRoleIds);
      await runtime.drop();
      await admin.$disconnect();
    }
  });
}
