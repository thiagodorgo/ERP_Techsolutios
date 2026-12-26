import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { CoreSaasRegistry } from '../src/modules/core-saas/services/core-saas.service.js';
import { MemoryCoreSaasAdapter } from '../src/modules/core-saas/services/memory-core-saas.adapter.js';
import { InMemoryCoreSaasStore } from '../src/modules/core-saas/store/core-saas.store.js';

test('rota mensal exige permissao propria e preserva relatorio historico', async (t) => {
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0);
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/notification-edicts`;
  const headers = { 'x-tenant-id': '11111111-1111-4111-8111-111111111111', 'x-user-id': '33333333-3333-4333-8333-333333333333', 'x-role': 'manager' };
  const historic = await fetch(`${base}?month=2026-11`, { headers: { ...headers, 'x-permissions': 'reports:read' } });
  assert.equal(historic.status, 200);
  const denied = await fetch(`${base}/monthly?month=2026-11`, { headers: { ...headers, 'x-permissions': 'reports:read' } });
  assert.equal(denied.status, 403);
  const allowed = await fetch(`${base}/monthly?month=2026-11`, { headers: { ...headers, 'x-permissions': 'impound:notice_edict' } });
  assert.equal(allowed.status, 200);
  const body = await allowed.json() as { data: { month: string; totalRecords: number } };
  assert.equal(body.data.month, '2026-11');
  assert.equal(body.data.totalRecords, 0);
});

test('portal exige sessao para a previa mensal', async (t) => {
  const { createPortalApp } = await import('../src/portal-app.js');
  const server = createPortalApp().listen(0);
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/authority/notification-edicts?month=2026-11`;
  const response = await fetch(url, { headers: { authorization: 'Bearer invalido' } });
  assert.equal(response.status, 401);
  const invalidMonth = await fetch(url.replace('2026-11', '0000-01'), { headers: { authorization: 'Bearer invalido' } });
  assert.equal(invalidMonth.status, 400);
});

test('previa mensal rejeita intervalo fornecido pelo cliente', async (t) => {
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0);
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/notification-edicts/monthly`;
  const headers = { 'x-tenant-id': '11111111-1111-4111-8111-111111111111', 'x-user-id': '33333333-3333-4333-8333-333333333333', 'x-role': 'manager', 'x-permissions': 'impound:notice_edict' };
  const response = await fetch(`${base}?month=2026-11&from=2026-01-01`, { headers });
  assert.equal(response.status, 400);
});
