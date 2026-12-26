import 'dotenv/config';
import assert from 'node:assert/strict';
import test from 'node:test';
import { montarSessaoReal, desmontarSessaoReal, novaOrganizacao, novoUsuario, entrar } from './helpers/users-seg-desativado-sessao.js';

process.env.CORE_SAAS_PERSISTENCE = 'prisma';
process.env.LOG_LEVEL = 'silent';

test('HTTP e PostgreSQL: prazo, conclusão, CPF duplicado e atomicidade', async () => {
  assert.ok(process.env.DATABASE_URL, 'DATABASE_URL é obrigatório');
  const h = await montarSessaoReal(process.env.DATABASE_URL);
  try {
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
  } finally { await desmontarSessaoReal(h); }
});
