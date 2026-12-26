import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { parseNotificationEdictMonth } from '../src/modules/impound/impound.notification-edict.validators.js';

test('valida mês do edital', () => {
  assert.deepEqual(parseNotificationEdictMonth('2026-12'), { month: '2026-12', previousMonth: '2026-11' });
  assert.deepEqual(parseNotificationEdictMonth('2026-01'), { month: '2026-01', previousMonth: '2025-12' });
  for (const value of ['2026-00', '2026-13', '26-01', '2026-1', '2026-01-01', '', undefined, ['2026-01']]) {
    assert.throws(() => parseNotificationEdictMonth(value));
  }
});

import { buildNoticeEdictPreview } from '../src/modules/impound/impound.notification-edict.service.js';

test('previa preserva linha incompleta e credor sem alienacao nao falta', () => {
  const result = buildNoticeEdictPreview('2026-12', [{ occurrenceNumber: '12', occurrenceDate: '2026-12-01', owner: 'Pessoa', creditor: null, hasLien: false, plate: 'ABC1234', chassis: ' ', brand: 'Marca', model: 'Modelo', color: 'Azul' }]);
  assert.equal(result.totalRecords, 1);
  assert.equal(result.incompleteRows, 1);
  assert.deepEqual(result.items[0]?.missingFields, ['chassi']);
  assert.equal(result.items[0]?.creditor, 'não se aplica');
  assert.equal(result.hasIncompleteRequiredFields, true);
});

test('credor sem alienacao nao bloqueia e campos internos nao aparecem', () => {
  const row = { occurrenceNumber: '12', occurrenceDate: '2026-12-01', owner: 'Pessoa', creditor: null, hasLien: false, plate: 'ABC1234', chassis: '123', brand: 'Marca', model: 'Modelo', color: 'Azul', tenantId: 'interno' };
  const result = buildNoticeEdictPreview('2026-12', [row]);
  assert.equal(result.incompleteRows, 0);
  assert.equal(result.items[0]?.creditor, 'não se aplica');
  assert.equal(JSON.stringify(result).includes('interno'), false);
});

test('comparacao mensal preserva escopo e nao revela total anterior no portal', async () => {
  const { loadNoticeEdictPreview } = await import('../src/modules/impound/impound.notification-edict.service.js');
  const calls: unknown[] = [];
  const repository = { list: async (query: { month: string }) => { calls.push(query); return query.month === '2026-11' ? [row] : [row, row]; } };
  const row = { occurrenceNumber: '1', occurrenceDate: '2026-12-01', owner: 'Pessoa', creditor: null, hasLien: false, plate: 'ABC1234', chassis: '123', brand: 'Marca', model: 'Modelo', color: 'Azul' };
  const scope = { tenantId: 'tenant', yardIds: ['yard'] };
  const internal = await loadNoticeEdictPreview(repository, '2026-12', scope, false);
  assert.equal(internal.totalRecords, 2);
  assert.equal(internal.previousMonthTotal, 1);
  assert.deepEqual(calls, [{ ...scope, month: '2026-12' }, { ...scope, month: '2026-11' }]);
  calls.length = 0;
  const portal = await loadNoticeEdictPreview(repository, '2026-12', scope, true);
  assert.equal('previousMonthTotal' in portal, false);
  assert.equal(calls.length, 1);
});

test('previa divulga somente os campos do edital', () => {
  const row = { occurrenceNumber: '42', occurrenceDate: '2026-11-01', owner: 'Pessoa', creditor: 'Credor', hasLien: true, plate: 'ABC1234', chassis: '123', brand: 'Marca', model: 'Modelo', color: 'Azul', tenant_id: 'segredo', token: 'segredo', amount: 99, storage_key: 'segredo' };
  const result = buildNoticeEdictPreview('2026-11', [row]);
  assert.deepEqual(Object.keys(result.items[0]!).sort(), ['brand', 'chassis', 'color', 'creditor', 'missingFields', 'model', 'occurrenceDate', 'occurrenceNumber', 'owner', 'plate'].sort());
  assert.equal(result.totalRecords, 1);
  assert.equal(JSON.stringify(result).includes('segredo'), false);
  assert.equal(JSON.stringify(result).includes('amount'), false);
});
