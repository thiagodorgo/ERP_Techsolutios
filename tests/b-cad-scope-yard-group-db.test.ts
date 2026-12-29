import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";
import {
  desmontarSessaoReal,
  entrar,
  montarSessaoReal,
  novaOrganizacao,
  novoUsuario,
  portador,
  type Sessao,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { cpfDeTeste } from "./helpers/cpf-de-teste.js";
import { scopeFromPersistedRows, type EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";

// F8 (B-CADASTROS-COMPLETOS) — alcance por grupo de pátios, -db (rode no GitHub/backend-postgres).
// CA-F8-1: gestor do grupo vê os pátios dele, inclusive um criado depois, e perde o que sai do grupo, sem nova concessão;
// a leitura de uma pessoa e a de muitas dão o mesmo alcance (filial + grupo + pátio misturados); só a empresa inteira
// concede grupo; grupo de outra organização, inexistente ou desativado nunca concede (falha fechada). Sessão real,
// app inteiro, PostgreSQL sob papel sem superusuário e sem bypass de RLS.
const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;
type Resposta = { readonly status: number; readonly corpo: Json; readonly texto: string };
type Conta = { readonly userId: string; readonly email: string; readonly password: string };
type Pessoa = Conta & { readonly sessao: Sessao; readonly headers: Record<string, string> };

if (!connectionString) {
  test("b-cad-scope-yard-group db exige DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let admin: any;
  let org = "";
  let outraOrg = "";
  let permissoes: Readonly<Record<string, readonly string[]>>;
  let catalogo: readonly string[];
  let filial = "";
  let patioA = "";
  let patioB = "";
  let grupo = "";
  let grupoDesativado = "";
  let grupoAlheio = "";
  const tag = randomUUID().slice(0, 8);
  const contas = new Map<string, Conta>();
  let adminPessoa: Pessoa;
  let gestorA: Pessoa;

  const noGrupo = () => ({ scopes: [{ scope_type: "YARD_GROUP", resource_id: grupo }] });

  async function chamar(quem: Pick<Pessoa, "headers">, metodo: string, caminho: string, corpo?: Json): Promise<Resposta> {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...quem.headers, "x-screen-path": "/users", ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: texto ? JSON.parse(texto) : {}, texto };
  }
  const motivo = (resposta: Resposta): string | undefined => resposta.corpo.error?.reason;

  const linhas = async (userId: string): Promise<string[]> =>
    ((await admin.userAccessScope.findMany({ where: { tenant_id: org, user_id: userId } })) as Json[])
      .map((linha) => `${linha.scope_type}:${linha.branch_id ?? linha.yard_id ?? linha.team_id ?? linha.jurisdiction_profile_id ?? linha.yard_group_id ?? ""}`)
      .sort();
  const contagemDePessoas = (): Promise<number> => admin.user.count({ where: { tenant_id: org } });

  async function papelDaOrg(key: string, tenantId = org): Promise<string> {
    const papel =
      (await admin.role.findFirst({ where: { tenant_id: tenantId, key } })) ??
      (await admin.role.create({ data: { tenant_id: tenantId, key, name: `Papel ${key}`, scope: "tenant" } }));
    if ((await admin.rolePermission.count({ where: { role_id: papel.id } })) === 0) {
      for (const chave of key === "tenant_admin" ? catalogo : (permissoes[key] ?? [])) {
        const permissao = await ensurePermission(admin, chave);
        await admin.rolePermission.create({ data: { role_id: papel.id, permission_id: permissao.id } });
      }
    }
    return papel.id;
  }

  async function conta(nome: string, perfis: readonly string[], ...escopos: readonly Json[]): Promise<Conta> {
    const [primeiro, ...outros] = perfis;
    await papelDaOrg(primeiro!);
    const nova = await novoUsuario(h!, org, nome, primeiro);
    for (const perfil of outros) {
      await admin.userRoleAssignment.create({ data: { tenant_id: org, user_id: nova.userId, role_id: await papelDaOrg(perfil) } });
    }
    const coluna = { BRANCH: "branch_id", YARD: "yard_id", YARD_GROUP: "yard_group_id" } as const;
    for (const { tipo, id } of escopos as Array<{ tipo: "ORGANIZATION" | "BRANCH" | "YARD" | "YARD_GROUP"; id?: string }>) {
      await admin.userAccessScope.create({
        data: {
          tenant_id: org, user_id: nova.userId, scope_type: tipo, created_by: nova.userId, updated_by: nova.userId,
          ...(tipo === "ORGANIZATION" ? {} : { [coluna[tipo]]: id }),
        },
      });
    }
    contas.set(nome, nova);
    return nova;
  }

  async function entrou(quem: Conta): Promise<Pessoa> {
    const sessao = await entrar(h!, { tenantId: org, email: quem.email, password: quem.password });
    return { ...quem, sessao, headers: portador(sessao.accessToken) };
  }

  const reach = async (userId: string): Promise<EffectiveUserAccessScope> => {
    const repo = new RlsUserAccessScopeRepository(h!.client as PrismaClient);
    return scopeFromPersistedRows(await repo.listByUserForTenant(userId, org));
  };
  const reachDeMuitos = async (userIds: readonly string[]): Promise<ReadonlyMap<string, EffectiveUserAccessScope>> => {
    const repo = new RlsUserAccessScopeRepository(h!.client as PrismaClient);
    return repo.readEffectiveReachForTenantUsers(userIds, org);
  };
  const ids = (scope: EffectiveUserAccessScope): { yards: string[]; branches: string[] } => ({
    yards: [...scope.yardIds].sort(),
    branches: [...scope.branchIds].sort(),
  });

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    const [{ env }, catalogMod] = await Promise.all([import("../src/config/env.js"), import("../src/modules/core-saas/permissions/catalog.js")]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    permissoes = catalogMod.ROLE_PERMISSIONS as Record<string, readonly string[]>;
    catalogo = catalogMod.PERMISSION_CATALOG;

    const base = await novaOrganizacao(h, "scopeyg", { roleKey: "viewer" });
    org = base.tenantId;
    const alheia = await novaOrganizacao(h, "scopeyg-alheia", { roleKey: "viewer" });
    outraOrg = alheia.tenantId;
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    for (const key of ["operator", "viewer", "field_technician", "legacy_unit_manager", "tenant_admin"]) {
      const papel = await ensureSharedGlobalRole(admin, { key });
      if (papel.created) h.createdGlobalRoleIds.push(papel.id);
    }
    filial = (await admin.branch.create({ data: { tenant_id: org, name: `Filial ${tag}`, code: `F${tag}`, kind: "FILIAL" } })).id;
    patioA = (await admin.yard.create({ data: { tenant_id: org, branch_id: filial, name: `Pátio A ${tag}`, address: "Rua Um" } })).id;
    const filialB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, org);
    patioB = (await admin.yard.create({ data: { tenant_id: org, branch_id: filialB, name: `Pátio B ${tag}`, address: "Rua Dois" } })).id;
    grupo = (await admin.yardGroup.create({ data: { tenant_id: org, name: `Grupo ${tag}` } })).id;
    grupoDesativado = (await admin.yardGroup.create({ data: { tenant_id: org, name: `Grupo desativado ${tag}` } })).id;
    await admin.yardGroup.update({ where: { tenant_id_id: { tenant_id: org, id: grupoDesativado } }, data: { active: false } });
    grupoAlheio = (await admin.yardGroup.create({ data: { tenant_id: outraOrg, name: `Grupo alheio ${tag}` } })).id;

    const adminConta = await conta("adminAmplo", ["tenant_admin"], { tipo: "ORGANIZATION" });
    adminPessoa = await entrou(adminConta);
    gestorA = await entrou(await conta("gestorA", ["legacy_unit_manager"], { tipo: "YARD", id: patioA }));
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("grupo de outra organização, inexistente ou desativado: 422 scope_not_available, sem gravar nada", async (t) => {
    // patioA ainda é o único pátio do grupo — não importa para a CONCESSÃO (valida o grupo, não os pátios dele).
    await t.test("grupo alheio e grupo inexistente", async () => {
      const antes = await contagemDePessoas();
      for (const resourceId of [grupoAlheio, randomUUID()]) {
        const resposta = await chamar(adminPessoa, "POST", "/users", {
          name: `Fora ${tag}`, email: `fora-${resourceId}-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"],
          scopes: [{ scope_type: "YARD_GROUP", resource_id: resourceId }],
        });
        assert.deepEqual([resposta.status, motivo(resposta)], [422, "scope_not_available"], resposta.texto);
      }
      assert.equal(await contagemDePessoas(), antes);
    });

    await t.test("grupo desativado", async () => {
      const antes = await contagemDePessoas();
      const resposta = await chamar(adminPessoa, "POST", "/users", {
        name: `Desativado ${tag}`, email: `desativado-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"],
        scopes: [{ scope_type: "YARD_GROUP", resource_id: grupoDesativado }],
      });
      assert.deepEqual([resposta.status, motivo(resposta)], [422, "scope_not_available"], resposta.texto);
      assert.equal(await contagemDePessoas(), antes);
    });

    await t.test("grupo válido grava a linha YARD_GROUP na criação", async () => {
      const resposta = await chamar(adminPessoa, "POST", "/users", {
        name: `Do grupo ${tag}`, email: `grupo-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"], ...noGrupo(),
      });
      assert.equal(resposta.status, 201, resposta.texto);
      const criado = resposta.corpo.data as Json;
      assert.deepEqual(await linhas(criado.id), [`YARD_GROUP:${grupo}`]);
    });

    await t.test("o restrito não concede grupo, mesmo alcançando todos os pátios atuais dele", async () => {
      // patioA entra no grupo, então o gestorA alcança o pátio atual do grupo — mas grupo é só da empresa inteira.
      await admin.yard.update({ where: { id: patioA }, data: { yard_group_id: grupo } });
      const antes = await contagemDePessoas();
      const resposta = await chamar(gestorA, "POST", "/users", {
        name: `Grupo pelo gestor ${tag}`, email: `grupo-gestor-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"], ...noGrupo(),
      });
      assert.deepEqual([resposta.status, motivo(resposta)], [403, "scope_not_grantable"], resposta.texto);
      assert.equal(await contagemDePessoas(), antes, "nada fica pela metade");
    });
  });

  test("CA-F8-1: os pátios do grupo entram no alcance; o novo entra sozinho e o que sai, sai na hora (uma pessoa = muitas)", async () => {
    // Usuário nascido com o grupo (acima). patioA ainda não saiu do grupo aqui, e patioB entra agora.
    await admin.yard.update({ where: { id: patioB }, data: { yard_group_id: grupo } });
    const doGrupo = (await admin.userAccessScope.findFirst({ where: { tenant_id: org, scope_type: "YARD_GROUP", yard_group_id: grupo } }))!;
    const userDoGrupo = doGrupo.user_id;

    const escopo = await reach(userDoGrupo);
    assert.deepEqual(ids(escopo).yards, [patioA, patioB].sort(), "o grupo dá os pátios dele");

    // Pátio NOVO no grupo aparece sem nova concessão.
    const patioC = (await admin.yard.create({ data: { tenant_id: org, branch_id: filial, name: `Pátio C ${tag}`, address: "Rua Três", yard_group_id: grupo } })).id;
    assert.deepEqual(ids(await reach(userDoGrupo)).yards, [patioA, patioB, patioC].sort(), "pátio criado depois entra sozinho");

    // Tirar do grupo tira o acesso na hora.
    await admin.yard.update({ where: { id: patioA }, data: { yard_group_id: null } });
    assert.deepEqual(ids(await reach(userDoGrupo)).yards, [patioB, patioC].sort(), "pátio que saiu do grupo some");

    // Uma pessoa = muitas pessoas, com filial + grupo + pátio misturados. A filial traz o pátio A (que saiu do
    // grupo); o grupo traz B e C.
    const misto = await conta("misto", ["field_technician"], { tipo: "BRANCH", id: filial }, { tipo: "YARD_GROUP", id: grupo });
    const uma = ids(await reach(misto.userId));
    const muitas = ids((await reachDeMuitos([misto.userId, randomUUID()])).get(misto.userId)!);
    assert.deepEqual(muitas, uma, "a leitura de muitas coincide com a de uma");
    assert.deepEqual(uma.yards, [patioA, patioB, patioC].sort(), "filial traz o pátio A; grupo traz B e C");
  });
}