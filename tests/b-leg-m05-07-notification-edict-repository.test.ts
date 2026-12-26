import assert from 'node:assert/strict';
import test from 'node:test';
import { PrismaNoticeEdictRepository } from '../src/modules/impound/impound.notification-edict.repository.js';

test('escopo vazio nao consulta notificacoes', async () => {
  const client = { $transaction: async () => { throw new Error('consulta indevida'); } };
  const repository = new PrismaNoticeEdictRepository(client as never);
  assert.deepEqual(await repository.list({ tenantId: 'org', month: '2026-12', unitIds: [] }), []);
  assert.deepEqual(await repository.list({ tenantId: 'org', month: '2026-12', yardIds: [], branchIds: [] }), []);
});

test('consulta usa organizacao, mes civil e estados elegiveis', async () => {
  let sql = '';
  let values: unknown[] = [];
  const tx = {
    $executeRaw: async () => 1,
    $queryRaw: async (parts: TemplateStringsArray, ...params: unknown[]) => { sql = parts.join('?'); values = params; return []; },
  };
  const client = { $transaction: async (fn: (arg: typeof tx) => Promise<unknown>) => fn(tx) };
  const repository = new PrismaNoticeEdictRepository(client as never);
  assert.deepEqual(await repository.list({ tenantId: 'org', month: '2026-11' }), []);
  assert.match(sql, /n\.tenant_id\s*=/);
  assert.match(sql, /n\.kind = 'COMPLEMENTARY_EDICT'/);
  assert.match(sql, /n\.status IN \('DUE', 'ISSUED'\)/);
  assert.match(sql, /n\.due_at AT TIME ZONE/);
  assert.match(sql, /EXISTS\s*\(\s*SELECT 1\s+FROM process_legal_restrictions r/i);
  assert.match(sql, /r\.tenant_id\s*=\s*ip\.tenant_id/);
  assert.match(sql, /r\.process_id\s*=\s*ip\.id/);
  assert.match(sql, /r\.type\s*=\s*'FINANCING'/);
  assert.match(sql, /r\.valid_from\s*<\s*CURRENT_TIMESTAMP/i);
  assert.match(sql, /r\.valid_to IS NULL OR r\.valid_to\s*>=\s*CURRENT_TIMESTAMP/i);
  assert.ok(values.includes('org'));
  assert.ok(values.includes('2026-11-01'));
});
