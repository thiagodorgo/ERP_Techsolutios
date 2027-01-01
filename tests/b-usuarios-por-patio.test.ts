import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { canManageUserTarget, isSameScopeSet, resolveUserAccessScope, scopeFitsWithin, scopesNotHeld, type UserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { TENANT_ASSIGNABLE_ROLES } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { assertRoleAssignmentWithinHierarchy, assignableRolesFor, assertTargetBelowActor } from "../src/modules/core-saas/services/tenant-admin-guard.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

// B-USUARIOS-POR-PATIO, F1 — as regras sem banco e a rota em memória. Quem vê quem, com alcance gravado e sessão real, está
// em tests/b-usuarios-por-patio-db.test.ts.

const escopo = (...linhas: readonly UserAccessScope[]) => resolveUserAccessScope(linhas);
const PATIO_A = { type: "YARD", resourceId: "a" } as const;
const PATIO_B = { type: "YARD", resourceId: "b" } as const;
const EQUIPE = { type: "TEAM", resourceId: "t" } as const;
const recusa = (erro: unknown) => (erro as { statusCode?: number }).statusCode === 403 && (erro as { reason?: string }).reason === "target_not_manageable";

test("equipe não conta no que cabe; pátio, filial e autoridade contam", () => {
  assert.equal(scopeFitsWithin(escopo(PATIO_A, EQUIPE), escopo(PATIO_A)), true);
  assert.equal(canManageUserTarget(escopo(PATIO_A), escopo(PATIO_A, EQUIPE), false), true);
  assert.equal(canManageUserTarget(escopo(PATIO_A, EQUIPE), escopo(EQUIPE), false), false, "só a equipe em comum não dá a ver ninguém");
  for (const aMais of [PATIO_B, { type: "BRANCH", resourceId: "f" }, { type: "AUTHORITY", resourceId: "o" }, { type: "ORGANIZATION", resourceId: null }] as const) {
    assert.equal(scopeFitsWithin(escopo(PATIO_A, aMais), escopo(PATIO_A)), false, aMais.type);
  }
});

test("manter não é dar: só o que a pessoa ainda não tem conta como dado, e ordem e repetição não mudam o conjunto", () => {
  const a = { scopeType: "YARD", resourceId: "7D0A6C1E-0000-4000-8000-000000000001" } as const;
  const aMinusculo = { ...a, resourceId: a.resourceId.toLowerCase() };
  const equipe = { scopeType: "TEAM", resourceId: aMinusculo.resourceId } as const;
  const inteira = { scopeType: "ORGANIZATION", resourceId: null } as const;
  assert.deepEqual(scopesNotHeld([a, equipe, inteira], [aMinusculo]), [equipe, inteira], "o mesmo id em outro tipo é outra coisa");
  assert.equal(isSameScopeSet([equipe, a, a], [aMinusculo, equipe]), true);
  assert.equal(isSameScopeSet([a], [aMinusculo, equipe]), false, "tirar é mudar");
  assert.equal(isSameScopeSet([a, equipe], [aMinusculo]), false, "dar é mudar");
  assert.equal(isSameScopeSet([], []), true);
});

test("mudar o alcance e somar perfil seguem a mesma régua de cargo da edição, para todo perfil do catálogo", () => {
  const base = { isSelf: false, heldPermissionKeys: [], changesName: false, changesStatus: false, nextRoles: undefined };
  const passa = (agir: () => void) => {
    try {
      agir();
      return true;
    } catch (erro) {
      assert.ok(recusa(erro), String(erro));
      return false;
    }
  };
  const placar = { passa: 0, recusa: 0 };
  for (const ator of TENANT_ASSIGNABLE_ROLES) {
    for (const alvo of TENANT_ASSIGNABLE_ROLES) {
      const comum = { ...base, actorRoles: [ator], currentRoles: [alvo] };
      const renomear = passa(() => assertTargetBelowActor({ ...comum, changesName: true }));
      const caso = `${ator} sobre ${alvo}`;
      assert.equal(passa(() => assertTargetBelowActor({ ...comum, changesReach: true })), renomear, `alcance · ${caso}`);
      assert.equal(passa(() => assertTargetBelowActor({ ...comum, nextRoles: [alvo, "perfil_somado"] })), renomear, `somar · ${caso}`);
      assert.equal(passa(() => assertTargetBelowActor({ ...comum, changesReach: false, nextRoles: [alvo] })), true, `reenviar igual · ${caso}`);
      placar[renomear ? "passa" : "recusa"] += 1;
    }
  }
  assert.ok(placar.passa > 0 && placar.recusa > 0, JSON.stringify(placar));
  assert.doesNotThrow(() => assertTargetBelowActor({ ...base, actorRoles: ["viewer"], isSelf: true, currentRoles: ["manager"], changesReach: true }), "a própria pessoa");
});

test("a rota só tira liberação da pessoa da URL, e não chega ao serviço com a de outra", async () => {
  const registro = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registro.createTenant({ name: "Organização" });
  const pessoa = (nome: string, papel: "tenant_admin" | "operator") => registro.createUser({ tenantId, name: nome, email: `${nome}@example.com`, roles: [papel] });
  const [admin, ana, bia] = [pessoa("admin", "tenant_admin"), pessoa("ana", "operator"), pessoa("bia", "operator")];
  const ator = { tenantId, userId: admin.id, roles: ["tenant_admin"], permissions: ["users.manage", "customers:read"] } as never;
  const deBia = registro.upsertUserPermissionGrant({ tenantId, userId: bia.id, permission: "customers:read", effect: "deny", reason: "motivo" }, ator);
  const adaptador = new MemoryCoreSaasAdapter(registro);
  const chamadas: unknown[][] = [];
  const original = adaptador.revokeUserPermissionGrant.bind(adaptador);
  adaptador.revokeUserPermissionGrant = async (...args) => {
    chamadas.push(args);
    return original(...args);
  };
  const servidor: Server = createApp(adaptador).listen(0);
  try {
    await new Promise<void>((resolve) => servidor.once("listening", resolve));
    const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/api/v1/users`;
    const headers = { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": admin.id, "x-roles": "tenant_admin" };
    const tirar = async (userId: string, grantId: string) => {
      const resposta = await fetch(`${base}/${userId}/permission-grants/${grantId}`, { method: "DELETE", headers, body: JSON.stringify({ reason: "motivo" }) });
      return { status: resposta.status, texto: await resposta.text() };
    };

    const alheia = await tirar(ana.id, deBia.id);
    assert.equal(alheia.status, 404);
    assert.deepEqual(alheia, await tirar(ana.id, "nao-existe"), "igual à que não existe");
    assert.deepEqual(chamadas, [], "a recusa é da rota");
    assert.equal(registro.listUserPermissionGrants(bia.id, tenantId)[0]?.revokedAt, null);

    // O serviço em memória confere por conta própria.
    await assert.rejects(original(deBia.id, tenantId, ator, "motivo", ana.id), (erro) => (erro as { reason?: string }).reason === "grant_not_found");
    assert.equal(registro.listUserPermissionGrants(bia.id, tenantId)[0]?.revokedAt, null);

    assert.equal((await tirar(bia.id, deBia.id)).status, 204, "controle: na pessoa certa, sai");
    assert.ok(registro.listUserPermissionGrants(bia.id, tenantId)[0]?.revokedAt);

    // Em memória não há alcance gravado: a lista vem inteira, com os dois campos novos.
    const lista = (await (await fetch(base, { headers })).json()) as { data: Array<{ id: string; manageable: boolean }>; viewer: { wholeCompany: boolean; assignableRoles: string[] } };
    assert.deepEqual(lista.data.map((item) => [item.id, item.manageable]).sort(), [admin, ana, bia].map((item) => [item.id, true]).sort());
    assert.equal(lista.viewer.wholeCompany, true);
    assert.deepEqual(lista.viewer.assignableRoles, assignableRolesFor(["tenant_admin"]));
  } finally {
    await new Promise<void>((resolve) => servidor.close(() => resolve()));
  }
});

test("o serviço em memória não revoga liberação sem userId: a omissão é recusa, não titularidade presumida", async () => {
  const registro = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registro.createTenant({ name: "Organização" });
  const pessoa = (nome: string, papel: "tenant_admin" | "operator") => registro.createUser({ tenantId, name: nome, email: `${nome}@example.com`, roles: [papel] });
  const [admin, bia] = [pessoa("admin", "tenant_admin"), pessoa("bia", "operator")];
  const ator = { tenantId, userId: admin.id, roles: ["tenant_admin"], permissions: ["users.manage", "customers:read"] } as never;
  const deBia = registro.upsertUserPermissionGrant({ tenantId, userId: bia.id, permission: "customers:read", effect: "deny", reason: "motivo" }, ator);
  const adaptador = new MemoryCoreSaasAdapter(registro);

  // Sem `userId` não dá para conferir a dona da liberação: o serviço responde como se ela não existisse.
  await assert.rejects(
    () => adaptador.revokeUserPermissionGrant(deBia.id, tenantId, ator),
    (erro) => (erro as { reason?: string }).reason === "grant_not_found",
  );
  assert.equal(registro.listUserPermissionGrants(bia.id, tenantId)[0]?.revokedAt, null, "a liberação segue ativa sem o userId");

  // Controle: com o userId de quem é dona, a revogação passa.
  await adaptador.revokeUserPermissionGrant(deBia.id, tenantId, ator, "motivo", bia.id);
  assert.ok(registro.listUserPermissionGrants(bia.id, tenantId)[0]?.revokedAt);
});

// T-18 — a lista de perfis que a tela oferece (viewer.assignableRoles) é exatamente o que a guarda de hierarquia
// aceita dar: para cada perfil do catálogo usado como ator, e cada perfil como alvo, `assignableRolesFor` só inclui
// quem `assertRoleAssignmentWithinHierarchy` deixa passar. A "Visão da organização" está fora dos dois lados.
test("T-18: a lista de perfis que o ator pode dar bate com a guarda de hierarquia", () => {
  for (const ator of TENANT_ASSIGNABLE_ROLES) {
    const assignable = assignableRolesFor([ator]);
    for (const alvo of TENANT_ASSIGNABLE_ROLES) {
      if (alvo === "organization_view") continue;
      const guardaAceita = (() => {
        try {
          assertRoleAssignmentWithinHierarchy({ actorRoles: [ator], currentRoles: [], nextRoles: [alvo] });
          return true;
        } catch {
          return false;
        }
      })();
      assert.equal(assignable.includes(alvo), guardaAceita, `${ator} pode dar ${alvo}?`);
    }
    assert.equal(assignable.includes("organization_view"), false, `${ator} nunca dá a Visão da organização pela lista`);
  }
});

test("a busca do seletor de pessoas filtra pelo nome e mantém o DTO enxuto", async () => {
  const registro = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const { id: tenantId } = registro.createTenant({ name: "Organização" });
  const admin = registro.createUser({ tenantId, name: "Admin", email: "admin@example.com", roles: ["tenant_admin"] });
  const bia = registro.createUser({ tenantId, name: "Beatriz Operadora", email: "bia@example.com", roles: ["technician"] });
  const office = registro.createUser({ tenantId, name: "Beatriz Operação", email: "operacao@example.com", roles: ["operator"] });
  registro.createUser({ tenantId, name: "Ana", email: "beatriz@example.com", roles: ["operator"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(registro)).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const options = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/users/options`;
    const headers = { "x-tenant-id": tenantId, "x-user-id": admin.id, "x-roles": "tenant_admin" };
    const query = await fetch(`${options}?search=BEATRIZ`, { headers });
    assert.equal(query.status, 200);
    assert.deepEqual(await query.json(), { data: [office, bia].map((user) => ({ id: user.id, name: user.name, active: true, hasTeam: false })) });
    const dispatchOptions = await fetch(`${options}?search=BEA&purpose=dispatch`, { headers });
    assert.equal(dispatchOptions.status, 200);
    assert.deepEqual(await dispatchOptions.json(), { data: [{ id: bia.id, name: bia.name, active: true, hasTeam: false }] });
    const optionsWithoutSearch = await fetch(options, { headers });
    const { data } = await optionsWithoutSearch.json() as { data: readonly unknown[] };
    assert.equal(data.length, 4);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
