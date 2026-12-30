import assert from "node:assert/strict";
import test from "node:test";

import {
  PLATFORM_ROLES,
  TENANT_ASSIGNABLE_ROLES,
  getRolePermissions,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { AuthenticatedActor, User } from "../src/modules/core-saas/types/core-saas.types.js";

// -----------------------------------------------------------------------------------------------
// B-HIER-SUPERIOR (D-DONO-2212-RODADA-9 item 2; RODADA-15 item 2; HIERARQUIA-PELO-CARGO) — quem não é administrador só
// desativa, reativa, renomeia ou tira perfil de quem está ABAIXO dele; e o gestor de unidade com outro perfil somado
// redefine senha e 2º fator de quem está abaixo. Aqui: caminho MEMÓRIA e régua pura; na suíte -db, a rota real.
// -----------------------------------------------------------------------------------------------

const MENSAGEM =
  "Esta pessoa tem cargo igual ou maior que o seu, é de outra unidade ou cuida de acessos que você não pode mudar. Peça ao administrador da organização para fazer esta mudança.";

// Oráculo escrito à mão a partir da decisão: 0 = mais alto. Não vem do módulo sob teste.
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
  organization_view: 11, // B-USERS-CONCESSAO-PAINEL: concessão de leitura, não sobe nem desce a posição
};

const GESTAO_DE_ACESSO = [
  "users.manage",
  "roles.manage",
  "tenant.manage",
  "sessions:revoke",
  "authority_credentials:manage",
  "platform:users:create_admin",
];

const GESTORES: Role[] = ["legacy_unit_manager", "legacy_unit_authority_manager"];
const LEGADOS_SEM_ALCANCE = TENANT_ASSIGNABLE_ROLES.filter((role) => role.startsWith("legacy_") && !GESTORES.includes(role));

const posicaoDoAlvo = (alvo: Role): number =>
  getRolePermissions(alvo).some((permission) => GESTAO_DE_ACESSO.includes(permission)) ? 0 : DEGRAU[alvo]!;

const ATOS = ["desativar", "reativar", "renomear", "tirar perfil"] as const;
type Ato = (typeof ATOS)[number];

function ator(tenantId: string, userId: string, roles: readonly string[]): AuthenticatedActor {
  return {
    tenantId,
    userId,
    roles: [...roles] as AuthenticatedActor["roles"],
    permissions: ["users.manage"] as AuthenticatedActor["permissions"],
    explicitPermissions: true,
  };
}

function recusa(error: unknown): boolean {
  const candidate = error as { statusCode?: unknown; reason?: unknown; message?: unknown };
  return candidate.statusCode === 403 && candidate.reason === "target_not_manageable" && candidate.message === MENSAGEM;
}

const motivo = (esperado: string, status: number) => (error: unknown) =>
  (error as { reason?: string }).reason === esperado && (error as { statusCode?: number }).statusCode === status;

// Companheiro do ato "tirar perfil": sem poder e no último degrau, para a posição do par ser a do perfil retirado — e
// nunca o próprio perfil do alvo, senão "tirar" não tiraria nada.
const companheiro = (alvo: Role): Role =>
  alvo === "legacy_complement_void_impound" ? "legacy_complement_revert_release" : "legacy_complement_void_impound";

function organizacao() {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantId = service.createTenant({ name: "Org B-HIER-SUPERIOR" }).id;
  let seq = 0;
  const pessoa = (roles: readonly Role[]): User =>
    service.createUser({ tenantId, name: "Pessoa", email: `p${(seq += 1)}@example.com`, roles: [...roles] });
  const admin = pessoa(["tenant_admin"]);
  return { service, tenantId, pessoa, admin, comoAdmin: ator(tenantId, admin.id, ["tenant_admin"]) };
}

type Org = ReturnType<typeof organizacao>;

function preparar(org: Org, alvo: Role, ato: Ato) {
  const pessoa = org.pessoa(ato === "tirar perfil" ? [alvo, companheiro(alvo)] : [alvo]);
  if (ato === "reativar") org.service.updateUser({ userId: pessoa.id, tenantId: org.tenantId, status: "inactive" }, undefined);
  const base = { userId: pessoa.id, tenantId: org.tenantId };
  const pedido = {
    desativar: { ...base, status: "inactive" as const },
    reativar: { ...base, status: "active" as const },
    renomear: { ...base, name: "Outro Nome" },
    "tirar perfil": { ...base, roles: [companheiro(alvo)] },
  }[ato];
  return { id: pessoa.id, pedido };
}

function conferir(org: Org, papeis: readonly string[], alvo: Role, ato: Ato, pode: boolean): void {
  const caso = `${papeis.join("+")} ${ato} ${alvo}`;
  const { id, pedido } = preparar(org, alvo, ato);
  const antes = org.service.getUserForTenant(id, org.tenantId);
  const executar = () => org.service.updateUser(pedido, ator(org.tenantId, "ator", papeis));

  if (!pode) {
    assert.throws(executar, recusa, caso);
    assert.deepEqual(org.service.getUserForTenant(id, org.tenantId), antes, `${caso}: nada muda`);
    return;
  }
  assert.doesNotThrow(executar, caso);
  const depois = org.service.getUserForTenant(id, org.tenantId);
  if (ato === "desativar") assert.equal(depois.status, "inactive", caso);
  if (ato === "reativar") assert.equal(depois.status, "active", caso);
  if (ato === "renomear") assert.equal(depois.name, "Outro Nome", caso);
  if (ato === "tirar perfil") assert.deepEqual(depois.roles, [companheiro(alvo)], caso);
}

test("T-01 tabela ator x alvo x ato gerada do catalogo", () => {
  assert.deepEqual(Object.keys(DEGRAU).sort(), [...TENANT_ASSIGNABLE_ROLES].sort(), "todo papel da organização está no oráculo");
  const placar = { aceitos: 0, recusados: 0 };

  for (const papel of TENANT_ASSIGNABLE_ROLES) {
    const org = organizacao();
    for (const alvo of TENANT_ASSIGNABLE_ROLES) {
      const pode = papel === "tenant_admin" || posicaoDoAlvo(alvo) > DEGRAU[papel]!;
      for (const ato of ATOS) {
        conferir(org, [papel], alvo, ato, pode);
        placar[pode ? "aceitos" : "recusados"] += 1;
      }
    }
  }

  assert.equal(placar.aceitos + placar.recusados, 30 * 30 * 4);
  assert.ok(placar.aceitos > 0 && placar.recusados > 0, JSON.stringify(placar));
});

test("T-01b perfis somados: vale o melhor, nas duas ordens", () => {
  for (const gestor of GESTORES) {
    for (const outro of LEGADOS_SEM_ALCANCE) {
      const org = organizacao();
      for (const papeis of [[gestor, outro], [outro, gestor]]) {
        for (const ato of ATOS) {
          for (const alvo of ["viewer", "operator", "legacy_yard_operator"] as Role[]) conferir(org, papeis, alvo, ato, true);
          for (const alvo of ["manager", "tenant_admin", "legacy_unit_manager", "legacy_complement_manage_users"] as Role[]) {
            conferir(org, papeis, alvo, ato, false);
          }
        }
      }
    }
  }
});

test("T-01c pedido misto com uma parte proibida nao grava nada", () => {
  const org = organizacao();
  const gestor = ator(org.tenantId, "gestor", ["legacy_unit_manager"]);
  const chefe = org.pessoa(["manager", "viewer"]);
  const antes = org.service.getUserForTenant(chefe.id, org.tenantId);

  for (const pedido of [
    { name: "Novo Nome", roles: ["manager", "viewer"] as Role[] },
    { name: chefe.name, roles: ["viewer"] as Role[] },
    { status: "inactive" as const, roles: ["manager", "viewer"] as Role[] },
  ]) {
    assert.throws(() => org.service.updateUser({ userId: chefe.id, tenantId: org.tenantId, ...pedido }, gestor), recusa, JSON.stringify(pedido));
    assert.deepEqual(org.service.getUserForTenant(chefe.id, org.tenantId), antes);
  }

  // Trocar um perfil por outro é tirar o antigo: quem está acima não perde o perfil nem quando o novo é baixo.
  assert.throws(() => org.service.updateUser({ userId: chefe.id, tenantId: org.tenantId, roles: ["auditor"] }, gestor), recusa);
});

test("T-05 administrador e plataforma seguem fazendo tudo", () => {
  for (const papeis of [
    ["tenant_admin"],
    ["tenant_admin", "legacy_yard_operator"],
    ["viewer", "tenant_admin"],
    ...PLATFORM_ROLES.map((role) => [role]),
  ]) {
    const org = organizacao();
    for (const alvo of TENANT_ASSIGNABLE_ROLES) {
      for (const ato of ATOS) conferir(org, papeis, alvo, ato, true);
    }
  }

  // As três travas antigas, com os mesmos motivos e o mesmo 409.
  const org = organizacao();
  const segundo = org.pessoa(["tenant_admin", "viewer"]);
  const comoSegundo = ator(org.tenantId, segundo.id, ["tenant_admin"]);
  const doPrimeiro = { userId: org.admin.id, tenantId: org.tenantId };

  assert.throws(() => org.service.updateUser({ ...doPrimeiro, status: "inactive" }, org.comoAdmin), motivo("cannot_deactivate_self", 409));
  assert.throws(() => org.service.updateUser({ ...doPrimeiro, roles: ["viewer"] }, org.comoAdmin), motivo("cannot_demote_self", 409));
  assert.equal(org.service.updateUser({ ...doPrimeiro, name: "Meu Nome Novo" }, org.comoAdmin).name, "Meu Nome Novo");
  assert.equal(org.service.updateUser({ ...doPrimeiro, status: "inactive" }, comoSegundo).status, "inactive", "o segundo desativa o primeiro");
  assert.equal(org.service.updateUser({ ...doPrimeiro, status: "active" }, comoSegundo).status, "active", "e o reativa");
  assert.equal(org.service.updateUser({ ...doPrimeiro, status: "inactive" }, comoSegundo).status, "inactive");

  for (const quem of [org.comoAdmin, ...PLATFORM_ROLES.map((role) => ator(org.tenantId, "plataforma", [role]))]) {
    const doUltimo = { userId: segundo.id, tenantId: org.tenantId };
    assert.throws(() => org.service.updateUser({ ...doUltimo, status: "inactive" }, quem), motivo("last_tenant_admin", 409));
    assert.throws(() => org.service.updateUser({ ...doUltimo, roles: ["viewer"] }, quem), motivo("last_tenant_admin", 409));
  }
});

test("T-11 excecao do cargo: as quatro condicoes, uma a uma, com todo perfil do catalogo", async () => {
  const { assertTargetBelowActor } = await import("../src/modules/core-saas/services/tenant-admin-guard.js");
  const editar = (
    actorRoles: readonly string[],
    alvo: readonly string[],
    extra: { alcance?: boolean; doAtor?: readonly string[]; doAlvo?: readonly string[] } = {},
  ) => () =>
    assertTargetBelowActor({
      actorRoles,
      isSelf: false,
      currentRoles: alvo,
      heldPermissionKeys: extra.doAlvo ?? [],
      changesName: true,
      changesStatus: false,
      nextRoles: undefined,
      actorHeldPermissionKeys: extra.doAtor ?? ["users.manage"],
      targetWithinActorReach: "alcance" in extra ? extra.alcance : true,
    });

  for (const papel of TENANT_ASSIGNABLE_ROLES) {
    for (const alvo of TENANT_ASSIGNABLE_ROLES) {
      const caso = `${papel} sobre ${alvo} com Gestão de usuários`;
      const pode = papel === "tenant_admin" || (GESTORES.includes(papel) && DEGRAU[alvo]! > 1);
      const agir = editar([papel], [alvo, "legacy_complement_manage_users"]);
      if (pode) assert.doesNotThrow(agir, caso);
      else assert.throws(agir, recusa, caso);
    }
  }

  for (const gestor of GESTORES) {
    const operador = ["legacy_yard_operator", "legacy_complement_manage_users"];
    assert.doesNotThrow(editar([gestor], operador));
    assert.doesNotThrow(editar(["legacy_yard_operator", gestor], operador), "perfis somados");
    assert.throws(editar([gestor], operador, { alcance: false }), recusa, "outra unidade");
    assert.throws(editar([gestor], operador, { alcance: undefined }), recusa, "alcance não medido");
    assert.throws(editar([gestor], operador, { doAtor: [] }), recusa, "poder do ator não medido");
    assert.throws(editar([gestor], ["viewer", "perfil_inventado"]), recusa, "fora do catálogo");
    assert.throws(editar([gestor], ["Viewer"]), recusa, "fora da forma exata");
    const doisPoderes = ["users.manage", "roles.manage"];
    assert.throws(editar([gestor], ["viewer"], { doAlvo: doisPoderes }), recusa, "um poder em comum não basta");
    assert.doesNotThrow(editar([gestor], ["viewer"], { doAlvo: doisPoderes, doAtor: doisPoderes }), "com os dois poderes a exceção se aplica");
    for (const poder of GESTAO_DE_ACESSO) {
      const doAlvo = [poder];
      assert.doesNotThrow(editar([gestor], ["viewer"], { doAlvo, doAtor: ["users.manage", poder] }), `${poder}: o gestor também tem`);
      if (poder === "users.manage") continue;
      assert.throws(editar([gestor], ["viewer"], { doAlvo }), recusa, `${poder}: o gestor não tem`);
      assert.throws(editar([gestor], ["viewer"], { doAlvo: [` ${poder.toUpperCase()} `] }), recusa, `${poder} fora da forma exata`);
    }
  }
});

test("T-10 regua de quem redefine senha e 2o fator: gestor somado mantem a posicao, os demais seguem iguais", async () => {
  const { minActorRoleRank, resetActorRank, resetTargetRank } = await import(
    "../src/modules/core-saas/permissions/role-hierarchy.js"
  );
  assert.equal(LEGADOS_SEM_ALCANCE.length, 16);
  const papeis = [...TENANT_ASSIGNABLE_ROLES];
  const conjuntos: string[][] = papeis.flatMap((a) => [[a], ...papeis.filter((b) => b !== a).map((b) => [a, b])]);
  let ganharam = 0;

  for (const conjunto of conjuntos) {
    const temGestor = conjunto.some((papel) => (GESTORES as string[]).includes(papel));
    const esperado = temGestor
      ? Math.min(...conjunto.map((papel) => DEGRAU[papel]!))
      : conjunto.some((papel) => papel.startsWith("legacy_"))
        ? 11
        : Math.min(...conjunto.map((papel) => DEGRAU[papel]!));
    assert.equal(resetActorRank(conjunto), esperado, conjunto.join("+"));
    if (resetActorRank(conjunto) !== minActorRoleRank(conjunto)) {
      assert.ok(temGestor && conjunto.some((papel) => (LEGADOS_SEM_ALCANCE as string[]).includes(papel)), `${conjunto.join("+")} mudou`);
      ganharam += 1;
    }
  }
  assert.equal(ganharam, 2 * 16 * 2, "só gestor + perfil legado sem alcance, nas duas ordens");

  for (const gestor of GESTORES) {
    for (const outro of [...LEGADOS_SEM_ALCANCE, "papel_inventado"]) {
      const posicao = resetActorRank([outro, gestor]);
      assert.ok(resetTargetRank(["legacy_yard_operator"], []) > posicao, `${outro}+${gestor} alcança quem está abaixo`);
      for (const alvo of ["manager", "tenant_admin", ...GESTORES, "legacy_complement_manage_users"]) {
        assert.ok(resetTargetRank([alvo], []) <= posicao, `${outro}+${gestor} não alcança ${alvo}`);
      }
      assert.ok(resetTargetRank(["viewer"], ["users.manage"]) <= posicao, "quem cuida de acessos por concessão fica fora");
    }
  }

  for (const desconhecido of [[], ["papel_inventado"], ["papel_inventado", "manager"], ["Legacy_Unit_Manager"]]) {
    assert.equal(resetActorRank(desconhecido), 11, `${JSON.stringify(desconhecido)} não alcança ninguém`);
  }
});
