import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador, type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";

// -----------------------------------------------------------------------------------------------
// B-CADASTROS-COMPLETOS (F3, T-06 · CA-F3-2) — ciclo do grupo pela rota, com sessão real e Postgres
// sob papel sem bypass. Nome repetido na organização → 409; PATCH desativando com pátio ATIVO → 409
// `yard_group_in_use`; sem pátio, desativa (lógica). Sem rota de apagar. Criar/editar grupo exige
// empresa inteira (403 `org_wide_required` para ator restrito a um pátio).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;

if (!connectionString) {
  test("grupo de pátios pela rota exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let org = "";
  let filial = "";
  let patioA = "";
  let grupoComPatio = "";
  let grupoVazio = "";
  let grupoB = "";
  let amplo: Record<string, string> = {};
  let deA: Record<string, string> = {};

  async function chamar(headers: Record<string, string>, metodo: string, caminho: string, corpo?: Json) {
    const resposta = await fetch(`${h!.baseUrl}/api/v1${caminho}`, {
      method: metodo,
      headers: { ...headers, ...(corpo ? { "content-type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const texto = await resposta.text();
    return { status: resposta.status, corpo: (texto ? JSON.parse(texto) : {}) as Json };
  }

  async function pessoa(nome: string, papel: string, alcance?: { tipo: "ORGANIZATION" } | { tipo: "YARD"; patio: string }) {
    const admin = h!.admin;
    const novo = await novoUsuario(h!, org, nome, papel);
    const role = (await admin.role.findFirst({ where: { tenant_id: org, key: papel } }))!;
    for (const chave of ["yard:read", "yard:create", "yard:update"]) {
      const permission = await ensurePermission(admin, chave);
      await admin.rolePermission.upsert({
        where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
        update: {},
        create: { role_id: role.id, permission_id: permission.id },
      });
    }
    if (alcance) {
      await admin.userAccessScope.create({
        data: {
          tenant_id: org, user_id: novo.userId, scope_type: alcance.tipo, created_by: novo.userId, updated_by: novo.userId,
          ...(alcance.tipo === "YARD" ? { yard_id: alcance.patio } : {}),
        },
      });
    }
    const sessao = await entrar(h!, { tenantId: org, email: novo.email, password: novo.password });
    return { userId: novo.userId, headers: portador(sessao.accessToken) };
  }

  async function novoGrupo(tenantOverrides?: Partial<{ tenant_id: string; name: string; active: boolean }>) {
    return h!.admin.yardGroup.create({
      data: { tenant_id: org, name: `Grupo ${randomUUID().slice(0, 8)}`, ...tenantOverrides },
    });
  }

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    const admin = h.admin;
    ({ tenantId: org } = await novaOrganizacao(h, "grupo-rota"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    filial = (await admin.branch.create({ data: { tenant_id: org, name: "Filial", code: `F-${randomUUID().slice(0, 8)}` } })).id;
    grupoComPatio = (await novoGrupo({ name: "Com pátio" })).id;
    grupoVazio = (await novoGrupo({ name: "Vazio" })).id;
    grupoB = (await novoGrupo({ name: "Grupo B" })).id;
    patioA = (await admin.yard.create({
      data: { tenant_id: org, branch_id: filial, name: "Pátio A", address: "Endereço sintético", yard_group_id: grupoComPatio },
    })).id;

    amplo = (await pessoa("amplo", "manager", { tipo: "ORGANIZATION" })).headers;
    deA = (await pessoa("de-patio-a", "manager", { tipo: "YARD", patio: patioA })).headers;
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("criar, listar e renomear; nome repetido é 409", async () => {
    const criado = await chamar(amplo, "POST", "/yard-groups", { name: "Expresso" });
    assert.equal(criado.status, 201, JSON.stringify(criado.corpo));
    assert.equal(criado.corpo.data.name, "Expresso");
    assert.equal(criado.corpo.data.active, true);

    const repetido = await chamar(amplo, "POST", "/yard-groups", { name: "Expresso" });
    assert.equal(repetido.status, 409, JSON.stringify(repetido.corpo));
    assert.equal(repetido.corpo.error.reason, "duplicate_name");

    const lista = await chamar(amplo, "GET", "/yard-groups");
    assert.equal(lista.status, 200);
    const nomes = (lista.corpo.data as Json[]).filter((g) => ["Com pátio", "Vazio", "Grupo B", "Expresso"].includes(g.name)).map((g) => g.name).sort();
    assert.deepEqual(nomes, ["Com pátio", "Expresso", "Grupo B", "Vazio"]);

    const renomeado = await chamar(amplo, "PATCH", `/yard-groups/${criado.corpo.data.id}`, { name: "Expresso B" });
    assert.equal(renomeado.status, 200, JSON.stringify(renomeado.corpo));
    assert.equal(renomeado.corpo.data.name, "Expresso B");

    const colisao = await chamar(amplo, "PATCH", `/yard-groups/${renomeado.corpo.data.id}`, { name: "Com pátio" });
    assert.equal(colisao.status, 409, JSON.stringify(colisao.corpo));
    assert.equal(colisao.corpo.error.reason, "duplicate_name");
  });

  test("desativar com pátio ativo é 409 yard_group_in_use; sem pátio desativa", async () => {
    const emUso = await chamar(amplo, "PATCH", `/yard-groups/${grupoComPatio}`, { active: false });
    assert.equal(emUso.status, 409, JSON.stringify(emUso.corpo));
    assert.equal(emUso.corpo.error.reason, "yard_group_in_use");

    const desativado = await chamar(amplo, "PATCH", `/yard-groups/${grupoVazio}`, { active: false });
    assert.equal(desativado.status, 200, JSON.stringify(desativado.corpo));
    assert.equal(desativado.corpo.data.active, false);

    // Sem rota de apagar: DELETE nem existe (o 404 é da rota, não do recurso).
    const apagar = await fetch(`${h!.baseUrl}/api/v1/yard-groups/${grupoVazio}`, { method: "DELETE", headers: amplo });
    assert.equal(apagar.status, 404);
  });

  test("ator restrito a um pátio não cria, lista nem edita grupos (403 org_wide_required)", async () => {
    const criado = await chamar(deA, "POST", "/yard-groups", { name: "Proibido" });
    assert.equal(criado.status, 403, JSON.stringify(criado.corpo));
    assert.equal(criado.corpo.error.reason, "org_wide_required");

    const lista = await chamar(deA, "GET", "/yard-groups");
    assert.equal(lista.status, 403, JSON.stringify(lista.corpo));
    assert.equal(lista.corpo.error.reason, "org_wide_required");

    const editado = await chamar(deA, "PATCH", `/yard-groups/${grupoB}`, { name: "Proibido" });
    assert.equal(editado.status, 403, JSON.stringify(editado.corpo));
    assert.equal(editado.corpo.error.reason, "org_wide_required");
  });
}