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
// B-CADASTROS-COMPLETOS (F3, T-05 · CA-F3-1) — o grupo do pátio nasce obrigatório e disponível.
// POST /yards sem grupo (ausente, nulo ou vazio) → 422 `yard_group_required`; grupo inexistente,
// inativo ou de OUTRA organização → 422 `yard_group_not_available` (uniforme, não vaza qual falhou).
// Com grupo ativo da organização, o pátio grava (201 com yardGroupId).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

type Json = Record<string, any>;

if (!connectionString) {
  test("grupo obrigatório no pátio exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";

  let h: SessaoRealHarness | undefined;
  let org = "";
  let outraOrg = "";
  let filial = "";
  let conta = "";
  let grupoAtivo = "";
  let grupoInativo = "";
  let grupoAlheio = "";
  let amplo: Record<string, string> = {};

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

  before(async () => {
    h = await montarSessaoReal(connectionString!);
    const admin = h.admin;
    ({ tenantId: org } = await novaOrganizacao(h, "grupo-422"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], org);
    filial = (await admin.branch.create({ data: { tenant_id: org, name: "Filial", code: `F-${randomUUID().slice(0, 8)}` } })).id;
    conta = (await admin.financialAccount.create({ data: { tenant_id: org, name: "Caixa" } })).id;
    grupoAtivo = (await admin.yardGroup.create({ data: { tenant_id: org, name: "Grupo ativo" } })).id;
    grupoInativo = (await admin.yardGroup.create({ data: { tenant_id: org, name: "Grupo inativo", active: false } })).id;

    ({ tenantId: outraOrg } = await novaOrganizacao(h, "grupo-422-b"));
    await admin.$executeRawUnsafe(`UPDATE tenants SET modules = $1::text[] WHERE id = $2::uuid`, [...TODOS_OS_MODULOS], outraOrg);
    grupoAlheio = (await admin.yardGroup.create({ data: { tenant_id: outraOrg, name: "Grupo alheio" } })).id;

    amplo = (await pessoa("amplo", "manager", { tipo: "ORGANIZATION" })).headers;
  });

  after(async () => {
    if (h) await desmontarSessaoReal(h);
  });

  const corpoBase = (grupo?: unknown) => ({
    name: `Pátio ${randomUUID().slice(0, 8)}`,
    address: "Endereço sintético",
    branchId: filial,
    financialAccountId: conta,
    confirmSharedAccount: true,
    cityIbgeCode: "3550308",
    zipCode: "01001000",
    timezone: "America/Sao_Paulo",
    ...(grupo !== undefined ? { yardGroupId: grupo } : {}),
  });

  test("sem grupo (ausente) e com grupo nulo ou vazio → 422 yard_group_required", async () => {
    const sem = await chamar(amplo, "POST", "/yards", corpoBase());
    assert.equal(sem.status, 422, JSON.stringify(sem.corpo));
    assert.equal(sem.corpo.error.reason, "yard_group_required");

    for (const valor of [null, ""]) {
      const resposta = await chamar(amplo, "POST", "/yards", corpoBase(valor));
      assert.equal(resposta.status, 422, JSON.stringify(resposta.corpo));
      assert.equal(resposta.corpo.error.reason, "yard_group_required");
    }
  });

  test("grupo inexistente, inativo ou de outra organização → 422 yard_group_not_available (uniforme)", async () => {
    for (const grupo of [randomUUID(), grupoInativo, grupoAlheio]) {
      const resposta = await chamar(amplo, "POST", "/yards", corpoBase(grupo));
      assert.equal(resposta.status, 422, JSON.stringify(resposta.corpo));
      assert.equal(resposta.corpo.error.reason, "yard_group_not_available");
    }
  });

  test("grupo ativo da organização grava 201 com yardGroupId", async () => {
    const criado = await chamar(amplo, "POST", "/yards", corpoBase(grupoAtivo));
    assert.equal(criado.status, 201, JSON.stringify(criado.corpo));
    assert.equal(criado.corpo.data.yardGroupId, grupoAtivo);
    assert.equal((await h!.admin.yard.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org, id: criado.corpo.data.id } } })).yard_group_id, grupoAtivo);
  });

  // Barreira do banco: SHARE impede a escrita de yards sem impedir a leitura/contagem.
  // Em seguida, a desativação deve esperar a trava do grupo até a gravação terminar.
  async function esperarTravaOuFim(pendente: Promise<unknown>, primeira: string, segunda: string): Promise<boolean> {
    let terminou = false;
    void pendente.then(() => { terminou = true; }, () => { terminou = true; });
    while (!terminou) {
      const rows = await h!.admin.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND query ILIKE ${`%${primeira}%`} AND query ILIKE ${`%${segunda}%`}
          AND pid <> pg_backend_pid()`;
      if (rows[0]!.n > 0) return true;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return false;
  }

  async function esperarGrupoTravado(pendente: Promise<unknown>, grupoId: string): Promise<boolean> {
    let terminou = false;
    void pendente.then(() => { terminou = true; }, () => { terminou = true; });
    while (!terminou) {
      const livre = await h!.admin.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM yard_groups WHERE tenant_id = ${org}::uuid AND id = ${grupoId}::uuid FOR UPDATE SKIP LOCKED`;
      if (livre.length === 0) return true;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return false;
  }

  for (const metodo of ["POST", "PATCH"] as const) {
    test(`${metodo} e desativação concorrente: grupo não fica inativo com pátio ativo`, { timeout: 90_000 }, async () => {
      const admin = h!.admin;
      const grupo = await admin.yardGroup.create({ data: { tenant_id: org, name: `Corrida ${metodo} ${randomUUID()}` } });
      const patio = metodo === "PATCH"
        ? await admin.yard.create({ data: { tenant_id: org, branch_id: filial, yard_group_id: grupoAtivo, name: `Anterior ${randomUUID()}`, address: "Endereço sintético" } })
        : undefined;
      let gravar!: ReturnType<typeof chamar>;
      let desativar!: ReturnType<typeof chamar>;
      await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('LOCK TABLE "yards" IN SHARE MODE');
        gravar = metodo === "POST"
          ? chamar(amplo, "POST", "/yards", corpoBase(grupo.id))
          : chamar(amplo, "PATCH", `/yards/${patio!.id}`, { yardGroupId: grupo.id });
        assert.equal(await esperarTravaOuFim(gravar, metodo === "POST" ? "INSERT" : "UPDATE", "yards"), true, "gravação aguarda a barreira");
        // Outro arquivo de teste no mesmo banco também espera a barreira; quem prova que é ESTA gravação é a trava no grupo dela.
        assert.equal(await esperarGrupoTravado(gravar, grupo.id), true, "gravação segura o grupo escolhido");
        desativar = chamar(amplo, "PATCH", `/yard-groups/${grupo.id}`, { active: false });
        // Antes do conserto, desativar termina; depois dele, aguarda FOR UPDATE no grupo.
        await esperarTravaOuFim(desativar, "yard_groups", "FOR UPDATE");
      }, { timeout: 80_000 });
      const resultado = await gravar;
      const fechamento = await desativar;
      assert.equal(resultado.status, metodo === "POST" ? 201 : 200, JSON.stringify(resultado.corpo));
      assert.equal(fechamento.status, 409, JSON.stringify(fechamento.corpo));
      assert.equal(fechamento.corpo.error.reason, "yard_group_in_use");
      assert.equal((await admin.yardGroup.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org, id: grupo.id } } })).active, true);
      const yardId = metodo === "POST" ? resultado.corpo.data.id : patio!.id;
      assert.equal((await admin.yard.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org, id: yardId } } })).yard_group_id, grupo.id);
    });
  }

  test("PATCH move grupo só para empresa inteira e recusa destino indisponível", async () => {
    const admin = h!.admin;
    const destino = await admin.yardGroup.create({ data: { tenant_id: org, name: `Destino ${randomUUID()}` } });
    const patio = await admin.yard.create({ data: { tenant_id: org, branch_id: filial, yard_group_id: grupoAtivo, name: `Mover ${randomUUID()}`, address: "Endereço sintético" } });
    const restrito = await pessoa("restrito-mover", "manager", { tipo: "YARD", patio: patio.id });
    const campoNoBanco = async () => (await admin.yard.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: org, id: patio.id } } })).yard_group_id;

    const negado = await chamar(restrito.headers, "PATCH", `/yards/${patio.id}`, { yardGroupId: destino.id });
    assert.equal(negado.status, 403, JSON.stringify(negado.corpo));
    assert.equal(negado.corpo.error.reason, "org_wide_required");
    assert.equal(await campoNoBanco(), grupoAtivo);

    for (const grupo of [grupoAlheio, grupoInativo, randomUUID()]) {
      const indisponivel = await chamar(amplo, "PATCH", `/yards/${patio.id}`, { yardGroupId: grupo });
      assert.equal(indisponivel.status, 422, JSON.stringify(indisponivel.corpo));
      assert.equal(indisponivel.corpo.error.reason, "yard_group_not_available");
      assert.equal(await campoNoBanco(), grupoAtivo);
    }

    const movido = await chamar(amplo, "PATCH", `/yards/${patio.id}`, { yardGroupId: destino.id });
    assert.equal(movido.status, 200, JSON.stringify(movido.corpo));
    assert.equal(movido.corpo.data.yardGroupId, destino.id);
    assert.equal(await campoNoBanco(), destino.id);
  });
}