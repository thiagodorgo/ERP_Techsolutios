import 'dotenv/config';
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario, entrar, type SessaoRealHarness } from './helpers/users-seg-desativado-sessao.js';

process.env.CORE_SAAS_PERSISTENCE = 'prisma';
process.env.LOG_LEVEL = 'silent';

// Um arnês só para o arquivo: o cliente do banco é o do primeiro que sobe no processo.
let h: SessaoRealHarness;
before(async () => {
  assert.ok(process.env.DATABASE_URL, 'DATABASE_URL é obrigatório');
  h = await montarSessaoReal(process.env.DATABASE_URL);
});
after(async () => { if (h) await desmontarSessaoReal(h); });

test('HTTP e PostgreSQL: prazo, conclusão, CPF duplicado e atomicidade', async () => {
  const org = await novaOrganizacao(h, 'cad-pessoal');
  const first = await novoUsuario(h, org.tenantId, 'pessoal-a', 'operator');
  const second = await novoUsuario(h, org.tenantId, 'pessoal-b', 'operator');
  await h.admin.user.updateMany({ where: { tenant_id: org.tenantId, id: { in: [first.userId, second.userId] } }, data: { personal_data_origin: 'legacy', personal_data_clock_started_at: new Date(Date.now() - 49 * 60 * 60 * 1000) } });
  const a = await entrar(h, { tenantId: org.tenantId, email: first.email, password: first.password });
  const headers = { authorization: `Bearer ${a.accessToken}`, 'content-type': 'application/json' };
  const blocked = await fetch(`${h.baseUrl}/api/v1/me/account`, { headers });
  assert.equal(blocked.status, 403);
  const complete = await fetch(`${h.baseUrl}/api/v1/users/me/personal-data`, { method: 'PATCH', headers, body: JSON.stringify({ cpf: '52998224725', phone: '11999999999', name: 'Pessoa Completa', email: first.email }) });
  assert.equal(complete.status, 200);
  const result = await complete.json();
  assert.equal(result.data.completed, true);
  assert.ok(result.data.session.accessToken);
  const after = await fetch(`${h.baseUrl}/api/v1/me/account`, { headers: { authorization: `Bearer ${result.data.session.accessToken}` } });
  assert.equal(after.status, 200);
  const b = await entrar(h, { tenantId: org.tenantId, email: second.email, password: second.password });
  const before = await h.admin.user.findUniqueOrThrow({ where: { id: second.userId }, select: { document_key: true, phone: true, personal_data_completed_at: true } });
  const duplicate = await fetch(`${h.baseUrl}/api/v1/users/me/personal-data`, { method: 'PATCH', headers: { authorization: `Bearer ${b.accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ cpf: '52998224725', phone: '11999999999' }) });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'cpf_already_used');
  const afterDuplicate = await h.admin.user.findUniqueOrThrow({ where: { id: second.userId }, select: { document_key: true, phone: true, personal_data_completed_at: true } });
  assert.deepEqual(afterDuplicate, before);
  const audits = await h.admin.auditLog.findMany({ where: { tenant_id: org.tenantId, action: { startsWith: 'account.personal_data_' } }, select: { action: true, metadata: true } });
  assert.ok(audits.some(audit => audit.action === 'account.personal_data_restricted'));
  assert.ok(audits.some(audit => audit.action === 'account.personal_data_duplicate_cpf'));
  assert.doesNotMatch(JSON.stringify(audits), /52998224725|11999999999/);
});

test('HTTP e PostgreSQL: só com pendência do sistema antigo, o e-mail não muda e completar exige confirmar nome e e-mail', async () => {
  const org = await novaOrganizacao(h, 'cad-pessoal-2');
  const novo = await novoUsuario(h, org.tenantId, 'pessoal-novo', 'operator');
  const antigo = await novoUsuario(h, org.tenantId, 'pessoal-antigo', 'operator');
  await h.admin.user.updateMany({ where: { tenant_id: org.tenantId, id: antigo.userId }, data: { personal_data_origin: 'legacy', personal_data_clock_started_at: new Date(Date.now() - 49 * 60 * 60 * 1000) } });
  const patch = async (accessToken: string, body: unknown) => {
    const response = await fetch(`${h.baseUrl}/api/v1/users/me/personal-data`, { method: 'PATCH', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = await response.json();
    return { status: response.status, reason: json.error?.reason as string | undefined, data: json.data };
  };
  // Tudo o que esta rota poderia gravar: a pessoa, o e-mail de entrada e a trilha.
  const retrato = async (userId: string) => ({
    pessoa: await h.admin.user.findUniqueOrThrow({ where: { id: userId } }),
    entrada: await h.admin.localAuthCredential.findFirstOrThrow({ where: { tenant_id: org.tenantId, user_id: userId }, select: { email: true, updated_at: true } }),
    trilha: await h.admin.auditLog.count({ where: { tenant_id: org.tenantId, actor_user_id: userId } }),
  });

  const sessaoNovo = await entrar(h, { tenantId: org.tenantId, email: novo.email, password: novo.password });
  const antesNovo = await retrato(novo.userId);
  for (const body of [{ email: 'outro@example.com' }, { email: novo.email }, { name: 'Trocado', cpf: '52998224725', phone: '11999999999' }]) {
    const recusa = await patch(sessaoNovo.accessToken, body);
    assert.deepEqual([recusa.status, recusa.reason], [409, 'personal_data_not_pending'], JSON.stringify(body));
  }
  assert.deepEqual(await retrato(novo.userId), antesNovo);

  const sessaoAntigo = await entrar(h, { tenantId: org.tenantId, email: antigo.email, password: antigo.password });
  const antes = await retrato(antigo.userId);
  const outroEmail = await patch(sessaoAntigo.accessToken, { cpf: '11144477735', phone: '11999999999', name: 'Trocado', email: 'outro@example.com' });
  assert.deepEqual([outroEmail.status, outroEmail.reason], [422, 'email_confirmation_mismatch']);
  assert.deepEqual(await retrato(antigo.userId), antes);

  const conta = async (accessToken: string) => (await fetch(`${h.baseUrl}/api/v1/me/account`, { headers: { authorization: `Bearer ${accessToken}` } })).status;
  const parcial = await patch(sessaoAntigo.accessToken, { cpf: '11144477735', phone: '11999999999' });
  assert.equal(parcial.status, 200);
  assert.deepEqual([parcial.data.completed, parcial.data.personalData.falta, parcial.data.session], [false, ['name', 'email'], undefined]);
  assert.equal(await conta(sessaoAntigo.accessToken), 403);
  const soNome = await patch(sessaoAntigo.accessToken, { name: 'Pessoa Antiga' });
  assert.deepEqual([soNome.data.completed, soNome.data.personalData.falta], [false, ['email']]);
  assert.equal(await conta(sessaoAntigo.accessToken), 403);

  const completo = await patch(sessaoAntigo.accessToken, { email: ` ${antigo.email.toUpperCase()} ` });
  assert.equal(completo.data.completed, true);
  assert.equal(await conta(completo.data.session.accessToken), 200);
  const final = await retrato(antigo.userId);
  assert.equal(final.pessoa.email, antes.pessoa.email);
  assert.equal(final.pessoa.name, 'Pessoa Antiga');
  assert.deepEqual(final.entrada, antes.entrada);

  const deNovo = await patch(completo.data.session.accessToken, { phone: '11888888888' });
  assert.deepEqual([deNovo.status, deNovo.reason], [409, 'personal_data_not_pending']);
  assert.deepEqual(await retrato(antigo.userId), final);
});

test('HTTP e PostgreSQL: renovação publica o status de dados pessoais até a conclusão', async () => {
  const org = await novaOrganizacao(h, 'cad-pessoal-refresh');
  const antigo = await novoUsuario(h, org.tenantId, 'refresh-antigo', 'operator');
  const novo = await novoUsuario(h, org.tenantId, 'refresh-novo', 'operator');
  const entrarNaOrg = (usuario: typeof antigo) => entrar(h, {
    tenantId: org.tenantId, email: usuario.email, password: usuario.password,
  });
  const renovar = async (refreshToken: string) => {
    const resposta = await fetch(`${h.baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    assert.equal(resposta.status, 200);
    return (await resposta.json()).data;
  };
  const conta = (accessToken: string) => fetch(`${h.baseUrl}/api/v1/me/account`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });

  await h.admin.user.update({ where: { id: antigo.userId }, data: { personal_data_origin: 'legacy' } });
  const sessaoAntigo = await entrarNaOrg(antigo);
  const inicio = new Date(Date.now() - 49 * 60 * 60 * 1000);
  await h.admin.user.update({
    where: { id: antigo.userId },
    data: { personal_data_clock_started_at: inicio },
  });
  const bloqueada = await renovar(sessaoAntigo.refreshToken);
  assert.deepEqual(bloqueada.personalData, {
    falta: ['cpf', 'phone', 'name', 'email'],
    prazoEm: new Date(inicio.getTime() + 48 * 60 * 60 * 1000).toISOString(),
    bloqueado: true,
  });
  assert.equal((await conta(bloqueada.accessToken)).status, 403);

  const conclusao = await fetch(`${h.baseUrl}/api/v1/users/me/personal-data`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${bloqueada.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ cpf: '52998224725', phone: '11999999999', name: 'Pessoa Completa', email: antigo.email }),
  });
  assert.equal(conclusao.status, 200);
  assert.equal((await conclusao.json()).data.completed, true);

  const plena = await renovar(bloqueada.refreshToken);
  assert.equal(plena.personalData, null);
  assert.equal((await conta(plena.accessToken)).status, 200);

  const sessaoNovo = await entrarNaOrg(novo);
  assert.equal((await renovar(sessaoNovo.refreshToken)).personalData, null);
});
