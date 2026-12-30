import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.JWT_SECRET ||= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ||= "15m";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import {
  assegurarPapeisGlobais,
  desmontarPlatOrgReal,
  montarPlatOrgReal,
  type PlatOrgRealHarness,
} from "./helpers/plat-org-real.js";

// B-SEG-ADMIN-ESCOPO — o primeiro administrador da organização nasce com alcance na organização inteira. O app roda com
// o papel efêmero NOSUPERUSER NOBYPASSRLS; `h.admin` só monta e confere. Nada depende do seed: o papel global nasce por
// `assegurarPapeisGlobais` e as permissões do ator entram por concessão individual.

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-SEG-ADMIN-ESCOPO db exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte.",
  });
} else {
  let harnessPromise: Promise<PlatOrgRealHarness> | undefined;
  const harness = () =>
    (harnessPromise ??= montarPlatOrgReal(connectionString).then(async (h) => {
      await h.admin.tenant.upsert({
        where: { slug: "platform" },
        create: { slug: "platform", name: "Plataforma" },
        update: {},
      });
      await assegurarPapeisGlobais(h, ["tenant_admin", "operator"]);
      return h;
    }));

  after(async () => {
    const h = await harnessPromise?.catch(() => undefined);
    if (h) await desmontarPlatOrgReal(h);
  });

  const sufixo = () => randomUUID().slice(0, 12);

  async function criarOrganizacao(h: PlatOrgRealHarness, tag: string): Promise<string> {
    const s = sufixo();
    const response = await requestJson(h.baseUrl, "/api/v1/platform/tenants", {
      method: "POST",
      headers: h.platformHeaders,
      body: {
        name: `Filial ${tag} ${s}`,
        group: { name: `Grupo ${tag} ${s}` },
        admin: { name: `Admin ${tag}`, email: `adm-${tag}-${s}@example.com`.toLowerCase() },
      },
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const data = response.body.data as { organization: { id: string }; provisioning: { admin: { status: string } } };
    h.tenantIds.push(data.organization.id);
    assert.equal(data.provisioning.admin.status, "done", JSON.stringify(data.provisioning));
    return data.organization.id;
  }

  // Fixtures legadas para exercitar o primeiro admin avulso em uma organização já cadastrada.
  async function semearOrganizacaoSemAdmin(h: PlatOrgRealHarness, tag: string): Promise<string> {
    const s = sufixo();
    const { id } = await h.admin.tenant.create({
      data: { slug: `admin-escopo-${tag.toLowerCase()}-${s}`, name: `Filial ${tag} ${s}` },
    });
    h.tenantIds.push(id);
    return id;
  }

  async function criarAdminPeloConsole(h: PlatOrgRealHarness, tenantId: string, escolha = true): Promise<string> {
    const response = await requestJson(h.baseUrl, `/api/v1/platform/tenants/${tenantId}/admin-user`, {
      method: "POST",
      headers: h.platformHeaders,
      body: { name: "Admin do console", email: `console-${sufixo()}@example.com`, ...(escolha ? { accessScope: "ORGANIZATION" } : {}) },
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return (response.body.data as { user: { id: string } }).user.id;
  }

  const linhas = (h: PlatOrgRealHarness, tenantId: string) =>
    h.admin.userAccessScope.findMany({
      where: { tenant_id: tenantId },
      select: {
        user_id: true, scope_type: true, branch_id: true, yard_id: true, team_id: true,
        jurisdiction_profile_id: true, created_by: true, updated_by: true,
      },
    });

  const organizacaoInteira = (userId: string) => ({
    user_id: userId, scope_type: "ORGANIZATION", branch_id: null, yard_id: null, team_id: null,
    jurisdiction_profile_id: null, created_by: userId, updated_by: userId,
  });

  /** O administrador entra em uso: senha provisória já trocada e as permissões da ação (banco sem seed). */
  async function prepararAdministrador(h: PlatOrgRealHarness, tenantId: string, userId: string) {
    await h.admin.localAuthCredential.updateMany({
      where: { tenant_id: tenantId, user_id: userId },
      data: { must_change_password: false },
    });
    for (const key of ["users.manage", "users.read", "yard:read"]) {
      const permission = await h.admin.permission.upsert({
        where: { key }, update: {}, create: { key, description: `Permissão ${key}` }, select: { id: true },
      });
      await h.admin.userPermissionGrant.create({
        data: {
          tenant_id: tenantId, user_id: userId, permission_id: permission.id, effect: "allow",
          starts_at: new Date(Date.now() - 60_000), expires_at: new Date(Date.now() + 3_600_000),
          reason: "fixture B-SEG-ADMIN-ESCOPO", created_by: userId, updated_by: userId,
        },
      });
    }
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const user = await h.admin.user.findUniqueOrThrow({ where: { id: userId } });
    return {
      authorization: `Bearer ${await signAccessToken({
        user_id: userId, tenant_id: tenantId, email: user.email, roles: ["tenant_admin"],
      })}`,
    };
  }

  async function criarOperador(h: PlatOrgRealHarness, tenantId: string): Promise<string> {
    const user = await h.admin.user.create({
      data: { tenant_id: tenantId, name: "Operador", email: `operador-${sufixo()}@example.com`, status: "active" },
    });
    return user.id;
  }

  async function novoStore(client: PrismaClient) {
    const { PrismaCoreSaasStore } = await import("../src/modules/core-saas/store/prisma-core-saas.store.js");
    return new PrismaCoreSaasStore(client);
  }

  test("B-SEG-ADMIN-ESCOPO T-01: o primeiro administrador nasce com a organização inteira, nos dois caminhos", async () => {
    const h = await harness();

    const orgCriada = await criarOrganizacao(h, "T01A");
    const { id: adminCriado } = await h.admin.user.findFirstOrThrow({ where: { tenant_id: orgCriada } });
    const orgSemAdmin = await semearOrganizacaoSemAdmin(h, "T01B");
    const adminAvulso = await criarAdminPeloConsole(h, orgSemAdmin);

    for (const [tenantId, adminId] of [[orgCriada, adminCriado], [orgSemAdmin, adminAvulso]] as const) {
      assert.deepEqual(await linhas(h, tenantId), [organizacaoInteira(adminId)]);

      const auditoria = await h.admin.auditLog.findFirstOrThrow({
        where: { tenant_id: tenantId, action: "user.created", entity_id: adminId },
      });
      const metadata = auditoria.metadata as Record<string, unknown>;
      assert.equal(metadata.accessScope, "ORGANIZATION");
      assert.equal(metadata.platformActorUserId, h.actor.userId, "a auditoria diz quem, na plataforma, criou");

      const headers = await prepararAdministrador(h, tenantId, adminId);
      const path = `/api/v1/users/${await criarOperador(h, tenantId)}/access-scope`;
      const gravado = await requestJson(h.baseUrl, path, {
        method: "PUT", headers, body: { expected_scopes: [], scopes: [{ scope_type: "ORGANIZATION" }] },
      });
      assert.equal(gravado.status, 200, JSON.stringify(gravado.body));
      const lido = await requestJson(h.baseUrl, path, { headers });
      assert.equal(lido.status, 200, JSON.stringify(lido.body));
      assert.deepEqual((lido.body.data as { scopes: unknown }).scopes, [{ scopeType: "ORGANIZATION", resourceId: null }]);
    }

    // A gravação do escopo falha: não sobra usuário, papel nem credencial.
    const orgFalha = await semearOrganizacaoSemAdmin(h, "T01C");
    let tentativas = 0;
    const store = await novoStore(comEscopoQuebrado(h.client, () => { tentativas += 1; }));
    await assert.rejects(
      store.createUser(
        {
          tenantId: orgFalha, name: "Admin que falha", email: `falha-${sufixo()}@example.com`,
          roles: ["tenant_admin"], firstManagerScope: "organization",
        },
        { passwordHash: "hash-de-teste", passwordAlgorithm: "scrypt" },
      ),
      /escopo_indisponivel/,
    );
    assert.equal(tentativas, 1, "a falha veio da gravação do escopo");
    const where = { tenant_id: orgFalha };
    assert.deepEqual(
      await Promise.all([
        h.admin.user.count({ where }),
        h.admin.userRoleAssignment.count({ where }),
        h.admin.localAuthCredential.count({ where }),
        h.admin.userAccessScope.count({ where }),
      ]),
      [0, 0, 0, 0],
    );
  });

  test("J1-1 Prisma: leitura anterior não substitui vínculos nem perfis publicados depois", async () => {
    const h = await harness();
    const tenantId = await criarOrganizacao(h, "J11");
    const { id: adminId } = await h.admin.user.findFirstOrThrow({ where: { tenant_id: tenantId } });
    const adminHeaders = await prepararAdministrador(h, tenantId, adminId);
    const targetId = await criarOperador(h, tenantId);
    const path = `/api/v1/users/${targetId}`;
    const scopePath = path + "/access-scope";
    const request = (route: string, method = "GET", body?: Record<string, unknown>) =>
      requestJson(h.baseUrl, route, { headers: adminHeaders, method, body });

    const [branch, authority] = await Promise.all([
      h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial de teste", code: "J11" } }),
      h.admin.jurisdictionProfile.create({ data: { tenant_id: tenantId, name: "Órgão de teste", scope: "MUNICIPAL" } }),
    ]);
    const yard = await h.admin.yard.create({
      data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio de teste", address: "Endereço de teste" },
    });
    const added = [
      { scopeType: "AUTHORITY", resourceId: authority.id },
      { scopeType: "BRANCH", resourceId: branch.id },
      { scopeType: "YARD", resourceId: yard.id },
    ];
    const base = await request(scopePath);
    assert.equal(base.status, 200, JSON.stringify(base.body));
    const original = (base.body.data as { scopes: unknown }).scopes;
    const first = await request(scopePath, "PUT", { scopes: added, expected_scopes: original });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const stale = await request(scopePath, "PUT", { scopes: [], expected_scopes: original });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal((stale.body.error as { reason: string }).reason, "user_access_scope_stale");
    assert.equal((await request(scopePath, "PUT", { scopes: [] })).status, 428);
    const currentScopes = (await request(scopePath)).body.data as { scopes: typeof added };
    assert.deepEqual(new Set(currentScopes.scopes.map((scope) => JSON.stringify(scope))), new Set(added.map((scope) => JSON.stringify(scope))));

    const before = await request(path);
    assert.equal(before.status, 200, JSON.stringify(before.body));
    const profile = before.body.data as { roles: string[]; name: string };
    const assigned = await request(path, "PATCH", { roles: ["operator"], expected_roles: profile.roles });
    assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
    const rejected = await request(path, "PATCH", {
      roles: ["operator"], expected_roles: profile.roles, name: "Nome do rascunho",
    });
    assert.equal(rejected.status, 409, JSON.stringify(rejected.body));
    assert.equal((rejected.body.error as { reason: string }).reason, "user_roles_stale");
    assert.equal((await request(path, "PATCH", { roles: ["operator"] })).status, 428);
    const currentProfile = (await request(path)).body.data as typeof profile;
    assert.deepEqual(currentProfile.roles, ["operator"]);
    assert.equal(currentProfile.name, profile.name);
  });
  test("B-SEG-ADMIN-ESCOPO T-02: só o primeiro, só pelo console, também em corrida", async () => {
    const h = await harness();
    const tenantId = await criarOrganizacao(h, "T02A");
    const { id: primeiro } = await h.admin.user.findFirstOrThrow({ where: { tenant_id: tenantId } });

    const antes = await Promise.all([
      h.admin.user.count({ where: { tenant_id: tenantId } }),
      h.admin.userRoleAssignment.count({ where: { tenant_id: tenantId } }),
      h.admin.localAuthCredential.count({ where: { tenant_id: tenantId } }),
      linhas(h, tenantId),
    ]);
    const recusado = await requestJson(h.baseUrl, `/api/v1/platform/tenants/${tenantId}/admin-user`, {
      method: "POST", headers: h.platformHeaders,
      body: { name: "Sem escolha", email: `sem-escolha-${sufixo()}@example.com` },
    });
    assert.equal(recusado.status, 422, JSON.stringify(recusado.body));
    assert.match(JSON.stringify(recusado.body), /access_scope_required/);
    assert.deepEqual(await Promise.all([
      h.admin.user.count({ where: { tenant_id: tenantId } }),
      h.admin.userRoleAssignment.count({ where: { tenant_id: tenantId } }),
      h.admin.localAuthCredential.count({ where: { tenant_id: tenantId } }),
      linhas(h, tenantId),
    ]), antes);
    const segundo = await criarAdminPeloConsole(h, tenantId, true);
    assert.deepEqual((await linhas(h, tenantId)).sort((a, b) => a.user_id.localeCompare(b.user_id)),
      [organizacaoInteira(primeiro), organizacaoInteira(segundo)].sort((a, b) => a.user_id.localeCompare(b.user_id)));
    const auditoria = await h.admin.auditLog.findFirstOrThrow({
      where: { tenant_id: tenantId, action: "user.created", entity_id: segundo },
    });
    const metadata = auditoria.metadata as Record<string, unknown>;
    assert.equal(metadata.accessScope, "ORGANIZATION");
    assert.equal(metadata.platformActorUserId, h.actor.userId);

    // Pela rota da organização o campo do corpo não grava nada: `firstManagerScope` e `platformActorUserId`
    // seguem ignorados; o alcance que nasce é o do `scopes` (B-USUARIOS-POR-PATIO F2).
    await h.admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
    const headers = await prepararAdministrador(h, tenantId, primeiro);
    const rotaCriados: string[] = [];
    for (const role of ["tenant_admin", "operator"]) {
      const response = await requestJson(h.baseUrl, "/api/v1/users", {
        method: "POST",
        headers,
        body: {
          cpf: role === "tenant_admin" ? "10000000108" : "10000000280",
          name: "Pela rota", email: `rota-${sufixo()}@example.com`, roles: [role],
          scopes: [{ scope_type: "ORGANIZATION" }],
          firstManagerScope: "organization", platformActorUserId: randomUUID(),
        },
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      const { id } = response.body.data as { id: string };
      rotaCriados.push(id);
      const criado = await h.admin.auditLog.findFirstOrThrow({
        where: { tenant_id: tenantId, action: "user.created", entity_id: id },
      });
      assert.equal("platformActorUserId" in (criado.metadata as object), false);
    }
    assert.deepEqual(
      (await linhas(h, tenantId)).slice().sort((a, b) => a.user_id.localeCompare(b.user_id)),
      rotaCriados.map((id) => organizacaoInteira(id)).sort((a, b) => a.user_id.localeCompare(b.user_id)),
      "o alcance gravado veio de `scopes`; `firstManagerScope` segue ignorado",
    );

    // O store recusa o campo para quem não é administrador, antes de gravar.
    const store = await novoStore(h.client);
    const usuarios = await h.admin.user.count({ where: { tenant_id: tenantId } });
    await assert.rejects(
      store.createUser({
        tenantId, name: "Operador", email: `recusa-${sufixo()}@example.com`,
        roles: ["operator"], firstManagerScope: "organization",
      }),
      (error: unknown) => (error as { reason?: string }).reason === "first_manager_scope_requires_admin",
    );
    assert.equal(await h.admin.user.count({ where: { tenant_id: tenantId } }), usuarios);

    // O único com alcance total está inativo: o novo administrador recebe.
    const orgInativo = await criarOrganizacao(h, "T02B");
    const { id: inativo } = await h.admin.user.findFirstOrThrow({ where: { tenant_id: orgInativo } });
    await h.admin.user.update({ where: { id: inativo }, data: { status: "inactive" } });
    const substituto = await criarAdminPeloConsole(h, orgInativo);
    assert.deepEqual(
      (await linhas(h, orgInativo)).map((row) => row.user_id).sort(),
      [inativo, substituto].sort(),
    );

    // Corrida: as duas criações chegam juntas à trava da organização (barreira por pg_stat_activity, sem espera por tempo).
    const orgCorrida = await semearOrganizacaoSemAdmin(h, "T02C");
    let soltar: () => void = () => undefined;
    const segurar = new Promise<void>((resolve) => { soltar = resolve; });
    let travou: () => void = () => undefined;
    const travada = new Promise<void>((resolve) => { travou = resolve; });
    const dono = h.admin.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "tenants" WHERE id = ${orgCorrida}::uuid FOR NO KEY UPDATE`;
      travou();
      await segurar;
    }, { maxWait: 30_000, timeout: 30_000 });
    await travada;

    let terminou = false;
    const criacoes = Promise.allSettled(
      ["a", "b"].map((letra) =>
        store.createUser({
          tenantId: orgCorrida, name: `Corrida ${letra}`, email: `corrida-${letra}-${sufixo()}@example.com`,
          roles: ["tenant_admin"], firstManagerScope: "organization",
        }),
      ),
    ).then((resultado) => { terminou = true; return resultado; });
    let esperando = 0;
    while (esperando < 2 && !terminou) {
      const [row] = await h.admin.$queryRaw<Array<{ esperando: number }>>`
        SELECT count(*)::int AS esperando FROM pg_stat_activity
        WHERE usename = ${h.role.roleName} AND wait_event_type = 'Lock' AND query LIKE '%FOR NO KEY UPDATE%'
      `;
      esperando = row?.esperando ?? 0;
    }
    soltar();
    await dono;
    const resultado = await criacoes;
    assert.deepEqual(resultado.map((item) => item.status), ["fulfilled", "fulfilled"], JSON.stringify(resultado));
    assert.equal(esperando, 2, "as duas criações esperam a trava da organização");
    assert.equal((await linhas(h, orgCorrida)).length, 1, "duas criações ao mesmo tempo gravam uma linha só");
  });

  test("B-SEG-ADMIN-ESCOPO T-03: uma organização não interfere na outra", async () => {
    const h = await harness();
    const [papel] = await h.admin.$queryRaw<Array<{ rolbypassrls: boolean; rolsuper: boolean }>>`
      SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = ${h.role.roleName}
    `;
    assert.deepEqual(papel, { rolbypassrls: false, rolsuper: false });

    const orgA = await criarOrganizacao(h, "T03A");
    const { id: adminA } = await h.admin.user.findFirstOrThrow({ where: { tenant_id: orgA } });
    const orgB = await semearOrganizacaoSemAdmin(h, "T03B");
    const adminB = await criarAdminPeloConsole(h, orgB);
    assert.deepEqual(await linhas(h, orgA), [organizacaoInteira(adminA)]);
    assert.deepEqual(await linhas(h, orgB), [organizacaoInteira(adminB)], "A já ter alguém não tira o alcance de B");

    const { withTenantRls } = await import("../src/database/rls.js");
    const vistasPorB = await withTenantRls(h.client, orgB, (tx) =>
      tx.userAccessScope.findMany({ select: { tenant_id: true, user_id: true } }),
    );
    assert.deepEqual(vistasPorB, [{ tenant_id: orgB, user_id: adminB }], "sob a RLS de B, a linha de A não aparece");

    await h.admin.tenant.updateMany({
      where: { id: { in: [orgA, orgB] } },
      data: { modules: ["dashboard", "patios", "field_operations", "work_orders"] },
    });
    const patio = async (tenantId: string) =>
      (await h.admin.yard.create({
        data: {
          tenant_id: tenantId, branch_id: await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(h.admin, tenantId), name: `Pátio ${sufixo()}`, address: "Rua Teste",
          address_city: "Cidade", address_state: "SP",
        },
      })).id;
    const [patioA, patioB] = [await patio(orgA), await patio(orgB)];
    const operadorB = await criarOperador(h, orgB);
    const ler = (path: string, headers: Record<string, string>) => requestJson(h.baseUrl, `/api/v1${path}`, { headers });

    const headersB = await prepararAdministrador(h, orgB, adminB);
    const inexistente = randomUUID();
    for (const [deA, ausente] of [
      [`/users/${adminA}/access-scope`, `/users/${inexistente}/access-scope`],
      [`/yards/${patioA}`, `/yards/${inexistente}`],
    ] as const) {
      const cruzado = await ler(deA, headersB);
      assert.equal(cruzado.status, 404, JSON.stringify(cruzado.body));
      assert.deepEqual(cruzado.body, (await ler(ausente, headersB)).body, "404 igual ao do que não existe");
    }
    assert.equal((await ler(`/users/${operadorB}/access-scope`, headersB)).status, 200);
    assert.equal((await ler(`/yards/${patioB}`, headersB)).status, 200);

    // O segundo administrador de B já nasce com a linha pelo console; apagá-la simula a conta ANTIGA, que segue gerindo
    // as pessoas da organização: sem alcance gravado, o administrador vale empresa inteira (fallback F6 da emenda
    // D-DONO-2312, mantido até a trava de subida), também na leitura do pátio.
    const segundoB = await criarAdminPeloConsole(h, orgB);
    await h.admin.userAccessScope.deleteMany({ where: { tenant_id: orgB, user_id: segundoB } }); // Simula conta antiga.
    const headersSegundo = await prepararAdministrador(h, orgB, segundoB);
    assert.equal((await ler(`/users/${operadorB}/access-scope`, headersSegundo)).status, 200);
    assert.equal((await ler(`/yards/${patioB}`, headersSegundo)).status, 200);
    assert.equal((await ler(`/yards/${patioA}`, headersSegundo)).status, 404, "pátio de outra organização");
    assert.equal((await ler(`/users/${adminA}/access-scope`, headersSegundo)).status, 404, "pessoa de outra organização");
  });
}

/** Cliente em que só a gravação de `user_access_scopes` falha, dentro da transação do store. */
function comEscopoQuebrado(client: PrismaClient, aoTentar: () => void): PrismaClient {
  const ligado = (alvo: object, valor: unknown) =>
    typeof valor === "function" ? (valor as (...args: unknown[]) => unknown).bind(alvo) : valor;
  return new Proxy(client, {
    get(alvo, prop) {
      const valor = Reflect.get(alvo, prop) as unknown;
      if (prop !== "$transaction") return ligado(alvo, valor);
      return (work: (tx: unknown) => unknown, ...resto: unknown[]) =>
        (valor as (...args: unknown[]) => unknown).call(
          alvo,
          (tx: object) =>
            work(new Proxy(tx, {
              get(txAlvo, txProp) {
                const txValor = Reflect.get(txAlvo, txProp) as unknown;
                if (txProp !== "userAccessScope") return ligado(txAlvo, txValor);
                return new Proxy(txValor as object, {
                  get(modelo, metodo) {
                    if (metodo !== "create") return ligado(modelo, Reflect.get(modelo, metodo));
                    return async () => {
                      aoTentar();
                      throw new Error("escopo_indisponivel");
                    };
                  },
                });
              },
            })),
          ...resto,
        );
    },
  }) as PrismaClient;
}
