import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PLATFORM_ROLES,
  TENANT_ASSIGNABLE_ROLES,
  getRolePermissions,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

// -----------------------------------------------------------------------------------------------
// B-GRAVE-HIERARQUIA-ACESSO, Fatia B2 + EMENDA B2-SOMA (D-DONO-2212-CINCO-NA-RECOMENDACAO item 1;
// D-DONO-2212-SO-ADMIN-E-GESTOR-CRIAM-USUARIO; D-DONO-2212-PERFIS-SOMAM-SEM-BOTAO) — só o administrador, a
// plataforma e o gestor de unidade dão perfil; o gestor, só perfil abaixo do dele e que não cuida de acessos, tenha
// ou não outro perfil somado. Aqui: função pura e caminho MEMÓRIA; na suíte -db, a rota real sobre o Postgres.
// -----------------------------------------------------------------------------------------------

const MENSAGEM = "Você só pode dar perfis abaixo do seu. Peça ao administrador da organização.";
// B-USERS-CONCESSAO-PAINEL — a "Visão da organização" é concessão: ninguém a dá pela lista de perfis, nem o administrador.
const MENSAGEM_VISAO = "A Visão da organização não é um perfil. Use o controle próprio dela na ficha da pessoa.";
const MENSAGEM_SEM_POSICAO = "Só o administrador ou o gestor de unidade pode dar perfis. Peça a um deles.";

// Oráculo do teste, escrito à mão a partir da decisão: 0 = mais alto. Não vem do módulo sob teste.
const DEGRAU: Record<string, number> = {
  tenant_admin: 0,
  manager: 1,
  legacy_unit_manager: 1,
  legacy_unit_authority_manager: 1,
  operator: 2,
  legacy_yard_supervisor: 2,
  finance: 3,
  legacy_finance: 3,
  field_dispatcher: 4,
  legacy_release_operator: 4,
  inventory: 5,
  legacy_yard_operator: 5,
  field_technician: 6,
  technician: 7,
  auditor: 8,
  legacy_management_consultation: 8,
  viewer: 9,
  legacy_consultation: 9,
  support: 10,
  legacy_complement_void_impound: 11,
  legacy_complement_revert_release: 11,
  legacy_complement_issue_fiscal_document: 11,
  legacy_complement_manage_fiscal_documents: 11,
  legacy_complement_read_fiscal_documents: 11,
  legacy_complement_manage_financial_titles: 11,
  legacy_complement_manage_users: 11,
  legacy_complement_notify_presentations: 11,
  legacy_complement_transport_authorizations: 11,
  legacy_complement_management_reports: 11,
  organization_view: 11,
};

const GESTAO_DE_ACESSO = [
  "users.manage",
  "roles.manage",
  "tenant.manage",
  "sessions:revoke",
  "authority_credentials:manage",
  "platform:users:create_admin",
];

const GESTORES_DE_UNIDADE = new Set(["legacy_unit_manager", "legacy_unit_authority_manager"]);

const cuidaDeAcesso = (role: Role): boolean =>
  getRolePermissions(role).some((permission) => GESTAO_DE_ACESSO.includes(permission));

function ator(tenantId: string, userId: string, roles: string[]): AuthenticatedActor {
  return {
    tenantId,
    userId,
    roles: roles as AuthenticatedActor["roles"],
    permissions: ["users.manage"] as AuthenticatedActor["permissions"],
    explicitPermissions: true,
  };
}

function recusaCom(error: unknown, mensagem: string): boolean {
  const candidate = error as { statusCode?: unknown; reason?: unknown; message?: unknown };
  return candidate.statusCode === 403 && candidate.reason === "role_not_assignable" && candidate.message === mensagem;
}

const recusaDePerfil = (error: unknown): boolean => recusaCom(error, MENSAGEM);
const recusaSemPosicao = (error: unknown): boolean => recusaCom(error, MENSAGEM_SEM_POSICAO);

const recusaDePosicao = (error: unknown): boolean =>
  (error as { statusCode?: unknown }).statusCode === 403 && (error as { reason?: unknown }).reason === "target_not_manageable";

// Quem DÁ perfil, pela decisão do dono: administrador e gestor de unidade.
const semPosicao = (role: string): boolean => role !== "tenant_admin" && !GESTORES_DE_UNIDADE.has(role);

function montar(rolesDoAtor: Role[]) {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = service.createTenant({ name: `Org ${rolesDoAtor.join("+")}` });
  const eu = service.createUser({ tenantId: tenant.id, name: "Ator", email: "ator@example.com", roles: rolesDoAtor });
  const outro = service.createUser({ tenantId: tenant.id, name: "Outro", email: "outro@example.com", roles: ["viewer"] });
  return { service, tenantId: tenant.id, eu, outro, actor: ator(tenant.id, eu.id, rolesDoAtor) };
}

test("TC-01 tabela ator x atual x pedido gerada do catalogo", async () => {
  const { assertRoleAssignmentWithinHierarchy } = await import(
    "../src/modules/core-saas/services/tenant-admin-guard.js"
  );
  assert.equal(typeof assertRoleAssignmentWithinHierarchy, "function");
  assert.deepEqual(Object.keys(DEGRAU).sort(), [...TENANT_ASSIGNABLE_ROLES].sort(), "todo papel da organização está no oráculo");

  let recusados = 0;
  let aceitos = 0;

  for (const atorRole of TENANT_ASSIGNABLE_ROLES) {
    for (const pedido of TENANT_ASSIGNABLE_ROLES) {
      const caso = `${atorRole} dá ${pedido}`;
      const dar = () =>
        assertRoleAssignmentWithinHierarchy({ actorRoles: [atorRole], currentRoles: [], nextRoles: [pedido] });
      if (pedido === "organization_view") {
        assert.throws(dar, (error) => recusaCom(error, MENSAGEM_VISAO), caso);
        recusados += 1;
        assert.doesNotThrow(
          () => assertRoleAssignmentWithinHierarchy({ actorRoles: [atorRole], currentRoles: [pedido], nextRoles: [pedido] }),
          `${caso}: manter não é dar`,
        );
        continue;
      }
      const pode =
        atorRole === "tenant_admin" ||
        (GESTORES_DE_UNIDADE.has(atorRole) && !cuidaDeAcesso(pedido) && DEGRAU[pedido]! > DEGRAU[atorRole]!);

      if (pode) {
        assert.doesNotThrow(dar, caso);
        aceitos += 1;
      } else {
        assert.throws(dar, semPosicao(atorRole) ? recusaSemPosicao : recusaDePerfil, caso);
        recusados += 1;
      }

      assert.doesNotThrow(
        () => assertRoleAssignmentWithinHierarchy({ actorRoles: [atorRole], currentRoles: [pedido], nextRoles: [pedido] }),
        `${caso}: manter não é dar`,
      );
    }
  }

  assert.ok(recusados > 0 && aceitos > 0, "a tabela tem os dois lados");

  for (const platformRole of PLATFORM_ROLES) {
    assert.doesNotThrow(() =>
      assertRoleAssignmentWithinHierarchy({ actorRoles: [platformRole], currentRoles: [], nextRoles: ["manager"] }),
    );
  }
  assert.doesNotThrow(() =>
    assertRoleAssignmentWithinHierarchy({ actorRoles: undefined, currentRoles: [], nextRoles: ["manager"] }),
  );
  assert.doesNotThrow(() =>
    assertRoleAssignmentWithinHierarchy({ actorRoles: ["viewer"], currentRoles: [], nextRoles: undefined }),
  );
  assert.throws(
    () => assertRoleAssignmentWithinHierarchy({ actorRoles: [], currentRoles: [], nextRoles: ["support"] }),
    recusaSemPosicao,
    "ator sem papel não dá perfil a ninguém",
  );
  assert.throws(
    () =>
      assertRoleAssignmentWithinHierarchy({
        actorRoles: ["legacy_unit_manager"],
        currentRoles: ["viewer"],
        nextRoles: ["viewer", "auditor", "manager"],
      }),
    recusaDePerfil,
    "um perfil alto no meio dos baixos recusa o pedido inteiro",
  );
});

test("TC-02 finance com concessao nao da perfil a ninguem, nem o abaixo do dele", () => {
  const { service, tenantId, eu, outro, actor } = montar(["finance"]);
  const antes = service.listUsersForTenant(tenantId).length;

  for (const pedido of ["manager", "legacy_finance", "legacy_unit_manager", "legacy_complement_manage_users", "auditor"] as Role[]) {
    assert.throws(
      () => service.updateUser({ userId: eu.id, tenantId, roles: ["finance", pedido] }, actor),
      recusaSemPosicao,
      `para si: ${pedido}`,
    );
  }
  for (const pedido of ["manager", "finance", "legacy_unit_manager", "legacy_complement_manage_users", "auditor"] as Role[]) {
    assert.throws(
      () => service.updateUser({ userId: outro.id, tenantId, roles: ["viewer", pedido] }, actor),
      recusaSemPosicao,
      `para outro: ${pedido}`,
    );
    assert.throws(
      () => service.createUser({ tenantId, name: "Novo", email: `novo-${pedido}@example.com`, roles: [pedido] }, actor),
      recusaSemPosicao,
      `criação: ${pedido}`,
    );
  }

  assert.deepEqual(service.getUserForTenant(eu.id, tenantId).roles, ["finance"]);
  assert.deepEqual(service.getUserForTenant(outro.id, tenantId).roles, ["viewer"]);
  assert.equal(service.listUsersForTenant(tenantId).length, antes, "nenhum usuário novo");

});

test("TC-02b so o complemento Gestao de usuarios nao cria nem promove ninguem", () => {
  for (const papeis of [
    ["legacy_complement_manage_users"],
    ["legacy_yard_operator", "legacy_complement_manage_users"],
    ["legacy_yard_supervisor", "legacy_complement_manage_users"],
  ] as Role[][]) {
    const { service, tenantId, outro, actor } = montar(papeis);
    const antes = service.listUsersForTenant(tenantId).length;

    for (const pedido of ["support", "legacy_consultation", "field_technician"] as Role[]) {
      assert.throws(
        () => service.createUser({ tenantId, name: "Novo", email: "novo@example.com", roles: [pedido] }, actor),
        recusaSemPosicao,
        `${papeis.join("+")} cria ${pedido}`,
      );
      assert.throws(
        () => service.updateUser({ userId: outro.id, tenantId, roles: ["viewer", pedido] }, actor),
        recusaSemPosicao,
        `${papeis.join("+")} promove a ${pedido}`,
      );
    }
    assert.throws(
      () => service.grantUserAccess({ tenantId, name: "Pessoa", email: "pessoa@example.com" }, actor),
      recusaSemPosicao,
      `${papeis.join("+")} dá acesso`,
    );
    assert.equal(service.listUsersForTenant(tenantId).length, antes);
  }
});

// B-HIER-SUPERIOR (D-DONO-2212-RODADA-9 item 2): renomear e tirar perfil só de quem está abaixo de quem age.
test("TC-03 manter perfil trocando o nome, e tirar perfil, so de quem esta abaixo", () => {
  const { service, tenantId, actor } = montar(["finance"]);
  const gestor = service.createUser({ tenantId, name: "Gestor", email: "gestor@example.com", roles: ["manager", "viewer"] });

  const consulta = service.createUser({ tenantId, name: "Consulta", email: "consulta@example.com", roles: ["viewer", "support"] });

  for (const pedido of [{ name: "Gestor Renomeado", roles: ["manager", "viewer"] as Role[] }, { roles: ["viewer"] as Role[] }]) {
    assert.throws(() => service.updateUser({ userId: gestor.id, tenantId, ...pedido }, actor), recusaDePosicao);
    assert.deepEqual(service.getUserForTenant(gestor.id, tenantId), gestor, "nada muda");
  }

  const renomeado = service.updateUser(
    { userId: consulta.id, tenantId, name: "Consulta Renomeada", roles: ["viewer", "support"] },
    actor,
  );
  assert.equal(renomeado.name, "Consulta Renomeada");
  assert.deepEqual(renomeado.roles, ["viewer", "support"]);

  // Somar perfil a superior também é mexer nele (B-USUARIOS-POR-PATIO).
  assert.throws(
    () =>
      service.updateUser(
        { userId: gestor.id, tenantId, roles: ["manager", "viewer", "legacy_consultation"] },
        ator(tenantId, "gestor-de-unidade", ["legacy_unit_manager"]),
      ),
    recusaDePosicao,
  );
  assert.deepEqual(service.getUserForTenant(gestor.id, tenantId), gestor, "nada muda");
  assert.deepEqual(
    service.updateUser({ userId: consulta.id, tenantId, roles: ["viewer"] }, actor).roles,
    ["viewer"],
    "tirar perfil não é dar",
  );
});

test("TC-04 dar acesso so por administrador ou gestor de unidade", () => {
  for (const papel of ["support", "field_technician", "operator"] as Role[]) {
    const { service, tenantId, actor } = montar([papel]);
    assert.throws(
      () => service.grantUserAccess({ tenantId, name: "Pessoa", email: "pessoa@example.com" }, actor),
      recusaSemPosicao,
      papel,
    );
  }

  // No modo memória não há grupo econômico: seguir o fluxo é chegar ao 404 de sempre.
  for (const papel of ["legacy_unit_manager", "legacy_unit_authority_manager", "tenant_admin"] as Role[]) {
    const { service, tenantId, actor } = montar([papel]);
    assert.throws(
      () => service.grantUserAccess({ tenantId, name: "Pessoa", email: "pessoa@example.com" }, actor),
      (error: unknown) => (error as { reason?: string }).reason === "login_not_found_in_group",
      papel,
    );
  }
});

test("TC-05 role-hierarchy so importa os dois catalogos", () => {
  const source = readFileSync(new URL("../src/modules/core-saas/permissions/role-hierarchy.ts", import.meta.url), "utf8");
  const imports = [...source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((match) => match[1]);
  assert.deepEqual(imports.sort(), ["./catalog.js", "./legacy-access.catalog.js"]);
});

const ESTRANHO = "papel_inventado" as Role;
const LEGADOS_SEM_ALCANCE = TENANT_ASSIGNABLE_ROLES.filter(
  (role) => role.startsWith("legacy_") && !GESTORES_DE_UNIDADE.has(role),
);

test("TD-01 outro perfil somado nao tira nem aumenta a posicao do gestor de unidade", async () => {
  const [{ assertRoleAssignmentWithinHierarchy }, { minActorRoleRank }] = await Promise.all([
    import("../src/modules/core-saas/services/tenant-admin-guard.js"),
    import("../src/modules/core-saas/permissions/role-hierarchy.js"),
  ]);
  assert.equal(LEGADOS_SEM_ALCANCE.length, 16);

  for (const gestor of GESTORES_DE_UNIDADE) {
    for (const outro of [...LEGADOS_SEM_ALCANCE, ESTRANHO]) {
      for (const actorRoles of [[gestor, outro], [outro, gestor]]) {
        const caso = actorRoles.join("+");
        assert.doesNotThrow(
          () => assertRoleAssignmentWithinHierarchy({ actorRoles, currentRoles: [], nextRoles: ["legacy_consultation"] }),
          `${caso} dá legacy_consultation`,
        );
        assert.throws(
          () => assertRoleAssignmentWithinHierarchy({ actorRoles, currentRoles: [], nextRoles: ["manager"] }),
          recusaDePerfil,
          `${caso} dá manager`,
        );
        assert.equal(minActorRoleRank(actorRoles), 11, `${caso}: a régua de base não muda; quem redefine usa resetActorRank (B-HIER-SUPERIOR)`);
      }
    }
  }
});

test("TD-02 gestor de unidade com outro perfil somado cria, promove e da acesso", () => {
  for (const papeis of [
    ["legacy_unit_manager", "legacy_yard_operator"],
    ["legacy_yard_operator", "legacy_unit_manager"],
    ["legacy_unit_manager", "legacy_complement_manage_users"],
    ["legacy_complement_manage_users", "legacy_unit_manager"],
  ] as Role[][]) {
    const caso = papeis.join("+");
    const { service, tenantId, eu, outro, actor } = montar(papeis);

    assert.deepEqual(
      service.createUser({ tenantId, name: "Consulta", email: "consulta@example.com", roles: ["legacy_consultation"] }, actor).roles,
      ["legacy_consultation"],
      caso,
    );
    assert.deepEqual(
      service.updateUser({ userId: outro.id, tenantId, roles: ["viewer", "legacy_yard_operator"] }, actor).roles,
      ["viewer", "legacy_yard_operator"],
      caso,
    );
    assert.deepEqual(
      service.updateUser({ userId: eu.id, tenantId, roles: [...papeis, "legacy_finance"] }, actor).roles,
      [...papeis, "legacy_finance"],
      `${caso}: perfil abaixo do dele para si mesmo`,
    );
    assert.throws(
      () => service.grantUserAccess({ tenantId, name: "Pessoa", email: "pessoa@example.com" }, actor),
      (error: unknown) => (error as { reason?: string }).reason === "login_not_found_in_group",
      `${caso}: a guarda deixa seguir`,
    );
    for (const pedido of ["manager", "legacy_complement_manage_users"] as Role[]) {
      assert.throws(
        () => service.createUser({ tenantId, name: "Novo", email: `novo-${pedido}@example.com`, roles: [pedido] }, actor),
        recusaDePerfil,
        `${caso} cria ${pedido}`,
      );
    }
  }
});

test("TD-03 concessao individual de Gestao de usuarios nao da perfil, mas ainda edita o nome de quem esta abaixo", () => {
  for (const papel of ["finance", "operator", "manager", "support"] as Role[]) {
    const { service, tenantId, outro, actor } = montar([papel]);
    const antes = service.listUsersForTenant(tenantId).length;

    assert.throws(
      () => service.createUser({ tenantId, name: "Novo", email: "novo@example.com", roles: ["support"] }, actor),
      recusaSemPosicao,
      `${papel} cria`,
    );
    assert.throws(
      () => service.updateUser({ userId: outro.id, tenantId, roles: ["viewer", "support"] }, actor),
      recusaSemPosicao,
      `${papel} acrescenta`,
    );
    assert.throws(
      () => service.grantUserAccess({ tenantId, name: "Pessoa", email: "pessoa@example.com" }, actor),
      recusaSemPosicao,
      `${papel} dá acesso`,
    );
    assert.equal(service.listUsersForTenant(tenantId).length, antes, "nada criado");
    assert.deepEqual(service.getUserForTenant(outro.id, tenantId).roles, ["viewer"]);

    const renomear = () => service.updateUser({ userId: outro.id, tenantId, name: "Outro Nome", roles: ["viewer"] }, actor);
    // "support" é o único da lista abaixo de "viewer" (B-HIER-SUPERIOR).
    if (papel === "support") {
      assert.throws(renomear, recusaDePosicao);
      assert.equal(service.getUserForTenant(outro.id, tenantId).name, "Outro");
      continue;
    }
    const renomeado = renomear();
    assert.equal(renomeado.name, "Outro Nome");
    assert.deepEqual(renomeado.roles, ["viewer"]);
  }
});

// A régua de base dos resets de senha e de 2º fator. Desde o B-HIER-SUPERIOR, `identity-link.service.ts` chega a ela por
// `resetActorRank`, que só difere para o gestor de unidade com outro perfil somado (tabela em `b-hier-superior.test.ts`).
test("TR-01 tabela par a par de quem pode redefinir o acesso de quem", async () => {
  const { minActorRoleRank, resetTargetRank } = await import("../src/modules/core-saas/permissions/role-hierarchy.js");
  const papeis = [...TENANT_ASSIGNABLE_ROLES];
  const conjuntos: Role[][] = [
    ...papeis.map((papel) => [papel]),
    ...papeis.flatMap((primeiro, indice) => papeis.slice(indice + 1).map((segundo) => [primeiro, segundo])),
  ];
  const degrauDoConjunto = (ator: readonly Role[]): number =>
    ator.some((papel) => papel.startsWith("legacy_") && !GESTORES_DE_UNIDADE.has(papel))
      ? 11
      : Math.min(...ator.map((papel) => DEGRAU[papel]!));

  for (const ordem of ["direta", "inversa"]) {
    let decisoes = 0;
    let permitidas = 0;

    for (const conjunto of conjuntos) {
      const ator = ordem === "direta" ? conjunto : [...conjunto].reverse();
      for (const alvo of papeis) {
        const obtido = resetTargetRank([alvo], []) > minActorRoleRank(ator);
        const esperado = (cuidaDeAcesso(alvo) ? 0 : DEGRAU[alvo]!) > degrauDoConjunto(ator);
        assert.equal(obtido, esperado, `${ator.join("+")} redefine ${alvo}: obtido ${obtido}, esperado ${esperado}`);
        decisoes += 1;
        if (obtido) permitidas += 1;
      }
    }

    assert.equal(decisoes, 13_950, `decisões, ordem ${ordem}`);
    assert.equal(permitidas, 2_230, `permitidas, ordem ${ordem}`);
  }

  for (const estranho of ["papel_inventado", ...PLATFORM_ROLES]) {
    for (const papel of papeis) {
      assert.equal(minActorRoleRank([estranho, papel]), 11, `${estranho}+${papel}`);
      assert.equal(minActorRoleRank([papel, estranho]), 11, `${papel}+${estranho}`);
    }
  }
});
