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
// B-GRAVE-HIERARQUIA-ACESSO, Fatia B2 (D-DONO-2212-CINCO-NA-RECOMENDACAO item 1;
// D-DONO-2212-SO-ADMIN-E-GESTOR-CRIAM-USUARIO) — quem não é administrador não dá perfil igual ou
// maior que o seu, nem perfil que cuida de acessos. TC-01..TC-05: função pura e caminho MEMÓRIA;
// TC-06 e TC-07 (suíte -db): a rota real sobre o Postgres.
// -----------------------------------------------------------------------------------------------

const MENSAGEM = "Você só pode dar perfis abaixo do seu. Peça ao administrador da organização.";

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

const degrauDoAtor = (role: string): number =>
  role.startsWith("legacy_") && !GESTORES_DE_UNIDADE.has(role) ? 11 : DEGRAU[role]!;

function ator(tenantId: string, userId: string, roles: string[]): AuthenticatedActor {
  return {
    tenantId,
    userId,
    roles: roles as AuthenticatedActor["roles"],
    permissions: ["users.manage"] as AuthenticatedActor["permissions"],
    explicitPermissions: true,
  };
}

function recusaDePerfil(error: unknown): boolean {
  const candidate = error as { statusCode?: unknown; reason?: unknown; message?: unknown };
  return candidate.statusCode === 403 && candidate.reason === "role_not_assignable" && candidate.message === MENSAGEM;
}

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
      const pode = atorRole === "tenant_admin" || (!cuidaDeAcesso(pedido) && DEGRAU[pedido]! > degrauDoAtor(atorRole));

      if (pode) {
        assert.doesNotThrow(dar, caso);
        aceitos += 1;
      } else {
        assert.throws(dar, recusaDePerfil, caso);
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
    recusaDePerfil,
    "ator sem papel não dá perfil a ninguém",
  );
  assert.throws(
    () =>
      assertRoleAssignmentWithinHierarchy({ actorRoles: ["finance"], currentRoles: ["viewer"], nextRoles: ["viewer", "auditor", "manager"] }),
    recusaDePerfil,
    "um perfil alto no meio dos baixos recusa o pedido inteiro",
  );
});

test("TC-02 finance com concessao nao da perfil igual, maior ou que cuida de acessos", () => {
  const { service, tenantId, eu, outro, actor } = montar(["finance"]);
  const antes = service.listUsersForTenant(tenantId).length;

  for (const pedido of ["manager", "legacy_finance", "legacy_unit_manager", "legacy_complement_manage_users"] as Role[]) {
    assert.throws(
      () => service.updateUser({ userId: eu.id, tenantId, roles: ["finance", pedido] }, actor),
      recusaDePerfil,
      `para si: ${pedido}`,
    );
  }
  for (const pedido of ["manager", "finance", "legacy_unit_manager", "legacy_complement_manage_users"] as Role[]) {
    assert.throws(
      () => service.updateUser({ userId: outro.id, tenantId, roles: ["viewer", pedido] }, actor),
      recusaDePerfil,
      `para outro: ${pedido}`,
    );
    assert.throws(
      () => service.createUser({ tenantId, name: "Novo", email: `novo-${pedido}@example.com`, roles: [pedido] }, actor),
      recusaDePerfil,
      `criação: ${pedido}`,
    );
  }

  assert.deepEqual(service.getUserForTenant(eu.id, tenantId).roles, ["finance"]);
  assert.deepEqual(service.getUserForTenant(outro.id, tenantId).roles, ["viewer"]);
  assert.equal(service.listUsersForTenant(tenantId).length, antes, "nenhum usuário novo");

  assert.deepEqual(service.updateUser({ userId: outro.id, tenantId, roles: ["viewer", "auditor"] }, actor).roles, ["viewer", "auditor"]);
  assert.deepEqual(
    service.createUser({ tenantId, name: "Auditoria", email: "auditoria@example.com", roles: ["auditor"] }, actor).roles,
    ["auditor"],
  );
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
        recusaDePerfil,
        `${papeis.join("+")} cria ${pedido}`,
      );
      assert.throws(
        () => service.updateUser({ userId: outro.id, tenantId, roles: ["viewer", pedido] }, actor),
        recusaDePerfil,
        `${papeis.join("+")} promove a ${pedido}`,
      );
    }
    assert.throws(
      () => service.grantUserAccess({ tenantId, name: "Pessoa", email: "pessoa@example.com" }, actor),
      recusaDePerfil,
      `${papeis.join("+")} dá acesso`,
    );
    assert.equal(service.listUsersForTenant(tenantId).length, antes);
  }
});

test("TC-03 manter perfil alto trocando o nome, e tirar perfil, seguem permitidos", () => {
  const { service, tenantId, actor } = montar(["finance"]);
  const gestor = service.createUser({ tenantId, name: "Gestor", email: "gestor@example.com", roles: ["manager", "viewer"] });

  const renomeado = service.updateUser(
    { userId: gestor.id, tenantId, name: "Gestor Renomeado", roles: ["manager", "viewer"] },
    actor,
  );
  assert.equal(renomeado.name, "Gestor Renomeado");
  assert.deepEqual(renomeado.roles, ["manager", "viewer"]);

  assert.deepEqual(
    service.updateUser({ userId: gestor.id, tenantId, roles: ["manager", "viewer", "auditor"] }, actor).roles,
    ["manager", "viewer", "auditor"],
    "só o papel acrescentado conta",
  );
});

test("TC-04 dar acesso segue o degrau do Tecnico de Campo", () => {
  const apoio = montar(["support"]);
  assert.throws(
    () => apoio.service.grantUserAccess({ tenantId: apoio.tenantId, name: "Pessoa", email: "pessoa@example.com" }, apoio.actor),
    recusaDePerfil,
  );

  const mesmoDegrau = montar(["field_technician"]);
  assert.throws(
    () =>
      mesmoDegrau.service.grantUserAccess(
        { tenantId: mesmoDegrau.tenantId, name: "Pessoa", email: "pessoa@example.com" },
        mesmoDegrau.actor,
      ),
    recusaDePerfil,
  );

  // No modo memória não há grupo econômico: seguir o fluxo é chegar ao 404 de sempre.
  for (const papel of ["operator", "legacy_unit_manager", "tenant_admin"] as Role[]) {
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
