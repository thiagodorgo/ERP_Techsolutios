import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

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
import { corpoComAlcance, type EscopoNaCriacao } from "./helpers/alcance-na-criacao.js";
import { assignableRolesFor } from "../src/modules/core-saas/services/tenant-admin-guard.js";

// B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — CPF obrigatório no cadastro novo. `11144477735`
// (111.444.777-35) é o CPF canônico de teste, válido nos dígitos verificadores.
const CPF = "11144477735";

// B-USUARIOS-POR-PATIO, F2 — criar pessoa já com o pátio dela (e "dar acesso" com pátio). A rota aceita `scopes` na
// criação (só empresa inteira, filial e pátio), grava perfil e alcance na MESMA transação e confere o resultado pela
// LINHA GRAVADA: sem alcance a pessoa não nasce (422 access_scope_required). Quem só alcança um pátio não cria quem
// alcança outro (403 scope_not_grantable); pátio de outra organização ou inexistente responde 422 scope_not_available.
// O seletor `GET /users/options` devolve SÓ id, name, active e hasTeam, com o mesmo recorte da lista.
// Sessão real, app inteiro, PostgreSQL sob papel sem superusuário e sem bypass de RLS.
const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;
type Resposta = { readonly status: number; readonly corpo: Json; readonly texto: string };
type Conta = { readonly userId: string; readonly email: string; readonly password: string };
type Pessoa = Conta & { readonly sessao: Sessao; readonly headers: Record<string, string> };

if (!connectionString) {
  test("B-USUARIOS-CRIAR-COM-PATIO db exige DATABASE_URL", { skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte." });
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
  let filial2 = "";
  let patioA = "";
  let patioB = "";
  let equipe = "";
  const tag = randomUUID().slice(0, 8);
  const contas = new Map<string, Conta>();
  let adminPessoa: Pessoa;
  let gestorA: Pessoa;

  const TODA: EscopoNaCriacao = { tipo: "ORGANIZATION" };
  const emA = (): EscopoNaCriacao => ({ tipo: "YARD", id: patioA });
  const emB = (): EscopoNaCriacao => ({ tipo: "YARD", id: patioB });
  const naFilial = (): EscopoNaCriacao => ({ tipo: "BRANCH", id: filial });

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

  async function gravarAlcance(cliente: any, userId: string, escopos: readonly EscopoNaCriacao[]): Promise<void> {
    const coluna = { BRANCH: "branch_id", YARD: "yard_id" } as const;
    for (const { tipo, id } of escopos) {
      await cliente.userAccessScope.create({
        data: {
          tenant_id: org, user_id: userId, scope_type: tipo, created_by: userId, updated_by: userId,
          ...(tipo === "ORGANIZATION" ? {} : { [coluna[tipo]]: id }),
        },
      });
    }
  }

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

  /** Pessoa da organização-mãe com perfis e alcance gravados, para servir de ator ou de alvo. */
  async function conta(nome: string, perfis: readonly string[], ...escopos: readonly EscopoNaCriacao[]): Promise<Conta> {
    const [primeiro, ...outros] = perfis;
    await papelDaOrg(primeiro!);
    const nova = await novoUsuario(h!, org, nome, primeiro);
    for (const perfil of outros) {
      await admin.userRoleAssignment.create({ data: { tenant_id: org, user_id: nova.userId, role_id: await papelDaOrg(perfil) } });
    }
    await gravarAlcance(admin, nova.userId, escopos);
    contas.set(nome, nova);
    return nova;
  }
  async function entrou(quem: Conta): Promise<Pessoa> {
    const sessao = await entrar(h!, { tenantId: org, email: quem.email, password: quem.password });
    return { ...quem, sessao, headers: portador(sessao.accessToken) };
  }

  const linhas = async (userId: string): Promise<string[]> =>
    ((await admin.userAccessScope.findMany({ where: { tenant_id: org, user_id: userId } })) as Json[])
      .map((linha) => `${linha.scope_type}:${linha.branch_id ?? linha.yard_id ?? linha.team_id ?? linha.jurisdiction_profile_id ?? ""}`)
      .sort();
  const perfisDe = async (userId: string): Promise<string[]> =>
    ((await admin.userRoleAssignment.findMany({ where: { tenant_id: org, user_id: userId }, include: { role: true } })) as Json[])
      .map((linha) => linha.role.key as string).sort();
  const contagemDePessoas = (): Promise<number> => admin.user.count({ where: { tenant_id: org } });

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    admin = h.admin;
    const [{ env }, catalog] = await Promise.all([import("../src/config/env.js"), import("../src/modules/core-saas/permissions/catalog.js")]);
    assert.equal(env.CORE_SAAS_PERSISTENCE, "prisma");
    permissoes = catalog.ROLE_PERMISSIONS as Record<string, readonly string[]>;
    catalogo = catalog.PERMISSION_CATALOG;
    const [postura] = (await h.client.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`) as Json[];
    assert.deepEqual(postura, { rolsuper: false, rolbypassrls: false });

    const base = await novaOrganizacao(h, "usu2-criar", { roleKey: "viewer" });
    org = base.tenantId;
    contas.set("base", { userId: base.userId, email: base.email, password: "" });
    const alheia = await novaOrganizacao(h, "usu2-alheia", { roleKey: "viewer" });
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
    filial2 = (await admin.branch.create({ data: { tenant_id: org, name: `Filial 2 ${tag}`, code: `F2${tag}`, kind: "FILIAL" } })).id;
    equipe = (await admin.team.create({ data: { tenant_id: org, name: `Equipe ${tag}` } })).id;

    // O administrador da empresa inteira e o gestor só do Pátio A.
    const adminConta = await conta("adminAmplo", ["tenant_admin"], TODA);
    adminPessoa = await entrou(adminConta);
    gestorA = await entrou(await conta("gestorA", ["legacy_unit_manager"], emA()));
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  test("T-15: a pessoa nasce com perfil e alcance na mesma transação; sem alcance, 422 e nada nasce", async (t) => {
    await t.test("com pátio: 201, perfil e alcance gravados, e a criadora a vê", async () => {
      const antes = await contagemDePessoas();
      const resposta = await chamar(adminPessoa, "POST", "/users", {
        name: `Operador do A ${tag}`,
        email: `oper-a-${tag}@example.com`,
        cpf: CPF,
        roles: ["operator"],
        ...corpoComAlcance(emA()),
      });
      assert.equal(resposta.status, 201, resposta.texto);
      const criado = resposta.corpo.data as Json;
      assert.deepEqual(await perfisDe(criado.id), ["operator"]);
      assert.deepEqual(await linhas(criado.id), [`YARD:${patioA}`]);
      assert.equal(await contagemDePessoas(), antes + 1);
      // B-USUARIOS-POR-PATIO F2 — o CPF é gravado na MESMA transação (document_key) e NÃO vaza na resposta.
      const gravado = await admin.user.findUniqueOrThrow({ where: { id: criado.id } });
      assert.equal(gravado.document_key, CPF, "o CPF do cadastro novo fica gravado em users.document_key");
      assert.equal("document_key" in criado, false, "a resposta não devolve o CPF");

      const lista = await chamar(adminPessoa, "GET", "/users");
      assert.ok((lista.corpo.data as Json[]).some((pessoa) => pessoa.id === criado.id), "a criadora vê a pessoa");
      assert.deepEqual(lista.corpo.viewer, { wholeCompany: true, assignableRoles: assignableRolesFor(["tenant_admin"]) });
    });

    await t.test("empresa inteira e filial gravam linha; equipe é recusada", async () => {
      assert.equal((await chamar(adminPessoa, "POST", "/users", {
        name: `Da empresa ${tag}`, email: `emp-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["viewer"], ...corpoComAlcance(TODA),
      })).status, 201);
      const daFilial = await chamar(adminPessoa, "POST", "/users", {
        name: `Da filial ${tag}`, email: `filial-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["viewer"], ...corpoComAlcance(naFilial()),
      });
      assert.equal(daFilial.status, 201, daFilial.texto);
      assert.deepEqual(await linhas((daFilial.corpo.data as Json).id), [`BRANCH:${filial}`]);

      const comEquipe = await chamar(adminPessoa, "POST", "/users", {
        name: `Com equipe ${tag}`, email: `equipe-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["viewer"],
        scopes: [{ scope_type: "TEAM", resource_id: equipe }],
      });
      assert.deepEqual([comEquipe.status, motivo(comEquipe)], [422, "scope_type_not_allowed"], comEquipe.texto);
    });

    await t.test("sem alcance: 422 access_scope_required e a pessoa não nasce", async () => {
      const antes = await contagemDePessoas();
      const resposta = await chamar(adminPessoa, "POST", "/users", {
        name: `Sem pátio ${tag}`, email: `sem-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"],
      });
      assert.deepEqual([resposta.status, motivo(resposta)], [422, "access_scope_required"], resposta.texto);
      assert.equal(await contagemDePessoas(), antes);
    });

    await t.test("sem CPF ou CPF inválido: 422 e a pessoa não nasce", async () => {
      const antes = await contagemDePessoas();
      // Sem CPF: a rota recusa ANTES de gravar qualquer coisa.
      const semCpf = await chamar(adminPessoa, "POST", "/users", {
        name: `Sem CPF ${tag}`, email: `semcpf-${tag}@example.com`, roles: ["operator"], ...corpoComAlcance(emA()),
      });
      assert.deepEqual([semCpf.status, motivo(semCpf)], [422, "cpf_required"], semCpf.texto);
      // CPF com dígitos verificadores errados: 422 cpf_invalid. A máscara é aceita (normalizada pela rota).
      const cpfRuim = await chamar(adminPessoa, "POST", "/users", {
        name: `CPF ruim ${tag}`, email: `cpfruim-${tag}@example.com`, cpf: "111.444.777-36", roles: ["operator"], ...corpoComAlcance(emA()),
      });
      assert.deepEqual([cpfRuim.status, motivo(cpfRuim)], [422, "cpf_invalid"], cpfRuim.texto);
      assert.equal(await contagemDePessoas(), antes, "nada nasce sem CPF válido");
    });

    await t.test("CPF de outra pessoa da organização: 409 cpf_already_used, no criar, e a pessoa não nasce", async () => {
      const antes = await contagemDePessoas();
      const repetido = await chamar(adminPessoa, "POST", "/users", {
        name: `CPF repetido ${tag}`, email: `cpfrepetido-${tag}@example.com`, cpf: CPF, roles: ["operator"], ...corpoComAlcance(emA()),
      });
      assert.deepEqual([repetido.status, motivo(repetido)], [409, "cpf_already_used"], repetido.texto);
      assert.equal(repetido.texto.includes(CPF), false, "a recusa não devolve o CPF");
      assert.equal(await contagemDePessoas(), antes);
    });

    await t.test("pátio de outra organização ou inexistente: 422 scope_not_available, sem vazar", async () => {
      const filialAlheia = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, outraOrg);
      const alheio = await admin.yard.create({ data: { tenant_id: outraOrg, branch_id: filialAlheia, name: `Pátio alheio ${tag}`, address: "Rua" } });
      const antes = await contagemDePessoas();
      for (const resourceId of [alheio.id, randomUUID()]) {
        const resposta = await chamar(adminPessoa, "POST", "/users", {
          name: `Fora ${tag}`, email: `fora-${resourceId}-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"],
          ...corpoComAlcance({ tipo: "YARD", id: resourceId }),
        });
        assert.deepEqual([resposta.status, motivo(resposta)], [422, "scope_not_available"], resposta.texto);
      }
      assert.equal(await contagemDePessoas(), antes);
    });

    await t.test("o gestor do A cria no A, mas criar no B dá 403 scope_not_grantable", async () => {
      const noA = await chamar(gestorA, "POST", "/users", {
        name: `Operador novo do A ${tag}`, email: `novo-a-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"], ...corpoComAlcance(emA()),
      });
      assert.equal(noA.status, 201, noA.texto);
      assert.deepEqual(await linhas((noA.corpo.data as Json).id), [`YARD:${patioA}`]);

      const antes = await contagemDePessoas();
      const noB = await chamar(gestorA, "POST", "/users", {
        name: `Operador do B ${tag}`, email: `b-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"], ...corpoComAlcance(emB()),
      });
      assert.deepEqual([noB.status, motivo(noB)], [403, "scope_not_grantable"], noB.texto);
      assert.equal(await contagemDePessoas(), antes, "nada fica pela metade");
    });

    await t.test("branchIds fora do alcance: 403 scope_not_grantable e nada nasce", async () => {
      // B-DEVADMUNICO-2412 (P-VOTOS-2512-32): a filial legada (branchIds) passa pela MESMA conferência de concessão do
      // alcance. O gestor do A só alcança o Pátio A — o alcance de pátio NÃO dá a filial, então nem a filial do próprio
      // pátio passa; o administrador da empresa inteira alcança todas.
      const antes = await contagemDePessoas();
      const filialAlheia = await chamar(gestorA, "POST", "/users", {
        name: `Filial alheia ${tag}`, email: `filial-alheia-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"],
        branchIds: [filial2], ...corpoComAlcance(emA()),
      });
      assert.deepEqual([filialAlheia.status, motivo(filialAlheia)], [403, "scope_not_grantable"], filialAlheia.texto);
      assert.equal(await contagemDePessoas(), antes, "nada é gravado");

      // A filial do próprio pátio do gestor tampouco passa: quem alcança só o pátio não alcança filial nenhuma.
      const daFilialDoA = await chamar(gestorA, "POST", "/users", {
        name: `Filial do A ${tag}`, email: `filial-a-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"],
        branchIds: [filial], ...corpoComAlcance(emA()),
      });
      assert.deepEqual([daFilialDoA.status, motivo(daFilialDoA)], [403, "scope_not_grantable"], daFilialDoA.texto);
      assert.equal(await contagemDePessoas(), antes, "nada é gravado");

      // O administrador da empresa inteira grava qualquer filial.
      const doAdmin = await chamar(adminPessoa, "POST", "/users", {
        name: `Filial2 do admin ${tag}`, email: `filial2-admin-${tag}@example.com`, cpf: cpfDeTeste(), roles: ["operator"],
        branchIds: [filial2], ...corpoComAlcance({ tipo: "BRANCH", id: filial2 }),
      });
      assert.equal(doAdmin.status, 201, doAdmin.texto);
    });
  });

  test("T-16: dar acesso segue a mesma regra do criar", async () => {
    // "Dar acesso" liga a organização a um login que já existe noutro pátio do MESMO grupo econômico; sem esse
    // login a rota responde 404 login_not_found_in_group. A origem nasce com credencial e identidade de grupo.
    const origem = await novaOrganizacao(h!, "usu2-origem");
    const { hashPassword } = await import("../src/modules/auth/services/password.service.js");
    const email = `tec-origem-${tag}@example.com`;
    const roleTec = await admin.role.findFirstOrThrow({ where: { tenant_id: null, key: "field_technician" } });
    const tecnico = await admin.user.create({ data: { tenant_id: origem.tenantId, name: "Técnico origem", email, status: "active" } });
    await admin.userRoleAssignment.create({ data: { tenant_id: origem.tenantId, user_id: tecnico.id, role_id: roleTec.id } });
    const identity = await admin.authIdentity.create({ data: { id: randomUUID() } });
    await admin.authIdentityLink.create({ data: { identity_id: identity.id, tenant_id: origem.tenantId, user_id: tecnico.id, attached_via: "backfill" } });
    const hashed = await hashPassword("Senha-Origem-Forte-123!");
    await admin.localAuthCredential.create({
      data: { tenant_id: origem.tenantId, user_id: tecnico.id, email, password_hash: hashed.password_hash, password_algorithm: hashed.password_algorithm },
    });

    const grupo = await admin.economicGroup.create({ data: { name: `Grupo ${tag}` } });
    for (const tenantId of [org, origem.tenantId]) {
      await admin.economicGroupMember.create({ data: { tenant_id: tenantId, group_id: grupo.id, valid_from: new Date("2026-01-01T00:00:00Z"), valid_to: null } });
    }

    // Sem alcance: a regra da linha gravada vale também no "dar acesso" — e, ao contrário da ausência de login no
    // grupo (404), o 422 vem DEPOIS de achar o login da origem, então o pedido usa o mesmo e-mail da origem.
    const antes = await contagemDePessoas();
    const sem = await chamar(adminPessoa, "POST", "/users/access-grants", {
      name: `Tecnico sem patio ${tag}`, email, cpf: cpfDeTeste(),
    });
    assert.deepEqual([sem.status, motivo(sem)], [422, "access_scope_required"], sem.texto);
    assert.equal(await contagemDePessoas(), antes, "nada nasce sem alcance");

    const repetido = await chamar(adminPessoa, "POST", "/users/access-grants", {
      name: `Tecnico repetido ${tag}`, email, cpf: CPF, ...corpoComAlcance(emA()),
    });
    assert.deepEqual([repetido.status, motivo(repetido)], [409, "cpf_already_used"], repetido.texto);
    assert.equal(await contagemDePessoas(), antes, "nada nasce com CPF de outra pessoa");

    const cpfDoAcesso = cpfDeTeste();
    const noA = await chamar(adminPessoa, "POST", "/users/access-grants", {
      name: `Tecnico do A ${tag}`, email, cpf: cpfDoAcesso, ...corpoComAlcance(emA()),
    });
    assert.equal(noA.status, 201, noA.texto);
    const criado = noA.corpo.data.user as Json;
    assert.deepEqual(await perfisDe(criado.id), ["field_technician"]);
    assert.deepEqual(await linhas(criado.id), [`YARD:${patioA}`]);
    assert.equal((await admin.user.findUniqueOrThrow({ where: { id: criado.id } })).document_key, cpfDoAcesso, "o CPF do dar acesso fica gravado");
    assert.equal("document_key" in criado, false, "a resposta do dar acesso não devolve o CPF");
    const semCpf = await chamar(adminPessoa, "POST", "/users/access-grants", { name: `Sem CPF ${tag}`, email, ...corpoComAlcance(emA()) });
    assert.deepEqual([semCpf.status, motivo(semCpf)], [422, "cpf_required"], semCpf.texto);

    const noB = await chamar(gestorA, "POST", "/users/access-grants", {
      name: `Tecnico do B ${tag}`, email, cpf: cpfDeTeste(), ...corpoComAlcance(emB()),
    });
    assert.deepEqual([noB.status, motivo(noB)], [403, "scope_not_grantable"], noB.texto);
  });

  test("T-17: o seletor devolve só id, name, active e hasTeam, com o recorte da lista", async () => {
    await conta("operadorA", ["operator"], emA());
    await conta("operadorB", ["operator"], emB());

    const todas = await chamar(adminPessoa, "GET", "/users/options");
    assert.equal(todas.status, 200, todas.texto);
    const opcoes = todas.corpo.data as Json[];
    assert.ok(opcoes.length >= 2);
    for (const opcao of opcoes) {
      assert.deepEqual(Object.keys(opcao).sort(), ["active", "hasTeam", "id", "name"], "o seletor não vaza e-mail, perfil nem alcance");
      assert.equal(typeof opcao.id, "string");
      assert.equal(typeof opcao.name, "string");
      assert.equal(typeof opcao.active, "boolean");
      assert.equal(typeof opcao.hasTeam, "boolean");
    }

    const doGestor = await chamar(gestorA, "GET", "/users/options");
    assert.equal(doGestor.status, 200, doGestor.texto);
    const doGestorIds = new Set((doGestor.corpo.data as Json[]).map((opcao) => opcao.id));
    assert.ok(doGestorIds.has(contas.get("operadorA")!.userId), "o gestor do A vê a gente do A");
    assert.equal(doGestorIds.has(contas.get("operadorB")!.userId), false, "o gestor do A não vê a gente do B");
  });
}