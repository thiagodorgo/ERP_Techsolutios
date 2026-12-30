import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { PrismaAuthorityPortalQueueRepository } from "../src/modules/authority/authority-portal-queue.repository.js";
import { AuthorityPortalQueueService } from "../src/modules/authority/authority-portal-queue.service.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { RlsPrismaImpoundDocumentRepository } from "../src/modules/impound/impound.document-prisma.repository.js";
import { RlsPrismaPresentationRepository } from "../src/modules/impound/impound.presentation-prisma.repository.js";
import { toPresentationDetailDto, toPresentationHistoryDto } from "../src/modules/impound/impound.presentation.dto.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createPortalApp } from "../src/portal-app.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const now = new Date("2026-12-26T15:00:00Z");
const due = new Date("2026-12-25T15:00:00Z");
const sessionSecret = "test-presentation-db-authority-session-secret";
const marker = "PRIVATE-08C-DB";
const areaPath = "/portal/v1/authority/presentations";

test("M05-08c: apresentações da autoridade no PostgreSQL", { skip: !connectionString && "PostgreSQL integration" }, async t => {
  assert.ok(connectionString);
  const admin = createPrismaClient(connectionString);
  const organization = randomUUID();
  const other = randomUUID();
  const profile = randomUUID();
  const otherProfile = randomUUID();
  const root = randomUUID();
  const child = randomUUID();
  const sister = randomUUID();
  const otherRoot = randomUUID();
  const tenantIds = [organization, other];
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  t.after(async () => {
    try {
      if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
      await role?.drop();
    } finally {
      try {
        await admin.$transaction(async tx => {
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await tx.$executeRaw`DELETE FROM impound_presentation_versions WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM impound_presentations WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM process_notifications WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM impound_releases WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM work_orders WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM authority_credentials WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM authority_units WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM legacy_import_issues WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM legacy_record_maps WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM historical_records WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM legacy_import_batches WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ANY(${tenantIds}::uuid[])`;
          await tx.$executeRaw`DELETE FROM tenants WHERE id = ANY(${tenantIds}::uuid[])`;
        });
      } finally {
        await admin.$disconnect();
      }
    }
  });
  role = await createEphemeralRole(admin, connectionString);

  for (const [tenantId, profileId] of [[organization, profile], [other, otherProfile]]) {
    await admin.tenant.create({ data: { id: tenantId, name: marker + "-ORGAO", slug: `m0508c-${tenantId}` } });
    await admin.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
      VALUES (${profileId}::uuid, ${tenantId}::uuid, ${marker}, 'PUBLIC_AGREEMENT')`;
  }
  for (const [id, tenantId, parentId] of [
    [root, organization, null], [child, organization, root], [sister, organization, null], [otherRoot, other, null],
  ]) {
    await admin.$executeRaw`INSERT INTO authority_units (id, tenant_id, name, parent_unit_id, kind, is_active)
      VALUES (${id}::uuid, ${tenantId}::uuid, ${id}, ${parentId}::uuid, 'ORGAO', true)`;
  }

  async function seed(
    tenantId: string, profileId: string, unitId: string, dueAt: Date,
    notice: "issued" | "legacy" | "archive-only" | "none" | "writer",
  ) {
    const orderId = randomUUID();
    const processId = randomUUID();
    const releaseId = randomUUID();
    const id = randomUUID();
    const noticeId = notice === "issued" ? randomUUID() : null;
    const sourceKey = notice === "legacy" || notice === "archive-only" || notice === "writer" ? randomUUID() : null;
    const plate = notice === "writer" ? "WRT1A01" : "TST0A01";
    const hash = sourceKey ? "b".repeat(64) : null;
    await admin.$executeRaw`INSERT INTO work_orders (id, tenant_id, code, title, authority_unit_id)
      VALUES (${orderId}::uuid, ${tenantId}::uuid, ${orderId}, ${marker}, ${unitId}::uuid)`;
    await admin.$executeRaw`INSERT INTO impound_processes
      (id, tenant_id, profile_id, service_order_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
      VALUES (${processId}::uuid, ${tenantId}::uuid, ${profileId}::uuid, ${orderId}::uuid, ${marker},
        false, 'RELEASED_FOR_REPAIR', ${due}, ${plate})`;
    await admin.$executeRaw`INSERT INTO impound_releases (id, tenant_id, process_id, kind, status, released_at, repair_deadline)
      VALUES (${releaseId}::uuid, ${tenantId}::uuid, ${processId}::uuid, 'FOR_REPAIR', 'AUTHORIZED', ${due}, ${dueAt})`;
    if (noticeId) {
      await admin.$executeRaw`INSERT INTO process_notifications
        (id, tenant_id, process_id, kind, status, due_at, issued_at, channel, recipient_ref, issue_note)
        VALUES (${noticeId}::uuid, ${tenantId}::uuid, ${processId}::uuid, 'REPAIR_PRESENTATION_OVERDUE',
          'ISSUED', ${dueAt}, ${due}, 'POSTAL', ${marker + "-DESTINATARIO"}, ${marker + "-AVISO"})`;
    }
    if (notice === "writer") {
      assert.ok(sourceKey && hash && role);
      const batchId = randomUUID();
      await admin.$executeRaw`INSERT INTO legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
        VALUES (${batchId}::uuid, ${tenantId}::uuid, 'synthetic', '1', '1', '1', 'people')`;
      const payload = JSON.stringify({
        ve_id: sourceKey, ve_empresa: "1", ve_status: "Apresentado", ve_apagado: "N", ve_notificado: "S",
        ve_veic_placa: plate, ve_data_saida: "2026-12-25", ve_data_apresentacao: "2026-12-26",
        ve_obs: marker + "-OBS", ve_prop_nome: marker + "-NOME",
      });
      await admin.$executeRaw`INSERT INTO historical_records
        (tenant_id, source_system, source_table, source_key, record_class, period_state, payload,
         payload_schema_version, integrity_sha256, import_batch_id)
        VALUES (${tenantId}::uuid, 'legacy-erp', 'veiculos_apresentar', ${sourceKey}, 'historical',
          'closed', ${payload}::jsonb, 'veiculos_apresentar@1', ${hash}, ${batchId}::uuid)`;
      const writer = new PrismaLegacyImportRepository(role.client);
      const result = await writer.projectM05Presentations(tenantId, {
        sourceSystem: "legacy-erp", importBatchId: batchId, actorUserId: null,
        sourceRecords: [{ sourceKey, integritySha256: hash }], saveReconciliation: false,
      });
      assert.equal(result.projected, 1);
      const projected = await admin.impoundPresentation.findFirstOrThrow({
        where: { tenant_id: tenantId, release_id: releaseId }, select: { id: true },
      });
      return { id: projected.id, processId, orderId, releaseId, noticeId, versionId: null, actorId: null, sourceKey };
    }
    if (sourceKey) {
      const payload = JSON.stringify({ ve_status: " Notificado ", ve_observacao: marker + "-NOTA" });
      await admin.$executeRaw`INSERT INTO historical_records (tenant_id, source_system, source_table, source_key,
        record_class, period_state, payload, payload_schema_version, integrity_sha256, content_ref)
        VALUES (${tenantId}::uuid, 'legacy-erp', 'veiculos_apresentar', ${sourceKey}, 'historical',
          'closed', ${payload}::jsonb, 'veiculos_apresentar@1', ${hash}, ${marker + "-STORAGE"})`;
    }
    await admin.$executeRaw`INSERT INTO impound_presentations
      (id, tenant_id, process_id, release_id, due_at, notification_id, origin, legacy_source_key, legacy_payload_hash, created_at)
      VALUES (${id}::uuid, ${tenantId}::uuid, ${processId}::uuid, ${releaseId}::uuid, ${dueAt}, ${noticeId}::uuid,
        ${sourceKey ? "LEGACY_IMPORT" : "MANUAL"}, ${sourceKey}, ${hash}, ${due})`;
    if (sourceKey) {
      const importVersionId = randomUUID();
      await admin.$executeRaw`INSERT INTO impound_presentation_versions
        (id, tenant_id, presentation_id, process_id, version, kind, snapshot, previous_due_at, due_at)
        VALUES (${importVersionId}::uuid, ${tenantId}::uuid, ${id}::uuid, ${processId}::uuid, 1, 'LEGACY_IMPORT',
          jsonb_build_object('origin', 'LEGACY_IMPORT', 'legacySourceKey', ${sourceKey}::text, 'notified', true,
            'originLabel', 'importado do sistema antigo', 'dueAt', ${dueAt.toISOString()}::text), ${dueAt}, ${dueAt})`;
      if (notice === "legacy") {
        await admin.$executeRaw`UPDATE impound_presentations SET legacy_notice_version_id = ${importVersionId}::uuid
          WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;
      }
    }
    const versionId = randomUUID();
    const snapshot = JSON.stringify({
      ownerName: marker + "-NOME", ownerDocument: marker + "-DOCUMENTO", ownerCnh: marker + "-CNH",
      ownerPhone: marker + "-TELEFONE", ownerStreet: marker + "-ENDERECO", note: marker + "-NOTA",
      repair: marker + "-REPARO", storageKey: marker + "-STORAGE", attachmentId: marker + "-ANEXO",
    });
    const correctedAt = new Date(due.getTime() - 60_000);
    const actorId = randomUUID();
    await admin.$executeRaw`INSERT INTO impound_presentation_versions
      (id, tenant_id, process_id, presentation_id, version, kind, snapshot, previous_due_at, due_at,
        previous_version_id, reason, recorded_by, recorded_at)
      SELECT ${versionId}::uuid, original.tenant_id, original.process_id, original.presentation_id, 2,
        'CORRECTION', ${snapshot}::jsonb, ${dueAt}, ${dueAt}, original.id,
        ${marker + "-MOTIVO"}, ${actorId}::uuid, ${correctedAt}
      FROM impound_presentation_versions original
      WHERE original.tenant_id = ${tenantId}::uuid AND original.presentation_id = ${id}::uuid
        AND original.version = 1`;
    await admin.$executeRaw`UPDATE impound_presentations SET version = 2
      WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;
    return { id, processId, orderId, releaseId, noticeId, versionId, actorId, sourceKey };
  }

  const issued = await seed(organization, profile, root, due, "issued");
  const legacy = await seed(organization, profile, child, new Date(due.getTime() + 1), "legacy");
  const outside = await seed(organization, profile, sister, due, "none");
  const foreign = await seed(other, otherProfile, otherRoot, due, "none");
  const credentials = new PrismaAuthorityCredentialRepository(role.client);
  const credential = await credentials.create({
    tenantId: organization, authorityName: marker, username: `m0508c-${organization}`,
    passwordHash: "unused-portal-test", createdBy: null, authorityUnitId: root,
  });
  const queue = new PrismaAuthorityPortalQueueRepository(role.client);
  const service = new AuthorityPortalQueueService({
    tenantId: organization, credentials, queue, units: new PrismaAuthorityUnitRepository(role.client),
    accessLog: new InMemoryPortalAccessLogRepository(), antiAbuse: new AntiAbuse(AUTHORITY_ANTI_ABUSE_DEFAULTS),
    logSecret: "test-presentation-db-log-secret", sessionSecret, minLatencyMs: 0, now: () => now.getTime(),
  });
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, async () => service);
  const httpServer = createPortalApp({ authorityRouter: router }).listen(0, "127.0.0.1");
  server = httpServer;
  await new Promise<void>(resolve => httpServer.once("listening", resolve));
  const session = await signAuthoritySession({ credentialId: credential.id }, { secret: sessionSecret });

  async function get(suffix = "") {
    const response = await fetch(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}${areaPath}${suffix}`, {
      headers: { authorization: `Bearer ${session}` },
    });
    const text = await response.text();
    return { status: response.status, text, data: JSON.parse(text).data };
  }
  const path = (row: { processId: string; id: string }) => `/${row.processId}/${row.id}`;

  await t.test("M05-08c T-CD01: PostgreSQL recorta organização, unidade e proveniência atual da OS", async () => {
    const first = await get("?state=OVERDUE&limit=1");
    assert.equal(first.status, 200);
    assert.deepEqual([first.data.total, first.data.items[0]?.presentationId, first.data.items[0]?.overdue], [2, issued.id, true]);
    const second = await get("?state=OVERDUE&limit=1&offset=1");
    assert.deepEqual([second.data.total, second.data.items[0]?.presentationId, second.data.items[0]?.state], [2, legacy.id, "NOTIFIED"]);
    assert.deepEqual(await queue.listPresentations({ tenantId: organization, unitIds: [], limit: 10, offset: 0, now }), { items: [], total: 0 });
    const missing = await get(`/${issued.processId}/${randomUUID()}`);
    assert.equal(missing.status, 404);
    for (const row of [outside, foreign]) assert.deepEqual(await get(path(row)), missing);
    await admin.$executeRaw`UPDATE work_orders SET authority_unit_id = ${sister}::uuid
      WHERE tenant_id = ${organization}::uuid AND id = ${issued.orderId}::uuid`;
    try {
      assert.deepEqual(await get(path(issued)), missing);
      assert.equal((await get("?state=NOTIFIED")).data.total, 1);
    } finally {
      await admin.$executeRaw`UPDATE work_orders SET authority_unit_id = ${root}::uuid
        WHERE tenant_id = ${organization}::uuid AND id = ${issued.orderId}::uuid`;
    }
  });

  await t.test("M05-08c T-CD02: lista, detalhe, histórico e impresso omitem identificadores internos e PII", async () => {
    const allowed = ["dueAt", "overdue", "presentationId", "processId", "state", "vehiclePlate"];
    const list = await get();
    assert.equal(list.status, 200);
    assert.equal(list.data.total, 2);
    for (const item of list.data.items) assert.deepEqual(Object.keys(item).sort(), allowed);
    for (const row of [issued, legacy]) {
      const detail = await get(path(row));
      const history = await get(path(row) + "/history");
      const print = await get(path(row) + "/print");
      assert.equal(detail.status, 200);
      assert.equal(history.status, 200);
      assert.equal(print.status, 200);
      assert.deepEqual(Object.keys(detail.data).sort(), allowed);
      assert.equal(detail.data.state, "NOTIFIED");
      assert.deepEqual(Object.keys(history.data).sort(), ["items"]);
      assert.deepEqual(print.data, history.data);
      for (const item of history.data.items) assert.deepEqual(Object.keys(item).sort(), ["occurredAt", "state", "type"]);
      const notices = history.data.items.filter((item: { type: string }) => item.type === "NOTIFIED" || item.type === "LEGACY_NOTIFIED");
      assert.deepEqual(notices, [row === issued
        ? { type: "NOTIFIED", state: "NOTIFIED", occurredAt: due.toISOString() }
        : { type: "LEGACY_NOTIFIED", state: "NOTIFIED", occurredAt: null }]);
      for (const response of [list, detail, history, print]) {
        for (const secret of [marker, organization, other, row.releaseId, row.noticeId, row.versionId, row.actorId, row.sourceKey]) {
          if (secret !== null) assert.ok(!response.text.includes(secret), secret);
        }
      }
    }
  });
  await t.test("T-08C-LIMITE-DB: prazo igual, durante o dia e na virada em São Paulo", async () => {
    const row = await seed(organization, profile, root, now, "archive-only");
    for (const [instant, state, overdue, expectedTotal] of [
      [now, "OPEN", false, 2],
      [new Date(now.getTime() + 1), "OPEN", false, 2],
      [new Date("2026-12-27T02:59:59.999Z"), "OPEN", false, 2],
      [new Date("2026-12-27T03:00:00.000Z"), "OVERDUE", true, 3],
    ] as const) {
      const scope = { tenantId: organization, unitIds: [root, child], now: instant };
      const list = await queue.listPresentations({ ...scope, limit: 20, offset: 0 });
      const filtered = await queue.listPresentations({ ...scope, state: "OVERDUE", limit: 20, offset: 0 });
      const detail = await queue.findPresentation({ ...scope, processId: row.processId, presentationId: row.id }, false);
      const listed = list.items.find(item => item.presentationId === row.id);
      assert.deepEqual([list.total, listed?.state, listed?.overdue], [3, state, overdue]);
      assert.equal(filtered.total, expectedTotal);
      assert.equal(filtered.items.some(item => item.presentationId === row.id), overdue);
      assert.deepEqual([detail?.row.state, detail?.row.overdue], [state, overdue]);
    }
  });

  await t.test("M05-08b/08c T-E14-04/T-E14-08: ERP, termo e portal leem os atos do escritor M05", async () => {
    const row = await seed(organization, profile, child, due, "writer");
    assert.ok(role);
    const repo = new RlsPrismaPresentationRepository(role.client);
    const documents = new RlsPrismaImpoundDocumentRepository(role.client);
    const facts = await repo.history(organization, row.processId, row.id);
    assert.ok(facts);
    const closedAt = "2026-12-26T00:00:00.000Z";
    const originLabel = "importado do sistema antigo";
    const expected = [
      { kind: "NOTIFIED", occurredAt: null, originLabel },
      { kind: "PRESENTED", occurredAt: closedAt, originLabel },
    ];
    const detail = toPresentationDetailDto(facts, now);
    assert.equal(detail.state, "PRESENTED");
    assert.equal(detail.presentedAt, closedAt);
    assert.equal(detail.overdue, false);
    assert.deepEqual(detail.acts, expected.map(act => ({ ...act, actorId: null, reason: null, proofId: null })));
    assert.deepEqual(toPresentationHistoryDto(facts).acts, detail.acts);
    const term = await documents.findRepairPresentationSubject(organization, row.processId, row.id);
    assert.deepEqual(term?.historicalActs, expected);
    assert.equal(term?.presentedAt?.toISOString(), closedAt);

    const page = await get("?state=PRESENTED&limit=1");
    assert.equal(page.status, 200);
    assert.deepEqual([page.data.total, page.data.items[0]?.presentationId], [1, row.id]);
    assert.equal((await get(path(row))).data.state, "PRESENTED");
    const history = await get(path(row) + "/history");
    const print = await get(path(row) + "/print");
    assert.equal(history.status, 200);
    assert.equal(print.status, 200);
    assert.deepEqual(print.data, history.data);
    assert.deepEqual(history.data.items, [
      { type: "LEGACY_PRESENTED", state: "PRESENTED", occurredAt: closedAt },
      { type: "LEGACY_NOTIFIED", state: "NOTIFIED", occurredAt: null },
    ]);
  });
});
