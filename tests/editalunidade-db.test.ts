import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { createPrismaClient } from '../src/database/pg-connection.js';
import { InMemoryAuthorityCredentialRepository } from '../src/modules/authority/authority-credential.repository.js';
import { AUTHORITY_LOCATION_NOTICE_VERSION } from '../src/modules/authority/authority-location-notice.js';
import { createAuthorityPortalRouter } from '../src/modules/authority/authority-portal.routes.js';
import { AuthorityPortalService } from '../src/modules/authority/authority-portal.service.js';
import { PrismaAuthorityUnitRepository } from '../src/modules/authority/authority-unit.repository.js';
import { AuthorityReportService } from '../src/modules/authority/authority-report.service.js';
import { renderNoticeEdictPdf } from '../src/modules/impound/impound.notification-edict.pdf.js';
import { PrismaNoticeEdictRepository } from '../src/modules/impound/impound.notification-edict.repository.js';
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  signAuthoritySession,
} from '../src/modules/portal-shared/index.js';
import { createMemoryNotificationEdictService } from '../src/modules/reports/notification-edict.service.js';
import { createPortalApp } from '../src/portal-app.js';
import { createEphemeralRole } from './helpers/auth-identity-fixture.js';

const databaseUrl = process.env.DATABASE_URL;
const month = '2026-11';

test('T-07 T-09 HTTP: PDF e prévia da autoridade têm o mesmo conjunto autorizado', {
  skip: !databaseUrl && 'PostgreSQL integration',
}, async (t) => {
  assert.ok(databaseUrl);
  const admin = createPrismaClient(databaseUrl);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const tenantFilter = { in: [tenantId, otherTenantId] };
  const role = await createEphemeralRole(admin, databaseUrl).catch(async (error: unknown) => {
    await admin.$disconnect();
    throw error;
  });
  const units = new PrismaAuthorityUnitRepository(role.client);
  const credentials = new InMemoryAuthorityCredentialRepository();

  try {
    async function createOrganization(id: string) {
      await admin.tenant.create({ data: { id, name: 'Organização de teste', slug: `editalunidade-${id}` } });
      const profileId = randomUUID();
      await admin.$executeRaw`
        INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
        VALUES (${profileId}::uuid, ${id}::uuid, 'Perfil do edital', 'PUBLIC_AGREEMENT')
      `;
      return { id, profileId };
    }

    const organization = await createOrganization(tenantId);
    const otherOrganization = await createOrganization(otherTenantId);
    const createUnit = (organizationId: string, name: string, parentUnitId: string | null, kind: 'ORGAO' | 'DELEGACIA' | 'UOP') =>
      units.create({ tenantId: organizationId, name, parentUnitId, kind, defaultYardId: null, createdBy: null });

    const parent = await createUnit(tenantId, 'Órgão', null, 'ORGAO');
    const root = await createUnit(tenantId, 'Raiz da credencial', parent.id, 'DELEGACIA');
    const child = await createUnit(tenantId, 'Filha', root.id, 'UOP');
    const sister = await createUnit(tenantId, 'Irmã', parent.id, 'DELEGACIA');
    const otherRoot = await createUnit(otherTenantId, 'Órgão externo', null, 'ORGAO');

    const seedEdict = async (
      { id, profileId }: { id: string; profileId: string },
      unitId: string,
      occurrence: string,
      dueAt: Date,
    ) => {
      const orderId = randomUUID();
      const processId = randomUUID();
      await admin.$executeRaw`
        INSERT INTO work_orders (id, tenant_id, code, title, authority_unit_id)
        VALUES (${orderId}::uuid, ${id}::uuid, ${occurrence}, 'Remoção de teste', ${unitId}::uuid)
      `;
      await admin.$executeRaw`
        INSERT INTO impound_processes
          (id, tenant_id, profile_id, service_order_id, origin_authority, status, entered_at,
           removal_document_number, owner_name, vehicle_plate, vehicle_chassis, vehicle_brand, vehicle_model, vehicle_color)
        VALUES
          (${processId}::uuid, ${id}::uuid, ${profileId}::uuid, ${orderId}::uuid, 'Autoridade de teste',
           'ACTIVE_CUSTODY', '2026-09-15T12:00:00Z'::timestamptz,
           ${occurrence}, 'Proprietário de teste', 'TST0A01', '9BWZZZ377VT004251', 'Marca', 'Modelo', 'Azul')
      `;
      await admin.processNotification.create({ data: {
        tenant_id: id,
        process_id: processId,
        kind: 'COMPLEMENTARY_EDICT',
        status: 'DUE',
        due_at: dueAt,
      } });
    };

    const novemberDue = new Date('2026-11-15T12:00:00Z');
    await seedEdict(organization, root.id, 'DRV-RAIZ', novemberDue);
    await seedEdict(organization, child.id, 'DRV-FILHA', novemberDue);
    await seedEdict(organization, sister.id, 'DRV-IRMA', novemberDue);
    await seedEdict(otherOrganization, otherRoot.id, 'DRV-OUTRA-ORGANIZACAO', novemberDue);
    await seedEdict(organization, root.id, 'DRV-MES-ANTERIOR', new Date('2026-10-15T12:00:00Z'));

    const shared = {
      tenantId,
      credentials,
      accessLog: new InMemoryPortalAccessLogRepository(),
      logSecret: 'segredo-para-log-do-teste',
      sessionSecret: 'segredo-para-sessao-do-teste-123456789',
      minLatencyMs: 0,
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
      ...shared,
      units,
      antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
      edicts: createMemoryNotificationEdictService(),
      noticeEdicts: new PrismaNoticeEdictRepository(role.client),
    });
    const router = createAuthorityPortalRouter(
      async () => portalService, undefined, undefined, undefined, undefined, undefined, async () => reports,
    );
    const server = createPortalApp({ authorityRouter: router }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/portal/v1/authority`;
      for (const { unitId, username, occurrences } of [
        { unitId: root.id, username: 'credencial.raiz', occurrences: ['DRV-FILHA', 'DRV-RAIZ'] },
        { unitId: child.id, username: 'credencial.filha', occurrences: ['DRV-FILHA'] },
      ]) {
        const credential = await credentials.create({
          tenantId,
          authorityUnitId: unitId,
          username,
          authorityName: 'Autoridade de teste',
          passwordHash: 'fixture-nao-usada',
          createdBy: null,
        });
        const token = await signAuthoritySession({ credentialId: credential.id }, { secret: shared.sessionSecret });
        const headers = { authorization: `Bearer ${token}` };
        const accept = await fetch(`${base}/location-notice/accept`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ version: AUTHORITY_LOCATION_NOTICE_VERSION }),
        });
        assert.equal(accept.status, 204, await accept.text());

        const response = await fetch(`${base}/notification-edicts?month=${month}`, { headers });
        const body = await response.text();
        assert.equal(response.status, 200, body);
        const { data } = JSON.parse(body) as { data: Parameters<typeof renderNoticeEdictPdf>[0] & { conferenceMark: string } };
        assert.equal(data.month, month);
        assert.deepEqual(data.items.map((item) => item.occurrenceNumber).sort(), occurrences);
        assert.equal(data.totalRecords, occurrences.length);
        assert.ok(data.items.every((item) => item.creditor === 'não se aplica'));
        assert.equal(Object.hasOwn(data, 'previousMonthTotal'), false);

        const pdf = await fetch(`${base}/notification-edicts/pdf?month=${month}&conference_mark=${data.conferenceMark}`, { headers });
        assert.equal(pdf.status, 200);
        assert.equal(pdf.headers.get('content-type'), 'application/pdf');
        assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), renderNoticeEdictPdf(data));
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    try {
      await role.drop();
    } finally {
      try {
        await admin.$transaction([
          admin.processNotification.deleteMany({ where: { tenant_id: tenantFilter } }),
          admin.impoundProcess.deleteMany({ where: { tenant_id: tenantFilter } }),
          admin.workOrder.deleteMany({ where: { tenant_id: tenantFilter } }),
          admin.authorityUnit.deleteMany({ where: { tenant_id: tenantFilter } }),
          admin.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantFilter } }),
          admin.tenant.deleteMany({ where: { id: tenantFilter } }),
        ]);
      } finally {
        await admin.$disconnect();
      }
    }
  }
});
