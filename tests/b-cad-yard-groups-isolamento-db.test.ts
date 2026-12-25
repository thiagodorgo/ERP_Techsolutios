import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F3, T-07 · CA-F3-3) — grupo de outra organização é TRANSPARENTE.
// Pela rota (papel NOSUPERUSER NOBYPASSRLS): a lista da organização A não traz o grupo de B, e o
// detalhe/edição de um grupo de B respondem 404 uniforme. Pelo repositório CRU com client
// BYPASSRLS: o filtro explícito `yardGroupTenantScope` (além da RLS) mantém o grupo de B invisível
// — a mutação M-07 (remover o filtro) faz o vazamento morrer aqui, mesmo sem RLS.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;

if (!connectionString) {
  test("isolamento de grupos exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let orgA = "";
  let orgB = "";
  let grupoA = "";
  let grupoB = "";
  let deA: Record<string, string> = {};
  let deAUserId = "";

  async function chamar(headers: Record<string, string>, metodo: string, caminho: string, corpo?: Json) {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...headers, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: (texto ? JSON.parse(texto) : {}) as Json };
  }

  async function pessoa(tenantId: string, nome: string, papel: string) {
    const admin = h!.admin;
    const novo = await novoUsuario(h!, tenantId, nome, papel);
    const role = (await admin.role.findFirst({ where: { tenant_id: tenantId, key: papel } }))!;
    for (const chave of ["yard:read", "yard:create", "yard:update"]) {
      const permission = await ensurePermission(admin, chave);
      await admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: novo.userId, scope_type: "ORGANIZATION", created_by: novo.userId, updated_by: novo.userId },
    });
    const sessao = await entrar(h!, { tenantId, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
  }

  async function prepararOrganizacao(tag: "A" | "B") {
    const admin = h!.admin;
    const { tenantId } = await novaOrganizacao(h!, tag === "A" ? "grupo-iso-a" : "grupo-iso-b");
    if (tag === "A") orgA = tenantId; else orgB = tenantId;
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], tenantId);
    const grupo = await admin.yardGroup.create({ data: { tenant_id: tenantId, name: `Grupo da organização ${tag}` } });
    if (tag === "A") grupoA = grupo.id; else grupoB = grupo.id;
  }

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    await prepararOrganizacao("A");
    await prepararOrganizacao("B");
    const usuarioA = await pessoa(orgA, "de-a", "manager");
    deA = usuarioA.headers;
    deAUserId = usuarioA.userId;
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("lista da organização A não traz o grupo de B; detalhe e edição de B são 404 uniforme", async () => {
    const lista = await chamar(deA, "GET", "/yard-groups");
    assert.equal(lista.status, 200);
    const ids = (lista.corpo.data as Json[]).map((g) => g.id);
    assert.ok(ids.includes(grupoA), "o próprio grupo aparece");
    assert.ok(!ids.includes(grupoB), "o grupo alheio não vaza na lista");

    const detalhe = await chamar(deA, "GET", `/yard-groups/${grupoB}`);
    assert.equal(detalhe.status, 404, JSON.stringify(detalhe.corpo));
    assert.equal(detalhe.corpo.error.reason, "not_found");

    const edicao = await chamar(deA, "PATCH", `/yard-groups/${grupoB}`, { name: "Roubado" });
    assert.equal(edicao.status, 404, JSON.stringify(edicao.corpo));
    assert.equal(edicao.corpo.error.reason, "not_found");

    // O grupo alheio permanece intacto.
    const intacto = await h!.admin.yardGroup.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: orgB, id: grupoB } } });
    assert.equal(intacto.name, "Grupo da organização B");
  });

  test("repositório cru com client BYPASSRLS mantém o grupo alheio invisível (filtro além da RLS)", async () => {
    const { PrismaYardGroupRepository } = await import("../src/modules/yard/yard-group-prisma.repository.js");
    // O client administrativo é o dono das tabelas (BYPASS de RLS): só o filtro `yardGroupTenantScope` do
    // `groupWhere` impede o vazamento — é exatamente o que a mutação M-07 remove.
    const repo = new PrismaYardGroupRepository(h!.admin as PrismaClient);

    assert.equal(await repo.findById(orgA, grupoB), undefined, "findById não devolve grupo de outra organização");
    assert.equal(await repo.findActiveByName(orgA, "Grupo da organização B"), undefined, "findActiveByName não devolve grupo alheio");

    const listaA = await repo.list(orgA);
    assert.ok(listaA.some((g) => g.id === grupoA), "o próprio grupo aparece na lista do repositório");
    assert.ok(!listaA.some((g) => g.id === grupoB), "o grupo alheio não vaza na lista do repositório");

    const renomeado = await repo.rename(orgA, grupoB, "Roubado pelo repositório", deAUserId);
    assert.equal(renomeado, undefined, "rename não alcança grupo de outra organização");
    const intacto = await h!.admin.yardGroup.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: orgB, id: grupoB } } });
    assert.equal(intacto.name, "Grupo da organização B");

    // Desativar também é invisível: o FOR UPDATE filtrado por tenant devolve "não encontrado".
    const desativar = await repo.deactivateIfNoActiveYards(orgA, grupoB, deAUserId);
    assert.deepEqual(desativar, { status: "not_found" });
  });

  test("um grupo com o mesmo nome em A e B não colide (unicidade por organização)", async () => {
    const admin = h!.admin;
    await admin.yardGroup.create({ data: { tenant_id: orgA, name: "Mesmo nome" } });
    await admin.yardGroup.create({ data: { tenant_id: orgB, name: "Mesmo nome" } });
    const contaA = await admin.yardGroup.count({ where: { tenant_id: orgA, name: "Mesmo nome" } });
    const contaB = await admin.yardGroup.count({ where: { tenant_id: orgB, name: "Mesmo nome" } });
    assert.equal(contaA, 1);
    assert.equal(contaB, 1);
  });
}