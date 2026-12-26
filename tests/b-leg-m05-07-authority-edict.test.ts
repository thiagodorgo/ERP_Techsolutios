import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthorityReportService } from '../src/modules/authority/authority-report.service.js';
import { createMemoryNotificationEdictService } from '../src/modules/reports/notification-edict.service.js';
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository, signAuthoritySession } from '../src/modules/portal-shared/index.js';

test('portal mensal usa somente unidade e descendentes da credencial ativa', async () => {
  let status = 'ACTIVE';
  const queries: unknown[] = [];
  const repository = { list: async (q: unknown) => { queries.push(q); return []; } };
  const service = new AuthorityReportService({
    tenantId: 'organizacao',
    credentials: { findById: async () => ({ status, authorityUnitId: 'raiz' }) } as never,
    units: { descendantUnitIds: async () => ['raiz', 'filha'] },
    accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret: 'segredo-para-log-do-teste', sessionSecret: 'segredo-para-sessao-do-teste-123456789', minLatencyMs: 0,
    edicts: createMemoryNotificationEdictService(), noticeEdicts: repository,
  });
  const session = await signAuthoritySession({ credentialId: '11111111-1111-4111-8111-111111111111' }, { secret: 'segredo-para-sessao-do-teste-123456789' });
  const ctx = { authorization: `Bearer ${session}`, ip: '127.0.0.1', month: '2026-11', limit: 50, offset: 0 };
  const result = await service.monthlyEdicts(ctx);
  assert.equal(result.kind, 'ok');
  assert.deepEqual(queries, [{ tenantId: 'organizacao', unitIds: ['raiz', 'filha'], month: '2026-11' }]);
  status = 'SUSPENDED';
  assert.equal((await service.monthlyEdicts(ctx)).kind, 'session_invalid');
  assert.equal(queries.length, 1);
});
