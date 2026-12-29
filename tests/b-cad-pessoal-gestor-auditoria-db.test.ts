import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador,
} from "./helpers/users-seg-desativado-sessao.js";

test("T-26-Y5 · lista pelo alcance com aptidão de edição e completa os dados de funcionário sem login com auditoria", async () => {
  const { DATABASE_URL } = process.env;
  assert.ok(DATABASE_URL, "DATABASE_URL é obrigatório");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const h = await montarSessaoReal(DATABASE_URL);
  try {
    const { tenantId } = await novaOrganizacao(h, "gestor-pessoal-auditoria", { roleKey: "operator" });
    await h.admin.tenant.update({ where: { id: tenantId }, data: { modules: [...TODOS_OS_MODULOS] } });
    const patioA = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "Pátio A", address: "Rua Um" } });
    const patioB = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "Pátio B", address: "Rua Dois" } });
    const comAlcance = (userId: string, yardId?: string) => h.admin.userAccessScope.create({
      data: {
        tenant_id: tenantId, user_id: userId, created_by: userId, updated_by: userId,
        ...(yardId ? { scope_type: "YARD", yard_id: yardId } : { scope_type: "ORGANIZATION" }),
      },
    });

    const gestorPatio = await novoUsuario(h, tenantId, "gestor-patio", "manager");
    const gestorEmpresa = await novoUsuario(h, tenantId, "gestor-empresa", "manager");
    const semPermissao = await novoUsuario(h, tenantId, "sem-users-read", "operator");
    const papel = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "manager" } });
    const permissao = await ensurePermission(h.admin, "users.read");
    await h.admin.rolePermission.create({ data: { role_id: papel.id, permission_id: permissao.id } });
    const gerenciar = await ensurePermission(h.admin, "users.manage");
    await h.admin.rolePermission.create({ data: { role_id: papel.id, permission_id: gerenciar.id } });
    await comAlcance(gestorPatio.userId, patioA.id);
    await comAlcance(gestorEmpresa.userId);
    await comAlcance(semPermissao.userId, patioA.id);

    const criarFuncionario = async (tag: string, yardId: string) => {
      const funcionario = await h.admin.user.create({
        data: { tenant_id: tenantId, name: tag, email: tag + "@example.com", personal_data_origin: "legacy" },
      });
      await comAlcance(funcionario.id, yardId);
      return funcionario;
    };
    const semLogin = await criarFuncionario("sem-login", patioA.id);
    await h.admin.user.update({ where: { id: semLogin.id }, data: { document_key: "00000000000" } });
    const foraB = await criarFuncionario("fora-b", patioB.id);
    const { userId: aguardandoA, email: emailComCredencial } = await novoUsuario(h, tenantId, "aguardando-a");
    await comAlcance(aguardandoA, patioA.id);
    await h.admin.user.update({ where: { id: aguardandoA }, data: { personal_data_origin: "legacy" } });

    const headers = async ({ email, password }: { email: string; password: string }) =>
      portador((await entrar(h, { tenantId, email, password })).accessToken);
    const patioHeaders = await headers(gestorPatio);
    const empresaHeaders = await headers(gestorEmpresa);
    const semPermissaoHeaders = await headers(semPermissao);
    const listar = (headers: Record<string, string>) =>
      fetch(h.baseUrl + "/api/v1/users/personal-data-status", { headers });
    const retrato = async () => ({
      pessoas: await h.admin.user.findMany({ where: { tenant_id: tenantId }, orderBy: { id: "asc" } }),
      eventos: await h.admin.auditLog.count({ where: { tenant_id: tenantId, action: { startsWith: "account.personal_data_" } } }),
    });
    const antes = await retrato();

    const pendencia = (userId: string, editavelSemLogin: boolean) => ({
      userId, falta: ["cpf", "phone", "name", "email"], editavelSemLogin, prazoEm: null, bloqueado: false,
    });
    const lerPendencias = async (authHeaders: Record<string, string>) => {
      const response = await listar(authHeaders);
      assert.equal(response.status, 200);
      const { data } = await response.json() as { data: ReturnType<typeof pendencia>[] };
      return [...data].sort((a, b) => a.userId.localeCompare(b.userId));
    };
    // T-26-Y5 · funcionário SEM credencial (semLogin, foraB) → aptidão verdadeira para quem tem alçada e
    // alcance; usuário COM credencial ainda sem relógio (aguardandoA, prazoEm null) → falsa: a ausência da
    // credencial nunca é substituída por prazo nulo (M-27-Y5 troca uma prova pela outra e morre aqui).
    const esperadosPatio = [pendencia(semLogin.id, true), pendencia(aguardandoA, false)]
      .sort((a, b) => a.userId.localeCompare(b.userId));
    assert.deepEqual(await lerPendencias(patioHeaders), esperadosPatio);
    assert.deepEqual(await lerPendencias(empresaHeaders),
      [pendencia(semLogin.id, true), pendencia(aguardandoA, false), pendencia(foraB.id, true)]
        .sort((a, b) => a.userId.localeCompare(b.userId)));
    // A leitura da aptidão não inicia relógio, não grava nada e não audita.
    assert.deepEqual(await retrato(), antes);

    const dados = {
      cpf: "111.444.777-35",
      phone: "11988887777",
      name: "Colaborador confirmado",
      email: semLogin.email.toUpperCase(),
    };
    const completar = async (userId: string, authHeaders = patioHeaders, body: Partial<typeof dados> = dados) => {
      const response = await fetch(h.baseUrl + "/api/v1/users/" + userId + "/personal-data", {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };

    const semAcesso = await completar(foraB.id);
    const inexistente = await completar(randomUUID());
    assert.deepEqual([semAcesso.status, semAcesso.body.error?.reason], [404, "user_not_found"]);
    assert.deepEqual(inexistente, semAcesso);

    const visivelSemAlcanceTotal = await completar(gestorEmpresa.userId);
    assert.deepEqual([visivelSemAlcanceTotal.status, visivelSemAlcanceTotal.body.error?.reason],
      [403, "target_not_manageable"]);

    const semGestao = await completar(semLogin.id, semPermissaoHeaders);
    assert.deepEqual([semGestao.status, semGestao.body.error?.reason], [403, "permission_required"]);

    // Tem credencial e ainda não iniciou o relógio. Sem a guarda de credencial este PATCH concluiria os dados.
    const recusadoComCredencial = await completar(aguardandoA, patioHeaders, { ...dados, email: emailComCredencial });
    assert.deepEqual([recusadoComCredencial.status, recusadoComCredencial.body.error?.reason],
      [409, "personal_data_login_already_configured"], JSON.stringify(recusadoComCredencial));

    const outroEmail = await completar(semLogin.id, patioHeaders, { ...dados, email: "outro@example.com" });
    assert.deepEqual([outroEmail.status, outroEmail.body.error?.reason], [422, "email_confirmation_mismatch"]);
    assert.deepEqual(await retrato(), antes, "recusas preservam dados e eventos de dados pessoais");

    const parcial = await completar(semLogin.id, patioHeaders, { name: dados.name, phone: dados.phone, email: dados.email });
    assert.deepEqual(parcial, {
      status: 200,
      body: { data: { completed: false, personalData: { falta: ["cpf"], prazoEm: null, bloqueado: false } } },
    });

    const salvo = await completar(semLogin.id.toUpperCase(), patioHeaders, { cpf: dados.cpf });
    assert.deepEqual(salvo, {
      status: 200,
      body: { data: { completed: true, personalData: { falta: [], prazoEm: null, bloqueado: false } } },
    });

    const funcionario = await h.admin.user.findUniqueOrThrow({ where: { id: semLogin.id } });
    assert.equal(funcionario.document_key, "11144477735");
    assert.equal(funcionario.phone, dados.phone);
    assert.equal(funcionario.name, dados.name);
    assert.equal(funcionario.email, semLogin.email);
    assert.ok(funcionario.personal_data_name_confirmed_at);
    assert.ok(funcionario.personal_data_email_confirmed_at);
    assert.ok(funcionario.personal_data_completed_at);
    assert.equal(funcionario.personal_data_clock_started_at, null);
    const alvo = { tenant_id: tenantId, user_id: semLogin.id };
    assert.equal(await h.admin.localAuthCredential.count({ where: alvo }), 0);
    assert.equal(await h.admin.authSession.count({ where: alvo }), 0);
    const eventos = await h.admin.auditLog.findMany({
      where: { tenant_id: tenantId, entity: "user", entity_id: semLogin.id, action: { startsWith: "account.personal_data_" } },
      select: { action: true, actor_user_id: true, entity_id: true, metadata: true },
    });
    assert.deepEqual(eventos.sort((a, b) => JSON.stringify(a.metadata).localeCompare(JSON.stringify(b.metadata))),
      [false, true].map((completed) => ({
        action: "account.personal_data_updated",
        actor_user_id: gestorPatio.userId,
        entity_id: semLogin.id,
        metadata: { completed },
      })));

    assert.deepEqual(await lerPendencias(patioHeaders), [pendencia(aguardandoA, false)]);
    assert.deepEqual(await lerPendencias(empresaHeaders),
      [pendencia(aguardandoA, false), pendencia(foraB.id, true)].sort((a, b) => a.userId.localeCompare(b.userId)));

    const repetido = await completar(semLogin.id);
    assert.deepEqual([repetido.status, repetido.body.error?.reason], [409, "personal_data_not_pending"]);

    await h.admin.user.update({
      where: { id: gestorEmpresa.userId },
      data: { personal_data_origin: "legacy", personal_data_clock_started_at: new Date(Date.now() - 72 * 60 * 60 * 1000) },
    });
    const restrito = await completar(foraB.id, empresaHeaders, { ...dados, email: foraB.email });
    assert.deepEqual([restrito.status, restrito.body.error?.code], [403, "personal_data_restricted"]);
  } finally {
    await desmontarSessaoReal(h);
  }
});
