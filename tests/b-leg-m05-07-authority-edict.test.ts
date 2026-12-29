import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createPortalApp } from '../src/portal-app.js';
import { InMemoryAuthorityCredentialRepository } from '../src/modules/authority/authority-credential.repository.js';
import { AUTHORITY_LOCATION_NOTICE_VERSION } from '../src/modules/authority/authority-location-notice.js';
import { createAuthorityPortalRouter } from '../src/modules/authority/authority-portal.routes.js';
import { AuthorityPortalService } from '../src/modules/authority/authority-portal.service.js';
import { InMemoryAuthorityUnitRepository } from '../src/modules/authority/authority-unit.repository.js';
import { renderNoticeEdictPdf } from '../src/modules/impound/impound.notification-edict.pdf.js';
import type { NoticeEdictRepository } from '../src/modules/impound/impound.notification-edict.service.js';
import { AuthorityReportService } from '../src/modules/authority/authority-report.service.js';
import { createMemoryNotificationEdictService } from '../src/modules/reports/notification-edict.service.js';
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryChallengeStore, InMemoryPortalAccessLogRepository, signAuthoritySession } from '../src/modules/portal-shared/index.js';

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


test('T-04 T-07 T-08 T-12 HTTP do portal preserva o recorte e bloqueia PDF incompleto', async (t) => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const credentials = new InMemoryAuthorityCredentialRepository();
  const units = new InMemoryAuthorityUnitRepository();
  const accessLog = new InMemoryPortalAccessLogRepository();
  const shared = {
    tenantId,
    credentials,
    accessLog,
    logSecret: 'segredo-para-log-do-teste',
    sessionSecret: 'segredo-para-sessao-do-teste-123456789',
    minLatencyMs: 0,
  };
  const createUnit = (name: string, parentUnitId: string | null = null) => units.create({
    tenantId, name, parentUnitId, kind: parentUnitId ? 'UOP' : 'ORGAO', defaultYardId: null, createdBy: null,
  });
  const root = await createUnit('Raiz');
  const child = await createUnit('Filha', root.id);
  const sibling = await createUnit('Outra unidade');
  const rows = [
    { unitId: root.id, occurrenceNumber: 'DRV-1', chassis: '123' },
    { unitId: child.id, occurrenceNumber: 'DRV-2', chassis: '456' },
    { unitId: sibling.id, occurrenceNumber: 'DRV-3', chassis: null },
  ].map((row) => ({
    ...row, plate: 'ABC1234', owner: 'Proprietario Sintetico',
    hasLien: false, creditor: null, brand: 'Marca', model: 'Modelo', color: 'Azul',
  }));
  let queries = 0;
  const repository: NoticeEdictRepository = {
    async list({ tenantId: boundTenant, month, unitIds }) {
      queries += 1;
      assert.equal(boundTenant, tenantId);
      assert.equal(month, '2026-11');
      assert.ok(unitIds);
      return rows.filter((row) => unitIds.includes(row.unitId));
    },
  };

  const portalService = new AuthorityPortalService({
    ...shared,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    challengeStore: new InMemoryChallengeStore(),
    challengeTtlMs: 120_000,
    lockThreshold: 3,
    lockDurationMs: 3_600_000,
  });
  const reports = new AuthorityReportService({
    ...shared, units,
    antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    edicts: createMemoryNotificationEdictService(),
    noticeEdicts: repository,
  });
  const router = createAuthorityPortalRouter(
    async () => portalService, undefined, undefined, undefined, undefined, undefined, async () => reports,
  );
  const server = createPortalApp({ authorityRouter: router }).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/authority`;
  const url = `${base}/notification-edicts?month=2026-11`;
  const pdfUrl = `${base}/notification-edicts/pdf?month=2026-11`;

  async function createSession(username: string, authorityUnitId: string | null) {
    const credential = await credentials.create({
      tenantId, authorityUnitId, username, authorityName: 'Autoridade de teste',
      passwordHash: 'fixture-nao-usada', createdBy: null,
    });
    const token = await signAuthoritySession({ credentialId: credential.id }, { secret: shared.sessionSecret });
    const headers = { authorization: `Bearer ${token}` };
    const accept = await fetch(`${base}/location-notice/accept`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ version: AUTHORITY_LOCATION_NOTICE_VERSION }),
    });
    assert.equal(accept.status, 204);
    return { id: credential.id, headers };
  }

  const active = await createSession('credencial.raiz', root.id);
  const permitted = await fetch(url, { headers: active.headers });
  assert.equal(permitted.status, 200);
  const { data } = await permitted.json() as { data: Parameters<typeof renderNoticeEdictPdf>[0] & { conferenceMark: string } };
  assert.deepEqual(data.items.map((row) => row.occurrenceNumber), ['DRV-1', 'DRV-2']);
  assert.equal(data.totalRecords, 2);
  assert.equal('previousMonthTotal' in data, false);
  assert.ok(data.items.every((row) => !('unitId' in row)));
  assert.ok(data.items.every((row) => row.creditor === 'não se aplica'));
  const conferred = `${pdfUrl}&conference_mark=${data.conferenceMark}`;
  const pdf = await fetch(conferred, { headers: active.headers });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.headers.get('cache-control'), 'private, no-store');
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.deepEqual(bytes, renderNoticeEdictPdf(data));
  for (const id of [tenantId, root.id, child.id, sibling.id]) {
    assert.ok(!bytes.includes(Buffer.from(id).toString('hex')));
  }
  assert.equal(queries, 2);

  const other = await createSession('credencial.outra', sibling.id);
  // Sem marca não há leitura; marca de outra unidade não abre; relação mudada também não, e nenhum arquivo sai.
  const unmarked = await fetch(pdfUrl, { headers: active.headers });
  assert.equal(unmarked.status, 400);
  assert.equal(queries, 2);
  const changed = async (headers: Record<string, string>) => {
    const refused = await fetch(conferred, { headers });
    const text = await refused.text();
    assert.equal(refused.status, 409);
    assert.equal(refused.headers.get('content-disposition'), null);
    assert.equal((JSON.parse(text) as { error: { reason: string } }).error.reason, 'changed_after_conference');
    assert.doesNotMatch(text, /%PDF-|DRV-|ABC1234|Proprietario Sintetico/);
  };
  await changed(other.headers);
  const [left] = rows.splice(1, 1);
  await changed(active.headers);
  rows.splice(1, 0, left!);
  assert.equal((await fetch(conferred, { headers: active.headers })).status, 200, 'de volta ao que foi conferido, o PDF sai');
  queries = 2;

  const incomplete = await fetch(url, { headers: other.headers });
  assert.equal(incomplete.status, 200);
  const { data: incompletePreview } = await incomplete.json() as { data: Parameters<typeof renderNoticeEdictPdf>[0] & { conferenceMark: string } };
  assert.equal(incompletePreview.incompleteRows, 1);
  assert.deepEqual(incompletePreview.items.map((item) => item.missingFields), [['chassi']]);

  const blocked = await fetch(`${pdfUrl}&conference_mark=${incompletePreview.conferenceMark}`, { headers: other.headers });
  assert.equal(blocked.status, 422);
  assert.match(blocked.headers.get('content-type') ?? '', /^application\/json\b/);
  assert.equal(blocked.headers.get('content-disposition'), null);
  const errorBody = await blocked.text();
  assert.doesNotMatch(errorBody, /%PDF-|DRV-3|ABC1234|Proprietario Sintetico/);
  assert.deepEqual(JSON.parse(errorBody), {
    error: {
      code: 'NOTICE_EDICT_INCOMPLETE', reason: 'incomplete_rows',
      message: 'Complete os campos obrigatórios antes de baixar o edital.', incompleteRows: 1,
    },
  });
  assert.equal(queries, 4);


  const padded = await fetch(`${base}/notification-edicts?month=%202026-11`, { headers: active.headers });
  assert.equal(padded.status, 400);

  const unassigned = await createSession('credencial.sem.unidade', null);
  const empty = await fetch(url, { headers: unassigned.headers });
  assert.equal(empty.status, 200);
  const { data: { conferenceMark: emptyMark, ...emptyData } } = await empty.json() as { data: { conferenceMark: string } };
  assert.match(emptyMark, /^[0-9a-f]{64}$/);
  assert.deepEqual(emptyData, { month: '2026-11', items: [], totalRecords: 0, incompleteRows: 0, hasIncompleteRequiredFields: false });

  await credentials.updateStatus(tenantId, active.id, 'SUSPENDED');
  const suspended = await fetch(url, { headers: active.headers });
  const anonymous = await fetch(url);
  assert.equal(suspended.status, 401);
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await suspended.json(), await anonymous.json());
  const deniedPdf = await fetch(conferred, { headers: active.headers });
  const anonymousPdf = await fetch(conferred);
  assert.equal(deniedPdf.status, 401);
  assert.equal(anonymousPdf.status, 401);
  assert.deepEqual(await deniedPdf.json(), await anonymousPdf.json());


  const entries = accessLog.readForTests();
  const authorized = entries.filter((entry) => entry.action === 'QUEUE_LISTED' && entry.outcome === 'AUTHORIZED');
  assert.equal(authorized.length, 8);
  const logged = JSON.stringify(entries);
  for (const value of ['ABC1234', 'Proprietario Sintetico', root.id, child.id]) {
    assert.equal(logged.includes(value), false);
  }
});
