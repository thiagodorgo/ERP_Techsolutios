import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.DATABASE_URL ??= "postgresql://x:x@localhost:5432/x";

// B-USUARIO-CONVITE-EMAIL (d1convitealcance-2712) — a lista de usuários diz a verdade sobre a proteção do gestor de
// grupo: quem a MESMA regra da recusa (assertNotLiveGroupManager) recusaria com 403 target_not_manageable não recebe
// ações (manageable=false); o próprio e quem pode geri-lo (papel de plataforma) seguem com true. Em memória, com dublê
// de tx no padrão de tests/n9-sessaogestor.test.ts; a leitura em lote (listProtectedGroupManagerIds) é a mesma regra
// reaproveitada, não uma cópia: o segundo teste compara alvo a alvo com a recusa do ato.

type Pessoa = { readonly id: string; readonly name: string };

async function cenario() {
  const [
    { default: express },
    { createUsersRouter },
    { resolvePermissionsForRoles },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    guard,
  ] = await Promise.all([
    import("express"),
    import("../src/modules/core-saas/routes/users.routes.js"),
    import("../src/modules/core-saas/permissions/catalog.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/core-saas/services/group-manager-guard.js"),
  ]);

  const registro = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registro.createTenant({ name: "Organização" });
  const pessoa = (nome: string, papel: "tenant_admin" | "manager" | "operator"): Pessoa =>
    registro.createUser({ tenantId, name: nome, email: `${nome}@example.test`, roles: [papel] }) as unknown as Pessoa;
  const [admin, gestor, comum, exGestor, outroGrupo] = [
    pessoa("admin", "tenant_admin"),
    pessoa("gestor", "manager"),
    pessoa("comum", "operator"),
    pessoa("ex-gestor", "operator"),
    pessoa("gestor-de-outro-grupo", "operator"),
  ];
  const todos = [admin, gestor, comum, exGestor, outroGrupo];

  // O dublê do banco vivo: a organização tem um grupo vigente e um vínculo vencido; o gestor tem marca viva no grupo
  // vigente; o ex-gestor só tem marca revogada; o outro só tem marca no grupo vencido. Como o Postgres com RLS, a
  // organização alheia não vê linha nenhuma.
  const grupoVigente = randomUUID();
  const grupoVencido = randomUUID();
  const identidade = new Map(todos.map((p) => [p.id, randomUUID()]));
  const marcas = [
    { identityId: identidade.get(gestor.id), groupId: grupoVigente, revoked: false },
    { identityId: identidade.get(exGestor.id), groupId: grupoVigente, revoked: true },
    { identityId: identidade.get(outroGrupo.id), groupId: grupoVencido, revoked: false },
  ];
  const vinculos = [
    { tenantId, groupId: grupoVigente, validFrom: "2000-01-01", validTo: null, deleted: false },
    { tenantId, groupId: grupoVencido, validFrom: "2000-01-01", validTo: "2001-01-01", deleted: false },
  ];
  const contas = { vinculos: 0, identidades: 0, marcas: 0 };
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      if (sql.includes("FROM economic_group_members")) {
        contas.vinculos++;
        return values[0] === tenantId ? vinculos : [];
      }
      if (sql.includes("current_setting")) return [{ tenantId, identityId: null }];
      if (sql.includes("FROM auth_identity_links")) {
        contas.identidades++;
        const identityId = identidade.get(String(values[1]));
        return identityId === undefined ? [] : [{ identity_id: identityId }];
      }
      if (sql.includes("FROM economic_group_managers")) {
        contas.marcas++;
        return marcas
          .filter((marca) => marca.identityId === values[0] && marca.groupId === values[1] && !marca.revoked)
          .map((marca) => ({ identityId: marca.identityId }));
      }
      throw new Error(`consulta não modelada no dublê: ${sql}`);
    },
  };

  const atorJwt = (userId: string, roles: readonly string[]) =>
    ({ userId, tenantId, email: `${userId}@example.test`, roles, authType: "jwt" }) as never;

  return {
    express,
    createUsersRouter,
    resolvePermissionsForRoles,
    guard,
    tx: tx as never,
    contas,
    adaptador: new MemoryCoreSaasAdapter(registro as never) as never,
    atorJwt,
    tenantId,
    admin,
    gestor,
    comum,
    exGestor,
    outroGrupo,
    todos,
  };
}

type Linha = { readonly id: string; readonly name: string; readonly manageable: boolean };
const flagDe = (data: readonly Linha[], id: string): boolean | undefined => data.find((user) => user.id === id)?.manageable;

test("a lista marca o gestor protegido como não gerenciável e lê a proteção em lote", async () => {
  const c = await cenario();
  const chamadas: Array<{ viewer: { userId?: string; tenantId?: string }; ids: readonly string[] }> = [];
  // O dublê do resolvedor da rota chama a leitura em lote DE VERDADE sobre o tx falso: o teste exercita a função nova,
  // não uma reimplementação dela.
  let resolverAtual = async (viewer: never, ids: readonly string[]): Promise<Set<string>> => {
    chamadas.push({ viewer: viewer as { userId?: string; tenantId?: string }, ids });
    return (c.guard as { listProtectedGroupManagerIds: (tx: never, viewer: never, ids: readonly string[]) => Promise<Set<string>> })
      .listProtectedGroupManagerIds(c.tx, viewer, ids);
  };

  const app = c.express();
  app.use(c.express.json());
  let espectador: { userId: string; roles: string[] } = { userId: c.admin.id, roles: ["tenant_admin"] };
  app.use((req, _res, next) => {
    req.tenantContext = {
      tenantId: c.tenantId,
      userId: espectador.userId,
      roles: espectador.roles as never,
      permissions: c.resolvePermissionsForRoles(espectador.roles as never),
    };
    req.actor = c.atorJwt(espectador.userId, espectador.roles);
    next();
  });
  app.use(
    "/users",
    c.createUsersRouter(c.adaptador, undefined, ((viewer: never, ids: readonly string[]) => resolverAtual(viewer, ids)) as never),
  );
  const servidor: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => servidor.once("listening", resolve));
  const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/users`;
  const lista = async (): Promise<Linha[]> => {
    const resposta = await fetch(base);
    if (resposta.status !== 200) assert.fail(`a lista respondeu ${resposta.status}: ${await resposta.text()}`);
    return ((await resposta.json()) as { data: Linha[] }).data;
  };

  try {
    // Administrador comum (users.manage com alcance de organização inteira): o gestor protegido NÃO vem oferecido.
    const data = await lista();
    assert.equal(flagDe(data, c.gestor.id), false, "gestor de grupo protegido visto por administrador comum: manageable=false");
    assert.equal(flagDe(data, c.comum.id), true, "usuário comum segue gerenciável");
    assert.equal(flagDe(data, c.exGestor.id), true, "marca revogada não protege");
    assert.equal(flagDe(data, c.outroGrupo.id), true, "marca de grupo vencido não protege");
    assert.equal(flagDe(data, c.admin.id), true, "a própria pessoa nunca é protegida de si");

    // Leitura em lote: UMA leitura da associação por página; por alvo, só identidade+marca; si mesmo nem é consultado.
    assert.equal(chamadas.length, 1, "a lista consulta a proteção uma vez");
    assert.deepEqual(
      [...chamadas[0]!.ids].sort(),
      c.todos.map((p) => p.id).sort(),
      "o resolvedor recebe exatamente os ids gerenciáveis pelo alcance (a página)",
    );
    assert.equal(chamadas[0]!.viewer.userId, c.admin.id);
    assert.equal(chamadas[0]!.viewer.tenantId, c.tenantId);
    assert.equal(c.contas.vinculos, 1, "uma leitura da associação vigente, não uma por usuário");
    assert.equal(c.contas.identidades, 4, "identidade só dos alvos que não são o próprio");
    assert.equal(c.contas.marcas, 4, "marca só dos alvos que não são o próprio");

    // O próprio gestor protegido, vendo a lista, segue gerenciável para si mesmo.
    c.contas.vinculos = 0;
    c.contas.identidades = 0;
    c.contas.marcas = 0;
    espectador = { userId: c.gestor.id, roles: ["manager"] };
    assert.equal(flagDe(await lista(), c.gestor.id), true, "visto pelo próprio vem true");

    // Quem pode geri-lo (papel de plataforma) vê a ação oferecida: a proteção não se aplica a ele.
    espectador = { userId: c.admin.id, roles: ["platform_admin"] };
    assert.equal(flagDe(await lista(), c.gestor.id), true, "visto por quem pode geri-lo (plataforma) vem true");

    // Falha na leitura = botão não oferecido (emenda do orquestrador 27/12): fecha para a página inteira.
    resolverAtual = async () => {
      throw new Error("banco fora do ar");
    };
    const comFalha = await lista();
    assert.deepEqual(
      comFalha.map((user) => user.manageable),
      comFalha.map(() => false),
      "com a leitura quebrada, ninguém vem oferecido",
    );
  } finally {
    await new Promise<void>((resolve) => servidor.close(() => resolve()));
  }
});

test("a leitura em lote é a MESMA regra da recusa do ato, alvo a alvo", async () => {
  const c = await cenario();
  const guard = c.guard as {
    listProtectedGroupManagerIds: (tx: never, viewer: never, ids: readonly string[]) => Promise<Set<string>>;
    assertNotLiveGroupManager: (tx: never, writer: never) => Promise<void>;
  };
  const espectador = { userId: c.admin.id, roles: ["tenant_admin"] as readonly string[] };
  const viewer = {
    tenantId: c.tenantId,
    userId: c.admin.id,
    roles: espectador.roles,
    permissions: [],
    authenticatedActor: c.atorJwt(c.admin.id, espectador.roles),
  };
  const todos = c.todos.map((p) => p.id);
  const lote = await guard.listProtectedGroupManagerIds(c.tx, viewer, todos);
  for (const alvo of todos) {
    const recusado = await guard.assertNotLiveGroupManager(c.tx, { ...viewer, actor: viewer.authenticatedActor, actorUserId: viewer.userId, actorRoles: viewer.roles, targetUserId: alvo }).then(
      () => false,
      (erro) => {
        assert.equal((erro as { reason?: string }).reason, "target_not_manageable", String(erro));
        return true;
      },
    );
    assert.equal(lote.has(alvo), recusado, `a lista diz a verdade sobre ${alvo}: lote=${lote.has(alvo)} recusa=${recusado}`);
  }
  assert.deepEqual([...lote], [c.gestor.id], "só o gestor com marca viva no grupo vigente é protegido");
});
