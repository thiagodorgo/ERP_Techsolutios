import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { renderNoticeEdictPdf } from '../src/modules/impound/impound.notification-edict.pdf.js';
import { createApp } from '../src/app.js';
import { CoreSaasRegistry } from '../src/modules/core-saas/services/core-saas.service.js';
import { MemoryCoreSaasAdapter } from '../src/modules/core-saas/services/memory-core-saas.adapter.js';
import { DEFAULT_ROLES, resolvePermissionsForRoles } from '../src/modules/core-saas/permissions/catalog.js';
import { InMemoryCoreSaasStore } from '../src/modules/core-saas/store/core-saas.store.js';

test('T-05 rota mensal exige permissao propria e preserva relatorio historico', async (t) => {
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/notification-edicts`;
  const headers = { 'x-tenant-id': '11111111-1111-4111-8111-111111111111', 'x-user-id': '33333333-3333-4333-8333-333333333333', 'x-role': 'manager' };
  const historic = await fetch(`${base}?month=2026-11`, { headers: { ...headers, 'x-permissions': 'reports:read,impound:notice_edict' } });
  assert.equal(historic.status, 200);
  const denied = await fetch(`${base}/monthly?month=2026-11`, { headers: { ...headers, 'x-permissions': 'reports:read' } });
  assert.equal(denied.status, 403);
  const denial = await denied.json() as { error: { code: string; reason: string } };
  assert.equal(denial.error.code, 'FORBIDDEN');
  assert.equal(denial.error.reason, 'permission_required');
  const allowed = await fetch(`${base}/monthly?month=2026-11`, { headers: { ...headers, 'x-permissions': 'impound:notice_edict' } });
  assert.equal(allowed.status, 200);
  const body = await allowed.json() as { data: { month: string; totalRecords: number } };
  assert.equal(body.data.month, '2026-11');
  assert.equal(body.data.totalRecords, 0);
  const pdfUrl = `${base}/monthly/pdf?month=2026-11`;
  const deniedPdf = await fetch(pdfUrl, { headers: { ...headers, 'x-permissions': 'reports:read' } });
  assert.equal(deniedPdf.status, 403);
  assert.deepEqual(await deniedPdf.json(), denial);

  const pdf = await fetch(pdfUrl, { headers: { ...headers, 'x-permissions': 'impound:notice_edict' } });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.headers.get('cache-control'), 'private, no-store');
  assert.match(pdf.headers.get('content-disposition') ?? '', /^attachment;.*edital-2026-11\.pdf/);
  assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), renderNoticeEdictPdf({
    month: body.data.month, totalRecords: body.data.totalRecords, items: [],
    incompleteRows: 0, hasIncompleteRequiredFields: false,
  }));

  const invalidPdf = await fetch(`${pdfUrl}&yard_id=outro`, {
    headers: { ...headers, 'x-permissions': 'impound:notice_edict' },
  });
  assert.equal(invalidPdf.status, 400);

  for (const role of ['tenant_admin', 'manager']) {
    const approvedRole = await fetch(`${base}/monthly?month=2026-11`, {
      headers: { ...headers, 'x-role': role },
    });
    assert.equal(approvedRole.status, 200, role);
  }
  const tenantFilter = await fetch(`${base}/monthly?month=2026-11&tenantId=22222222-2222-4222-8222-222222222222`, {
    headers,
  });
  assert.equal(tenantFilter.status, 400);
});

test('portal exige sessao para a previa mensal', async (t) => {
  const { createPortalApp } = await import('../src/portal-app.js');
  const server = createPortalApp().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/authority/notification-edicts?month=2026-11`;
  const response = await fetch(url, { headers: { authorization: 'Bearer invalido' } });
  assert.equal(response.status, 401);
  const invalidMonth = await fetch(url.replace('2026-11', '0000-01'), { headers: { authorization: 'Bearer invalido' } });
  assert.equal(invalidMonth.status, 400);
});

test('previa mensal rejeita intervalo fornecido pelo cliente', async (t) => {
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/notification-edicts/monthly`;
  const headers = { 'x-tenant-id': '11111111-1111-4111-8111-111111111111', 'x-user-id': '33333333-3333-4333-8333-333333333333', 'x-role': 'manager', 'x-permissions': 'impound:notice_edict' };
  const response = await fetch(`${base}?month=2026-11&from=2026-01-01`, { headers });
  assert.equal(response.status, 400);
  const padded = await fetch(`${base}?month=%202026-11`, { headers });
  assert.equal(padded.status, 400);
  const duplicate = await fetch(`${base}?month=2026-11&month=2026-12`, { headers });
  assert.equal(duplicate.status, 400);
});


test('T-10 catalogo e migracao concedem a chave somente aos dois perfis decididos', () => {
  const key = 'impound:notice_edict';
  const expected = ['manager', 'tenant_admin'];
  assert.deepEqual(DEFAULT_ROLES.filter((role) => resolvePermissionsForRoles([role]).includes(key)).sort(), expected);

  const sql = readFileSync(new URL(
    '../prisma/migrations/20261230140000_add_impound_notice_edict_permission/migration.sql',
    import.meta.url,
  ), 'utf8');
  assert.match(sql, /^BEGIN;[\s\S]*COMMIT;\s*$/);
  const grants = sql.match(/WHERE r\.key IN \(([^)]+)\) AND p\.key = 'impound:notice_edict'/);
  assert.ok(grants?.[1]);
  assert.deepEqual(grants[1].split(',').map((role) => role.trim()).sort(), expected.map((role) => `'${role}'`));
});
