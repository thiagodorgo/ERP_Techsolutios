import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import {
  desmontarSessaoReal, entrar, montarSessaoReal, novaOrganizacao, novoUsuario, portador,
} from "./helpers/users-seg-desativado-sessao.js";

test("T-26-Y5 · lista pendências pelo alcance e pela permissão, sem gravar prazo ou bloqueio; leitura sem gestão não prova aptidão", async () => {
  const { DATABASE_URL } = process.env;
  assert.ok(DATABASE_URL, "DATABASE_URL é obrigatório");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";

  const h = await montarSessaoReal(DATABASE_URL);
  try {
    const postura = await h.client.$queryRawUnsafe(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    assert.deepEqual(postura, [{ rolsuper: false, rolbypassrls: false }]);

    const { tenantId } = await novaOrganizacao(h, "gestor-pessoal", { roleKey: "operator" });
    const externa = await novaOrganizacao(h, "gestor-pessoal-externa", { roleKey: "operator" });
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
    await comAlcance(gestorPatio.userId, patioA.id);
    await comAlcance(gestorEmpresa.userId);
    await comAlcance(semPermissao.userId, patioA.id);

    const agora = Date.now();
    const hora = 60 * 60 * 1000;
    const vencido = new Date(agora - 49 * hora);
    const vigente = new Date(agora - hora);
    const prazo = (inicio: Date) => new Date(inicio.getTime() + 48 * hora).toISOString();
    const ordem = new Date("2026-01-01T00:00:00Z");
    const semLogin = await h.admin.user.create({
      data: {
        tenant_id: tenantId, name: "Colaborador sem entrada", email: "colaborador@example.com",
        personal_data_origin: "legacy", created_at: ordem,
      },
    });
    await comAlcance(semLogin.id, patioA.id);
    const criarPendente = async (tag: string, yardId: string, inicio: Date | null) => {
      const { userId } = await novoUsuario(h, tenantId, tag);
      await comAlcance(userId, yardId);
      await h.admin.user.update({
        where: { id: userId },
        data: { personal_data_origin: "legacy", personal_data_clock_started_at: inicio, created_at: ordem },
      });
      return userId;
    };

    const vencidoA = await criarPendente("vencido-a", patioA.id, vencido);
    const vigenteA = await criarPendente("vigente-a", patioA.id, vigente);
    const aguardandoA = await criarPendente("aguardando-a", patioA.id, null);
    const foraB = await criarPendente("fora-b", patioB.id, null);
    await h.admin.user.update({ where: { id: aguardandoA }, data: { document_key: "00000000000" } });
    const concluidoA = await criarPendente("concluido-a", patioA.id, vencido);
    await h.admin.user.update({
      where: { id: vencidoA },
      data: { document_key: "52998224725", phone: "11999999999", personal_data_name_confirmed_at: new Date(agora) },
    });
    await h.admin.user.update({ where: { id: concluidoA }, data: { personal_data_completed_at: new Date(agora) } });
    await h.admin.user.update({ where: { id: externa.userId }, data: { personal_data_origin: "legacy" } });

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

    // T-26-Y5 · leitura sem gestão: o perfil `manager` aqui tem SÓ `users.read` (sem `users.manage`), então a
    // alçada real de escrita não se prova e a aptidão é falsa em TODA a lista — inclusive para `semLogin`, que
    // não tem credencial e está no alcance. Sem a prova de alçada no predicado, esta linha viraria true.
    const todosCampos = ["cpf", "phone", "name", "email"];
    const esperadosPatio = [
      { userId: semLogin.id, falta: todosCampos, editavelSemLogin: false, prazoEm: null, bloqueado: false },
      { userId: vencidoA, falta: ["email"], editavelSemLogin: false, prazoEm: prazo(vencido), bloqueado: true },
      { userId: vigenteA, falta: todosCampos, editavelSemLogin: false, prazoEm: prazo(vigente), bloqueado: false },
      { userId: aguardandoA, falta: todosCampos, editavelSemLogin: false, prazoEm: null, bloqueado: false },
    ].sort((a, b) => a.userId.localeCompare(b.userId));
    const esperadosEmpresa = [
      ...esperadosPatio,
      { userId: foraB, falta: todosCampos, editavelSemLogin: false, prazoEm: null, bloqueado: false },
    ].sort((a, b) => a.userId.localeCompare(b.userId));

    const patio = await listar(patioHeaders);
    const corpoPatio = await patio.json();
    assert.equal(patio.status, 200, JSON.stringify(corpoPatio));
    assert.deepEqual(corpoPatio, { data: esperadosPatio }, "gestor de pátio vê somente a lista do próprio alcance");

    const empresa = await listar(empresaHeaders);
    const corpoEmpresa = await empresa.json();
    assert.equal(empresa.status, 200, JSON.stringify(corpoEmpresa));
    assert.deepEqual(corpoEmpresa, { data: esperadosEmpresa }, "empresa inteira vê os dois pátios");

    assert.deepEqual(await retrato(), antes, "ler prazo vencido ou ainda não iniciado não altera pessoas nem eventos");
    // O detalhe canônico trata o alvo fora do alcance como inexistente.
    const detalhe = async (userId: string) => {
      const response = await fetch(h.baseUrl + "/api/v1/users/" + userId, { headers: patioHeaders });
      const body = await response.json();
      return [response.status, body.error?.reason];
    };
    assert.deepEqual(await detalhe(foraB), [404, "user_not_found"]);
    assert.deepEqual(await detalhe(randomUUID()), [404, "user_not_found"]);
    const recusada = await listar(semPermissaoHeaders);
    const erro = await recusada.json();
    assert.deepEqual([recusada.status, erro.error?.reason], [403, "permission_required"]);
  } finally {
    await desmontarSessaoReal(h);
  }
});
