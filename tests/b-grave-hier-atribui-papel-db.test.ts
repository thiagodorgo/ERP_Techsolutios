import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
import { cpfDeTeste } from "./helpers/cpf-de-teste.js";

// -----------------------------------------------------------------------------------------------
// B-GRAVE-HIERARQUIA-ACESSO, Fatia B2 — a rota real de usuários sobre o Postgres. O app fala com o
// banco por um papel NOSUPERUSER NOBYPASSRLS; a montagem e a fotografia usam a conexão administrativa.
// Toda recusa compara a fotografia do pátio (e do pátio de origem, no "dar acesso") antes e depois.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;
const MENSAGEM = "Você só pode dar perfis abaixo do seu. Peça ao administrador da organização.";
const MENSAGEM_SEM_POSICAO = "Só o administrador ou o gestor de unidade pode dar perfis. Peça a um deles.";

const PAPEIS_PEDIDOS = [
  "viewer",
  "auditor",
  "support",
  "finance",
  "operator",
  "manager",
  "field_technician",
  "legacy_consultation",
  "legacy_finance",
  "legacy_yard_operator",
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
  "legacy_complement_manage_users",
];

if (!connectionString) {
  test("B-GRAVE-HIER B2 db exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte.",
  });
} else {
  test("B-GRAVE-HIER B2 db", async (t) => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";

    const [
      { createPrismaClient },
      { default: express },
      { attachAuthenticatedActor, signAccessToken },
      { PrismaCoreSaasService },
      { PrismaCoreSaasStore },
      { createPersistentAuthorizationResolver, createPersistentRbacContextMiddleware },
      { tenantContextMiddleware },
      { createUsersRouter },
    ] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("express"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
      import("../src/modules/core-saas/middleware/tenant-context.middleware.js"),
      import("../src/modules/core-saas/routes/users.routes.js"),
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
      const [papel] = await runtime.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
        SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
      `;
      assert.deepEqual(papel, { rolsuper: false, rolbypassrls: false }, "o app roda sem superusuário e sem bypass de RLS");

      const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(runtime.client), runtime.client);
      const app = express();
      app.use(express.json());
      app.use(
        "/api/v1/users",
        attachAuthenticatedActor(),
        tenantContextMiddleware,
        createPersistentRbacContextMiddleware({
          resolveAuthorization: createPersistentAuthorizationResolver(runtime.client),
        }),
        createUsersRouter(service),
      );
      server = app.listen(0);
      const baseUrl = await getBaseUrl(server);

      // O serviço só resolve chave do catálogo pela linha GLOBAL (`findByKeyForTenant`): todo papel que esta suíte
      // PEDE pela rota nasce aqui, sem depender de seed nem do que outra suíte tenha deixado.
      for (const key of PAPEIS_PEDIDOS) {
        const role = await ensureSharedGlobalRole(admin, { key, name: `Papel ${key}`, scope: "system" });
        if (role.created) globalRoleIds.push(role.id);
      }

      const permissionId = async (key: string): Promise<string> => {
        await admin.permission.createMany({ data: [{ key, description: `Permissão ${key}` }], skipDuplicates: true });
        return (await admin.permission.findUniqueOrThrow({ where: { key }, select: { id: true } })).id;
      };

      const patio = async (label: string) => {
        const k = next();
        const org = await createOrgWithUser(admin, {
          name: `Pátio ${label} ${k}`,
          slug: `hier-b2-${label}-${k}`,
          email: `base-${k}@example.test`,
          password: "Senha-Hier-B2-123!",
          roleKey: "viewer",
        });
        tenantIds.push(org.tenantId);
        return org;
      };

      // Os dois pátios no mesmo grupo, com o login da origem ligado a uma identidade: é o que o "dar acesso" procura.
      const mesmoGrupo = async (destinoId: string, origem: { tenantId: string; userId: string }): Promise<void> => {
        const identity = await admin.authIdentity.create({ data: { id: randomUUID() } });
        await admin.authIdentityLink.create({
          data: { identity_id: identity.id, tenant_id: origem.tenantId, user_id: origem.userId, attached_via: "backfill" },
        });
        const group = await admin.economicGroup.create({ data: { name: `Grupo B2 ${next()}` } });
        groupIds.push(group.id);
        for (const tenantId of [destinoId, origem.tenantId]) {
          await admin.economicGroupMember.create({
            data: { tenant_id: tenantId, group_id: group.id, valid_from: new Date("2026-01-01T00:00:00Z"), valid_to: null },
          });
        }
      };

      // Papel do PÁTIO: só para o vínculo montado pela suíte (as permissões do ator ficam presas a este pátio).
      const papelDoPatio = async (tenantId: string, key: string): Promise<string> =>
        (
          (await admin.role.findFirst({ where: { tenant_id: tenantId, key }, select: { id: true } })) ??
          (await admin.role.create({ data: { tenant_id: tenantId, key, name: `Papel ${key}`, scope: "tenant" }, select: { id: true } }))
        ).id;

      const pessoa = async (tenantId: string, roles: readonly string[]) => {
        const user = await admin.user.create({
          data: { tenant_id: tenantId, name: roles.join("+"), email: `p-${next()}@example.test`, status: "active" },
        });
        for (const key of roles) {
          await admin.userRoleAssignment.create({
            data: { tenant_id: tenantId, user_id: user.id, role_id: await papelDoPatio(tenantId, key) },
          });
        }
        return user;
      };

      // `concessao`: `users.manage` por concessão individual. `perfil`: pelas linhas do próprio papel, com a tela.
      const atorCom = async (tenantId: string, roles: readonly string[], origem: "concessao" | "perfil") => {
        const user = await pessoa(tenantId, roles);
        await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
        if (origem === "concessao") {
          await admin.userPermissionGrant.create({
            data: {
              tenant_id: tenantId,
              user_id: user.id,
              permission_id: await permissionId("users.manage"),
              effect: "allow",
              expires_at: new Date(Date.now() + 3_600_000),
              reason: "concessão individual do teste B2",
              created_by: user.id,
              updated_by: user.id,
            },
          });
        } else {
          for (const key of ["users.manage", "screen:tenant.usersWeb"]) {
            await admin.rolePermission.create({
              data: { role_id: await papelDoPatio(tenantId, roles.at(-1)!), permission_id: await permissionId(key) },
            });
          }
        }
        const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: user.email, roles: [...roles] });
        return { id: user.id, headers: { authorization: `Bearer ${token}`, "x-screen-path": "/users" } };
      };

      const chamar = async (method: string, path: string, headers: Record<string, string>, body: unknown) => {
        const fora = ((body as { roles?: string[] }).roles ?? []).filter((role) => !PAPEIS_PEDIDOS.includes(role));
        assert.deepEqual(fora, [], "todo papel pedido pela rota está em PAPEIS_PEDIDOS");
        const response = await fetch(`${baseUrl}/api/v1/users${path}`, {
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
        credenciais: await admin.localAuthCredential.count({ where: { tenant_id: tenantId } }),
        vinculos: await admin.authIdentityLink.count({ where: { tenant_id: tenantId } }),
        criacoes: await admin.userCreationLog.count({ where: { tenant_id: tenantId } }),
        auditorias: await admin.auditLog.count({ where: { tenant_id: tenantId, action: { startsWith: "user." } } }),
      });

      const recusa = async (
        rotulo: string,
        patios: readonly string[],
        pedir: () => ReturnType<typeof chamar>,
        mensagem: string = MENSAGEM,
      ): Promise<void> => {
        const antes = await Promise.all(patios.map(foto));
        const response = await pedir();
        assert.equal(response.status, 403, `${rotulo}: ${JSON.stringify(response.body)}`);
        assert.equal(response.body.error?.reason, "role_not_assignable", rotulo);
        assert.equal(response.body.error?.message, mensagem, rotulo);
        assert.deepEqual(await Promise.all(patios.map(foto)), antes, `${rotulo}: banco intacto`);
      };

      // B-HIER-SUPERIOR (D-DONO-2212-RODADA-9 item 2): a recusa por posição do alvo, com o banco intacto.
      const recusaPosicao = async (
        rotulo: string,
        patios: readonly string[],
        pedir: () => ReturnType<typeof chamar>,
      ): Promise<void> => {
        const antes = await Promise.all(patios.map(foto));
        const response = await pedir();
        assert.equal(response.status, 403, `${rotulo}: ${JSON.stringify(response.body)}`);
        assert.equal(response.body.error?.reason, "target_not_manageable", rotulo);
        assert.deepEqual(await Promise.all(patios.map(foto)), antes, `${rotulo}: banco intacto`);
      };

      await t.test("TC-06 finance com concessao pela rota: edicao e criacao recusadas com o banco intacto", async () => {
        const { tenantId } = await patio("x");
        const actor = await atorCom(tenantId, ["finance"], "concessao");
        const outro = await pessoa(tenantId, ["viewer"]);

        for (const pedido of ["manager", "legacy_unit_manager", "legacy_complement_manage_users", "auditor"]) {
          await recusa(
            `para si: ${pedido}`,
            [tenantId],
            () => chamar("PATCH", `/${actor.id}`, actor.headers, { roles: ["finance", pedido] }),
            MENSAGEM_SEM_POSICAO,
          );
        }
        for (const pedido of ["manager", "finance", "legacy_unit_manager", "legacy_complement_manage_users", "auditor"]) {
          await recusa(
            `para outro: ${pedido}`,
            [tenantId],
            () => chamar("PATCH", `/${outro.id}`, actor.headers, { roles: ["viewer", pedido] }),
            MENSAGEM_SEM_POSICAO,
          );
          await recusa(
            `criação: ${pedido}`,
            [tenantId],
            () => chamar("POST", "", actor.headers, { name: "Novo", cpf: cpfDeTeste(), email: `n-${next()}@example.test`, roles: [pedido] }),
            MENSAGEM_SEM_POSICAO,
          );
        }

        const gestor = await pessoa(tenantId, ["manager"]);
        await recusaPosicao("renomear quem está acima", [tenantId], () =>
          chamar("PATCH", `/${gestor.id}`, actor.headers, { name: "Gestor Renomeado", roles: ["manager"] }),
        );
        const renomeado = await chamar("PATCH", `/${outro.id}`, actor.headers, { name: "Consulta Renomeada", roles: ["viewer"], expected_roles: ["viewer"] });
        assert.equal(renomeado.status, 200, "manter o perfil trocando o nome de quem está abaixo");
        assert.deepEqual(await papeisDe(tenantId, outro.id), ["viewer"]);
      });

      await t.test("TC-06 dar acesso pela rota: so o gestor de unidade; os demais recusados, nada criado nos dois patios", async () => {
        const x = await patio("destino");
        const y = await patio("origem");
        await mesmoGrupo(x.tenantId, y);
        const pedido = { name: "Pessoa do grupo", cpf: cpfDeTeste(), email: y.email };

        for (const roles of [["support"], ["field_technician"], ["operator"]]) {
          const actor = await atorCom(x.tenantId, roles, "concessao");
          await recusa(
            `dar acesso: ${roles[0]}`,
            [x.tenantId, y.tenantId],
            () => chamar("POST", "/access-grants", actor.headers, pedido),
            MENSAGEM_SEM_POSICAO,
          );
        }
        const complemento = await atorCom(x.tenantId, ["legacy_yard_operator", "legacy_complement_manage_users"], "perfil");
        await recusa(
          "dar acesso: operador de pátio + gestão de usuários",
          [x.tenantId, y.tenantId],
          () => chamar("POST", "/access-grants", complemento.headers, pedido),
          MENSAGEM_SEM_POSICAO,
        );

        const gestor = await atorCom(x.tenantId, ["legacy_unit_manager"], "perfil");
        const concedido = await chamar("POST", "/access-grants", gestor.headers, {
          ...pedido,
          scopes: [{ scope_type: "ORGANIZATION" }],
        });
        assert.equal(concedido.status, 201, JSON.stringify(concedido.body));
        assert.deepEqual(await papeisDe(x.tenantId, concedido.body.data.user.id), ["field_technician"]);
      });

      await t.test("TC-07 gestor de unidade da perfil abaixo do dele e nunca o que cuida de acessos", async () => {
        for (const gestorRole of ["legacy_unit_manager", "legacy_unit_authority_manager"]) {
          const { tenantId } = await patio("gestor");
          const gestor = await atorCom(tenantId, [gestorRole], "perfil");
          const outro = await pessoa(tenantId, ["viewer"]);
          const recusados = ["manager", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_manage_users"];

          for (const pedido of recusados) {
            await recusa(`${gestorRole} promove a ${pedido}`, [tenantId], () =>
              chamar("PATCH", `/${outro.id}`, gestor.headers, { roles: ["viewer", pedido] }),
            );
            await recusa(`${gestorRole} cria ${pedido}`, [tenantId], () =>
              chamar("POST", "", gestor.headers, { name: "Novo", cpf: cpfDeTeste(), email: `n-${next()}@example.test`, roles: [pedido] }),
            );
          }

          const editado = await chamar("PATCH", `/${outro.id}`, gestor.headers, { roles: ["legacy_yard_operator"], expected_roles: ["viewer"] });
          assert.equal(editado.status, 200, JSON.stringify(editado.body));
          assert.deepEqual(await papeisDe(tenantId, outro.id), ["legacy_yard_operator"]);

          const criado = await chamar("POST", "", gestor.headers, {
            cpf: cpfDeTeste(), name: "Operador novo",
            email: `op-${next()}@example.test`,
            roles: ["legacy_yard_operator"],
            scopes: [{ scope_type: "ORGANIZATION" }],
          });
          assert.equal(criado.status, 201, JSON.stringify(criado.body));
        }
      });

      await t.test("TC-07b operador de patio com o complemento Gestao de usuarios deixa de criar e de promover", async () => {
        const { tenantId } = await patio("complemento");
        const actor = await atorCom(tenantId, ["legacy_yard_operator", "legacy_complement_manage_users"], "perfil");
        const outro = await pessoa(tenantId, ["viewer"]);

        await recusa(
          "complemento cria",
          [tenantId],
          () => chamar("POST", "", actor.headers, { name: "Novo", cpf: cpfDeTeste(), email: `n-${next()}@example.test`, roles: ["legacy_consultation"] }),
          MENSAGEM_SEM_POSICAO,
        );
        await recusa(
          "complemento promove",
          [tenantId],
          () => chamar("PATCH", `/${outro.id}`, actor.headers, { roles: ["viewer", "legacy_consultation"] }),
          MENSAGEM_SEM_POSICAO,
        );
        assert.deepEqual(
          await papeisDe(tenantId, actor.id),
          ["legacy_complement_manage_users", "legacy_yard_operator"],
          "quem já tem o perfil não o perde",
        );
      });

      await t.test("TD-04 gestor de unidade com outro perfil somado cria, promove e da acesso pela rota", async () => {
        for (const papeis of [
          ["legacy_yard_operator", "legacy_unit_manager"],
          ["legacy_unit_manager", "legacy_complement_manage_users"],
        ]) {
          const caso = papeis.join("+");
          const x = await patio("soma");
          const y = await patio("soma-origem");
          await mesmoGrupo(x.tenantId, y);
          const actor = await atorCom(x.tenantId, papeis, "perfil");
          const outro = await pessoa(x.tenantId, ["viewer"]);

          const criado = await chamar("POST", "", actor.headers, {
            cpf: cpfDeTeste(), name: "Consulta",
            email: `c-${next()}@example.test`,
            roles: ["legacy_consultation"],
            scopes: [{ scope_type: "ORGANIZATION" }],
          });
          assert.equal(criado.status, 201, `${caso}: ${JSON.stringify(criado.body)}`);

          const promovido = await chamar("PATCH", `/${outro.id}`, actor.headers, { roles: ["viewer", "legacy_yard_operator"], expected_roles: ["viewer"] });
          assert.equal(promovido.status, 200, `${caso}: ${JSON.stringify(promovido.body)}`);
          assert.deepEqual(await papeisDe(x.tenantId, outro.id), ["legacy_yard_operator", "viewer"]);

          const concedido = await chamar("POST", "/access-grants", actor.headers, {
            cpf: cpfDeTeste(), name: "Pessoa do grupo",
            email: y.email,
            scopes: [{ scope_type: "ORGANIZATION" }],
          });
          assert.equal(concedido.status, 201, `${caso}: ${JSON.stringify(concedido.body)}`);
          assert.deepEqual(await papeisDe(x.tenantId, concedido.body.data.user.id), ["field_technician"]);

          for (const pedido of ["manager", "legacy_complement_manage_users"]) {
            await recusa(`${caso} cria ${pedido}`, [x.tenantId, y.tenantId], () =>
              chamar("POST", "", actor.headers, { name: "Novo", cpf: cpfDeTeste(), email: `n-${next()}@example.test`, roles: [pedido] }),
            );
          }

          // Por último: trocar os próprios perfis encerra as sessões da pessoa.
          const paraSi = await chamar("PATCH", `/${actor.id}`, actor.headers, { roles: [...papeis, "legacy_finance"], expected_roles: [...papeis] });
          assert.equal(paraSi.status, 200, `${caso}: ${JSON.stringify(paraSi.body)}`);
          assert.deepEqual(await papeisDe(x.tenantId, actor.id), [...papeis, "legacy_finance"].sort());
        }
      });

      await t.test("TD-05 concessao individual nao da perfil pela rota, com o banco intacto, e ainda edita o nome de quem esta abaixo", async () => {
        for (const papeis of [
          ["finance"],
          ["operator"],
          ["manager"],
          ["support"],
          ["legacy_yard_operator", "legacy_complement_manage_users"],
        ]) {
          const caso = papeis.join("+");
          const x = await patio("concessao");
          const y = await patio("concessao-origem");
          await mesmoGrupo(x.tenantId, y);
          const actor = await atorCom(x.tenantId, papeis, "concessao");
          if (papeis.length > 1) {
            await admin.rolePermission.create({
              data: {
                role_id: await papelDoPatio(x.tenantId, papeis[0]!),
                permission_id: await permissionId("screen:tenant.usersWeb"),
              },
            });
          }
          const outro = await pessoa(x.tenantId, ["viewer"]);
          const patios = [x.tenantId, y.tenantId];

          await recusa(
            `${caso} cria`,
            patios,
            () => chamar("POST", "", actor.headers, { name: "Novo", cpf: cpfDeTeste(), email: `n-${next()}@example.test`, roles: ["support"] }),
            MENSAGEM_SEM_POSICAO,
          );
          await recusa(
            `${caso} acrescenta`,
            patios,
            () => chamar("PATCH", `/${outro.id}`, actor.headers, { roles: ["viewer", "support"] }),
            MENSAGEM_SEM_POSICAO,
          );
          await recusa(
            `${caso} dá acesso`,
            patios,
            () => chamar("POST", "/access-grants", actor.headers, { name: "Pessoa do grupo", cpf: cpfDeTeste(), email: y.email }),
            MENSAGEM_SEM_POSICAO,
          );

          const renomear = () => chamar("PATCH", `/${outro.id}`, actor.headers, { name: "Outro Nome", roles: ["viewer"], expected_roles: ["viewer"] });
          // "support" é o único da lista abaixo de "viewer" (B-HIER-SUPERIOR).
          if (caso === "support") {
            await recusaPosicao(`${caso} renomeia`, patios, renomear);
            continue;
          }
          const renomeado = await renomear();
          assert.equal(renomeado.status, 200, `${caso}: ${JSON.stringify(renomeado.body)}`);
          assert.deepEqual(await papeisDe(x.tenantId, outro.id), ["viewer"]);
        }
      });
    } finally {
      if (server) await closeServer(server);
      if (tenantIds.length > 0) {
        await admin.userPermissionGrant.deleteMany({ where: { tenant_id: { in: tenantIds } } });
        await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: tenantIds } } });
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
