import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { legacyArchiveSelectionHash } from "../src/modules/legacy-archive/legacy-archive.audit.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const ARCHIVE = "/legacy-archive";
const APPROVALS = "/approvals/legacy-archive-exports";
const FILTERS = { screen: "yard", source_table: "vistoriacarro" } as const;
const SOURCE_SYSTEM = "legacy-synthetic";
const SOURCE_COLUMN = "vi_assinatura";
const PROOF = new Date("2026-10-01T12:00:00Z");
const GATES = ["legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_media", "legacy_archive:export"] as const;
const CHECKLIST_GATES = ["impound:read", "checklist_runs:read"] as const;
const NOT_FOUND = {
  error: { code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found", message: "Registro não encontrado." },
};
const APPROVAL_REQUIRED = {
  error: {
    code: "LEGACY_ARCHIVE_EXPORT_APPROVAL_REQUIRED",
    reason: "approval_required",
    message: "A exportação precisa de aprovação válida.",
  },
};

type Scope = { scope_type: "ORGANIZATION" } | { scope_type: "YARD"; yard_id: string } |
  { scope_type: "BRANCH"; branch_id: string };
type SeedRecord = {
  number: number;
  branchId: string;
  yardId?: string;
  source?: "vistoriacarro" | "vistoria1";
};
type RecordFixture = Awaited<ReturnType<typeof seedRecord>>;
type Session = { token: string; userId: string };

let db: PrismaClient | undefined;
let runtimeRole: EphemeralRole | undefined;
let server: Server | undefined;
let baseUrl: string;
let a: Awaited<ReturnType<typeof seedOrganization>>;
let b: Awaited<ReturnType<typeof seedOrganization>>;
let requesterA1: Session;
let requesterA2: Session;
let requesterBranch: Session;
let requesterOrg: Session;
let requesterB: Session;
let approverA: Session;
let approverB: Session;
let withoutMedia: Session;
let withoutExport: Session;
let withoutYard: Session;
// T-15c-G1 — processo de custódia no pátio A1 com a vistoria HISTÓRICA importada do M02.
let historicalProcessId: string;
let historicalRunId: string;
const HISTORICAL_RUN_AT = new Date("2023-04-10T17:30:00.000Z");
const tenants: string[] = [];
const storage = new Map<string, Buffer>();
const storageReads: string[] = [];

async function seedRecord(tx: Prisma.TransactionClient, tenantId: string, input: SeedRecord) {
  const { number, branchId, yardId, source = "vistoriacarro" } = input;
  const businessDate = new Date(Date.UTC(2024, 0, number, 3));
  const sourceKey = String(number);
  const payload = { vi_id: number };
  const record = await tx.historicalRecord.create({
    data: {
      tenant_id: tenantId, source_system: SOURCE_SYSTEM, source_table: source, source_key: sourceKey,
      record_class: "historical", period_state: "closed", branch_id: branchId, business_date: businessDate,
      payload, payload_schema_version: `${source}@1`, imported_at: PROOF,
    },
  });
  if (yardId) {
    await tx.historicalLink.create({
      data: {
        tenant_id: tenantId, historical_record_id: record.id, target_entity_type: "Yard",
        target_entity_id: yardId, relation: "record_yard", match_confidence: "exact",
      },
    });
  }

  const bytes = Buffer.from([0xff, 0xd8, number, 0xff, 0xd9]);
  const storageKey = `${tenantId}/fixture/${source}/${sourceKey}`;
  const attachment = await tx.historicalAttachment.create({
    data: {
      tenant_id: tenantId, historical_record_id: record.id, source_system: SOURCE_SYSTEM,
      source_table: source, source_key: sourceKey, source_column: SOURCE_COLUMN, piece_role: "signature",
      kind: "signature", status: "stored", content_type: "image/jpeg", storage_provider: "local",
      storage_key: storageKey, checksum_sha256: createHash("sha256").update(bytes).digest("hex"),
      size_bytes: BigInt(bytes.length), integrity_verified_at: PROOF, content_check_approved_at: PROOF,
    },
  });
  storage.set(storageKey, bytes);

  return {
    id: record.id, attachmentId: attachment.id, source, bytes, storageKey,
    dto: {
      id: record.id, deletedInSource: false, sourceTable: source, recordClass: "historical",
      periodState: "closed", businessDate: businessDate.toISOString(), payloadSchemaVersion: `${source}@1`,
      payload, importedAt: PROOF.toISOString(),
    },
  };
}

async function seedOrganization(admin: PrismaClient, label: string, multipleYards: boolean) {
  const { id: tenantId } = await admin.tenant.create({
    data: { name: `Acervo sintético ${label}`, slug: `acervo-${label}-${randomUUID()}`, modules: ["patios", "approvals"] },
  });
  tenants.push(tenantId);

  return withTenantRls(admin, tenantId, async (tx) => {
    async function seedYard(code: string) {
      const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: code, code } });
      const yard = await tx.yard.create({
        data: { tenant_id: tenantId, branch_id: branch.id, name: code, address: "Endereço sintético" },
      });
      return { branchId: branch.id, yardId: yard.id };
    }

    const firstYard = await seedYard("P1");
    const first = await seedRecord(tx, tenantId, { ...firstYard, number: 30 });
    if (!multipleYards) return { tenantId, firstYard, first };

    const secondYard = await seedYard("P2");
    // A2 e o registro só da filial ficam entre os registros de A1 na ordem do cursor.
    const otherYard = await seedRecord(tx, tenantId, { ...secondYard, number: 25 });
    const branchOnly = await seedRecord(tx, tenantId, { branchId: firstYard.branchId, number: 20 });
    const last = await seedRecord(tx, tenantId, { ...firstYard, number: 10 });
    await seedRecord(tx, tenantId, { ...firstYard, number: 9, source: "vistoria1" });
    await seedRecord(tx, tenantId, { ...secondYard, number: 8, source: "vistoria1" });
    return { tenantId, firstYard, first, secondYard, otherYard, branchOnly, last };
  });
}

before(async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é obrigatória para T-15c-S1 no backend-postgres.");
  Object.assign(process.env, {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    JWT_SECRET: "dev-only-change-me",
    JWT_EXPIRES_IN: "15m",
    CORE_SAAS_PERSISTENCE: "prisma",
  });
  const admin = createPrismaClient(url);
  db = admin;
  runtimeRole = await createEphemeralRole(admin, url);
  const client = runtimeRole.client;
  (globalThis as { prisma?: PrismaClient }).prisma = client;
  const [
    { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken },
    { LegacyArchiveService }, { PrismaLegacyArchiveReadRepository }, { RlsUserAccessScopeRepository },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/legacy-archive/legacy-archive.service.js"),
    import("../src/modules/legacy-archive/legacy-archive-prisma.repository.js"),
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
  ]);

  a = await seedOrganization(admin, "a", true);
  b = await seedOrganization(admin, "b", false);
  assert.ok(a.secondYard);

  const permissions = await Promise.all([...GATES, ...CHECKLIST_GATES, "work_orders:approve"].map((key) => ensurePermission(admin, key)));
  async function session(tenantId: string, scope: Scope, key = "manager", grants: readonly string[] = [...GATES, ...CHECKLIST_GATES]): Promise<Session> {
    return withTenantRls(admin, tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { tenant_id: tenantId, name: "Ator sintético", email: `${randomUUID()}@example.test`, status: "active" },
      });
      const role = await tx.role.findFirst({ where: { tenant_id: tenantId, key } }) ??
        await tx.role.create({
          data: { tenant_id: tenantId, key, name: key, scope: "tenant" },
        });
      await tx.rolePermission.createMany({
        data: permissions.filter((permission) => grants.includes(permission.key))
          .map((permission) => ({ role_id: role.id, permission_id: permission.id })),
        skipDuplicates: true,
      });
      await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
      await tx.userAccessScope.create({
        data: { tenant_id: tenantId, user_id: user.id, ...scope, created_by: user.id, updated_by: user.id },
      });
      const authSession = await tx.authSession.create({
        data: {
          tenant_id: tenantId, user_id: user.id,
          refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
        },
      });
      const token = await signAccessToken({
        user_id: user.id, tenant_id: tenantId, email: user.email, roles: [key], session_id: authSession.id,
      });
      return { token, userId: user.id };
    });
  }

  const org = { scope_type: "ORGANIZATION" } as const;
  const yardA1 = { scope_type: "YARD", yard_id: a.firstYard.yardId } as const;
  requesterA1 = await session(a.tenantId, yardA1);
  requesterA2 = await session(a.tenantId, { scope_type: "YARD", yard_id: a.secondYard.yardId });
  requesterBranch = await session(a.tenantId, { scope_type: "BRANCH", branch_id: a.firstYard.branchId });
  requesterOrg = await session(a.tenantId, org);
  requesterB = await session(b.tenantId, org);
  approverA = await session(a.tenantId, org, "tenant_admin", ["work_orders:approve"]);
  approverB = await session(b.tenantId, org, "tenant_admin", ["work_orders:approve"]);
  withoutMedia = await session(a.tenantId, yardA1, "operator", GATES.filter((key) => key !== "legacy_archive:read_media"));
  withoutExport = await session(a.tenantId, yardA1, "finance", GATES.filter((key) => key !== "legacy_archive:export"));
  withoutYard = await session(a.tenantId, yardA1, "viewer", GATES.filter((key) => key !== "legacy_archive:read_yard"));

  // T-15c-G1 (plano B-LEG-M02-15 :1261,:1327,:1453,:1467) — processo de custódia no pátio A1 com a
  // vistoria HISTÓRICA importada do M02: run concluída com o instante do legado + vínculo AUTO + mapa do
  // importador, a mesma tripla que o importador grava (src/modules/legacy-import/importers/m02.import.ts:285-330).
  await withTenantRls(admin, a.tenantId, async (tx) => {
    const tag = randomUUID().slice(0, 8);
    const vehicleType = await tx.vehicleType.create({
      data: { tenant_id: a.tenantId, name: `Caminhao sintetico ${tag}`, category: "TRUCK" },
    });
    const [profile] = (await tx.$queryRaw`INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${a.tenantId}::uuid, 'Orgao sintetico G1', 'PUBLIC_AGREEMENT') RETURNING id::text AS id`) as Array<{ id: string }>;
    const [process] = (await tx.$queryRaw`
      INSERT INTO impound_processes (tenant_id, profile_id, vehicle_type_id, yard_id, branch_id, vehicle_plate, origin_authority, status, entered_at)
      VALUES (${a.tenantId}::uuid, ${profile!.id}::uuid, ${vehicleType.id}::uuid, ${a.firstYard.yardId}::uuid, ${a.firstYard.branchId}::uuid, ${`HRG${tag.slice(0, 5)}`}, 'Orgao de transito sintetico', 'ACTIVE_CUSTODY', now() - interval '2 days')
      RETURNING id::text AS id
    `) as Array<{ id: string }>;
    historicalProcessId = process!.id;
    const template = await tx.checklistTemplate.create({
      data: {
        tenant_id: a.tenantId, name: `Vistoria historica M02 ${tag}`, type: "custom", status: "published",
        version: 1, schema: { vehicleInspectionType: "TRUCK" }, published_at: PROOF,
      },
    });
    const run = await tx.checklistRun.create({
      data: {
        tenant_id: a.tenantId, template_id: template.id, template_version: template.version,
        role: "custody_yard", status: "completed",
        related_entity_type: "impound_process", related_entity_id: historicalProcessId,
        started_at: HISTORICAL_RUN_AT, completed_at: HISTORICAL_RUN_AT,
      },
    });
    historicalRunId = run.id;
    await tx.impoundProcessChecklistLink.create({
      data: { tenant_id: a.tenantId, process_id: historicalProcessId, checklist_run_id: run.id, link_source: "AUTO" },
    });
    const batch = await tx.legacyImportBatch.create({
      data: {
        tenant_id: a.tenantId, source_snapshot: "vistorias-antigas", extractor_version: "1",
        transformer_version: "1", dictionary_version: "1", scope: "archive",
      },
    });
    await tx.legacyInspectionMap.create({
      data: {
        tenant_id: a.tenantId, source_system: "m02", source_table: "vistoriacarro",
        source_key: `g1-${tag}`, epoch: "y2023", vehicle_kind: "TRUCK", direction: "E",
        run_id: run.id, import_batch_id: batch.id,
      },
    });
  });

  const repository = new PrismaLegacyArchiveReadRepository(client);
  const archive = new LegacyArchiveService(repository, undefined, async (provider, key) => {
    storageReads.push(key);
    assert.equal(provider, "local");
    const bytes = storage.get(key);
    assert.ok(bytes, "o arquivo deve vir do armazenamento sintético");
    return { body: bytes, sizeBytes: bytes.length };
  }, undefined, new RlsUserAccessScopeRepository(client));
  const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(client), client);
  server = createApp(core, { resolveLegacyArchiveService: async () => archive }).listen(0, "127.0.0.1");
  baseUrl = await getBaseUrl(server);
}, { timeout: 90_000 });

after(async () => {
  try {
    if (server) await closeServer(server);
    if (!db) return;
    for (const tenantId of tenants) {
      const where = { tenant_id: tenantId };
      await db.notification.deleteMany({ where });
      await db.auditLog.deleteMany({ where });
      await db.operationalApproval.deleteMany({ where });
      await db.historicalAttachment.deleteMany({ where });
      await db.historicalLink.deleteMany({ where });
      await db.historicalRecord.deleteMany({ where });
      // T-15c-G1 — na ordem das FKs: mapa → vínculo → run → modelo → lote → processo → perfil → tipo.
      await db.legacyInspectionMap.deleteMany({ where });
      await db.impoundProcessChecklistLink.deleteMany({ where });
      await db.checklistRun.deleteMany({ where });
      await db.checklistTemplate.deleteMany({ where });
      await db.legacyImportBatch.deleteMany({ where });
      await db.impoundProcess.deleteMany({ where });
      await db.jurisdictionProfile.deleteMany({ where });
      await db.vehicleType.deleteMany({ where });
      await db.authSession.deleteMany({ where });
      await db.userAccessScope.deleteMany({ where });
      await db.userRoleAssignment.deleteMany({ where });
      await db.rolePermission.deleteMany({ where: { role: where } });
      await db.role.deleteMany({ where: { tenant_id: tenantId } });
      await db.user.deleteMany({ where });
      await db.yard.deleteMany({ where });
      await db.branch.deleteMany({ where });
      await db.cloudUsageEvent.deleteMany({ where });
      await db.tenant.delete({ where: { id: tenantId } });
    }
  } finally {
    try {
      await runtimeRole?.drop();
    } finally {
      await db?.$disconnect();
    }
  }
});

function query(path: string, extra: Record<string, string> = {}) {
  return `${path}?${new URLSearchParams({ ...FILTERS, ...extra })}`;
}

function recordPaths(id: string, attachmentId: string) {
  const detail = `${ARCHIVE}/records/${id}`;
  const attachments = `${detail}/attachments`;
  return [query(detail), query(attachments), query(`${attachments}/${attachmentId}/file`)] as const;
}

function request(session: Session, path: string, body?: object) {
  const headers = { authorization: `Bearer ${session.token}` };
  return fetch(`${baseUrl}/api/v1${path}`, body === undefined ? { headers } : {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

async function expectStatus(response: Response, status: number) {
  assert.equal(response.status, status, `${response.url}: ${response.status === status ? "" : await response.text()}`);
  return response;
}

function scopes() {
  const { otherYard, branchOnly, last } = a;
  assert.ok(otherYard && branchOnly && last);
  return [
    { session: requesterA1, records: [a.first, last], summary: [2, 1], approver: approverA },
    { session: requesterA2, records: [otherYard], summary: [1, 1], approver: approverA },
    { session: requesterBranch, records: [a.first, branchOnly, last], summary: [3, 1], approver: approverA },
    { session: requesterOrg, records: [a.first, otherYard, branchOnly, last], summary: [4, 2], approver: approverA },
    { session: requesterB, records: [b.first], summary: [1, 0], approver: approverB },
  ];
}

test("T-15c-S1 lista, total e cursor mantêm o recorte M02 em todas as páginas", async () => {
  for (const { session, records } of scopes()) {
    let cursor: string | undefined;
    for (const [index, record] of records.entries()) {
      const extra: Record<string, string> = cursor ? { limit: "1", cursor } : { limit: "1" };
      const response = await expectStatus(await request(session, query(`${ARCHIVE}/records`, extra)), 200);
      const page = await response.json();
      assert.deepEqual(page.data, [record.dto]);
      assert.equal(page.meta.total, records.length);
      if (index === records.length - 1) {
        assert.equal(page.meta.next_cursor, null);
      } else {
        assert.equal(typeof page.meta.next_cursor, "string");
        assert.ok(page.meta.next_cursor);
        assert.notEqual(page.meta.next_cursor, cursor);
        cursor = page.meta.next_cursor;
      }
    }
  }
});

test("T-15c-S1 resumo conta somente o recorte M02 de cada fonte", async () => {
  for (const { session, summary: [primaryCount, secondaryCount] } of scopes()) {
    const response = await expectStatus(await request(session, `${ARCHIVE}/summary?screen=yard`), 200);
    const { data } = await response.json() as { data: { screen: string; sources: { key: string; total: number }[] } };
    assert.equal(data.screen, "yard");
    assert.equal(data.sources.find(({ key }) => key === FILTERS.source_table)?.total, primaryCount);
    assert.equal(data.sources.find(({ key }) => key === "vistoria1")?.total, secondaryCount);
    assert.deepEqual(data.sources.filter(({ total }) => total !== 0).map(({ key }) => key).sort(),
      secondaryCount ? ["vistoria1", FILTERS.source_table] : [FILTERS.source_table]);
  }
});

test("T-15c-S1 detalhe, anexos e arquivo recusam fora do recorte com o mesmo 404 de inexistente", async () => {
  const matrix = scopes();
  const allRecords = new Set(matrix.flatMap(({ records }) => records));
  const absentPaths = recordPaths(randomUUID(), randomUUID());
  for (const { session, records } of matrix) {
    const missing = await Promise.all(absentPaths.map(async (path) => {
      const response = await expectStatus(await request(session, path), 404);
      const body = await response.json();
      assert.deepEqual(body, NOT_FOUND);
      return body;
    }));
    for (const record of allRecords) {
      const paths = recordPaths(record.id, record.attachmentId);
      if (records.includes(record)) {
        await expectRecordAndFile(session, record);
        continue;
      }
      const readsBefore = storageReads.length;
      for (const [index, path] of paths.entries()) {
        const response = await expectStatus(await request(session, path), 404);
        assert.deepEqual(await response.json(), missing[index]);
      }
      assert.equal(storageReads.length, readsBefore);
    }
  }

  // A peça tem sua própria identidade, mas o arquivo só abre sob o registro que a contém.
  assert.ok(a.last);
  const mismatched = recordPaths(a.first.id, a.last.attachmentId)[2];
  const response = await expectStatus(await request(requesterA1, mismatched), 404);
  assert.deepEqual(await response.json(), NOT_FOUND);
});

async function expectRecordAndFile(session: Session, record: RecordFixture) {
  const [detail, attachments, file] = recordPaths(record.id, record.attachmentId);
  const detailResponse = await expectStatus(await request(session, detail), 200);
  assert.deepEqual(await detailResponse.json(), { data: record.dto });
  const attachmentResponse = await expectStatus(await request(session, attachments), 200);
  assert.deepEqual(await attachmentResponse.json(), { data: [{
    id: record.attachmentId, kind: "signature", source_column: SOURCE_COLUMN,
    availability: "disponivel", size_bytes: record.bytes.length, safe_message: "Arquivo disponível.",
  }] });
  const readsBefore = storageReads.length;
  const fileResponse = await expectStatus(await request(session, file), 200);
  assert.deepEqual(Buffer.from(await fileResponse.arrayBuffer()), record.bytes);
  assert.deepEqual(storageReads.slice(readsBefore), [record.storageKey]);
}

const approvalBody = { ...FILTERS, purpose: "Conferência sintética do acervo" };

test("T-15c-S1 aprovação e exportação vinculam a seleção ao recorte M02", async () => {
  const exportPath = `${ARCHIVE}/export`;
  const unapproved = await expectStatus(await request(requesterA1, query(exportPath)), 403);
  assert.deepEqual(await unapproved.json(), APPROVAL_REQUIRED);

  for (const { session, records, approver } of scopes()) {
    const response = await expectStatus(await request(session, APPROVALS, approvalBody), 201);
    const { data } = await response.json();
    assert.equal(data.record_count, records.length);
    assert.equal(data.approval.entity_type, "legacy_archive_export");
    assert.equal(data.approval.requested_by, session.userId);
    assert.equal(data.approval.status, "pending_approval");
    assert.equal(data.approval.entity_id, legacyArchiveSelectionHash(
      { screen: "yard", sourceTable: FILTERS.source_table }, records.map(({ id }) => id),
    ));

    const approvalId = data.approval.id;
    assert.equal(typeof approvalId, "string");
    const decision = await expectStatus(await request(approver, `/approvals/${approvalId}/approve`, {}), 200);
    const { data: approved } = await decision.json();
    assert.equal(approved.status, "approved");
    assert.equal(approved.decided_by, approver.userId);

    const exported = await expectStatus(await request(session, query(exportPath, { approval_id: approvalId })), 200);
    assert.match(exported.headers.get("content-disposition") ?? "", /arquivo-sistema-antigo\.json/);
    assert.deepEqual(await exported.json(), { data: records.map(({ dto }) => dto) });
  }
});

test("T-15c-S1 as rotas preservam as concessões de pátio, mídia e exportação", async () => {
  const [detail, attachments, file] = recordPaths(a.first.id, a.first.attachmentId);
  const exportPath = query(`${ARCHIVE}/export`);
  const cases = [
    { session: withoutYard, key: "legacy_archive:read_yard", paths: [
      query(`${ARCHIVE}/records`), `${ARCHIVE}/summary?screen=yard`, detail, attachments, file, exportPath, APPROVALS,
    ] },
    { session: withoutMedia, key: "legacy_archive:read_media", paths: [attachments, file] },
    { session: withoutExport, key: "legacy_archive:export", paths: [exportPath, APPROVALS] },
  ];
  const readsBefore = storageReads.length;
  for (const { session, key, paths } of cases) {
    for (const path of paths) {
      const response = await expectStatus(await request(session, path, path === APPROVALS ? approvalBody : undefined), 403);
      assert.deepEqual(await response.json(), { error: {
        code: "FORBIDDEN", reason: "permission_required", message: `One of these permissions is required: ${key}.`,
      } });
    }
  }
  assert.equal(storageReads.length, readsBefore);
});

// T-15c-G1 (plano B-LEG-M02-15 :1261,:1327,:1453,:1467; mutação M50 :1482) — a listagem de vistorias
// pela ROTA REAL GET /impound-processes/:processId/checklist-runs, com a run HISTÓRICA importada do M02:
// o ator do pátio do processo (A1) recebe 200 com a run; outro pátio da mesma organização (A2), outra
// organização (B) e id inexistente recebem o MESMO 404 `IMPOUND_NOT_FOUND`/`process_not_found` — a
// recusa não revela existência, não vaza dado e não tem efeito. Os três atores usam o papel `manager`,
// que tem a guarda dupla da rota (impound:read + checklist_runs:read, impound.routes.ts:750-752).
// Vermelho-controle: M50 — apagar `await this.assertYardProcessIsReachable(actor, validProcessId);` de
// `listChecklistRuns` faz A2 receber 200 com a run histórica (a sonda da crítica).
test("T-15c-G1 checklist runs answer the same 404 outside the actor yard and organization", async () => {
  const path = `/impound-processes/${historicalProcessId}/checklist-runs`;

  // A1 × A1 → 200 com a run histórica importada.
  const own = await expectStatus(await request(requesterA1, path), 200);
  const ownBody = (await own.json()) as { items: Array<Record<string, unknown>> };
  assert.equal(ownBody.items.length, 1, "o processo de A1 tem exatamente a run histórica");
  const [item] = ownBody.items;
  assert.equal(item!.id, historicalRunId);
  assert.equal(item!.status, "completed");
  assert.equal(item!.role, "custody_yard");
  assert.equal(item!.completedAt, HISTORICAL_RUN_AT.toISOString());

  // Recusas: id inexistente, outro pátio e outra organização → todas pelo mesmo corpo.
  const refusals: ReadonlyArray<readonly [string, Response]> = [
    ["id inexistente", await request(requesterA1, `/impound-processes/${randomUUID()}/checklist-runs`)],
    ["outro pátio (A2 × processo de A1)", await request(requesterA2, path)],
    ["outra organização (B × processo de A)", await request(requesterB, path)],
  ];
  const bodies: Array<{ label: string; body: { error?: { code?: string; reason?: string } } }> = [];
  for (const [label, response] of refusals) {
    assert.equal(response.status, 404, `${label}: 404`);
    bodies.push({ label, body: (await response.json()) as { error?: { code?: string; reason?: string } } });
  }
  const [missing] = bodies;
  assert.equal(missing!.body.error?.code, "IMPOUND_NOT_FOUND");
  assert.equal(missing!.body.error?.reason, "process_not_found");
  for (const { label, body } of bodies.slice(1)) {
    assert.deepEqual(body, missing!.body, `${label}: 404 idêntico ao de id inexistente`);
  }

  // Sem vazamento: nenhuma recusa cita a run, o processo ou a organização.
  for (const { label, body } of bodies) {
    const text = JSON.stringify(body);
    assert.equal(text.includes(historicalRunId), false, `${label}: não cita a run`);
    assert.equal(text.includes(historicalProcessId), false, `${label}: não cita o processo`);
    assert.equal(text.includes(a.tenantId), false, `${label}: não cita a organização`);
  }

  // Recusa sem efeito: o vínculo permanece único sob RLS e a listagem de A1 segue intacta.
  assert.ok(db);
  const links = await withTenantRls(db, a.tenantId, (tx) =>
    tx.impoundProcessChecklistLink.count({ where: { tenant_id: a.tenantId, process_id: historicalProcessId } }));
  assert.equal(links, 1, "as recusas não criaram nem removeram vínculo");
  const again = await expectStatus(await request(requesterA1, path), 200);
  const againBody = (await again.json()) as { items: Array<{ id: string }> };
  assert.deepEqual(againBody.items.map((entry) => entry.id), [historicalRunId], "a listagem de A1 permanece a mesma");
});
