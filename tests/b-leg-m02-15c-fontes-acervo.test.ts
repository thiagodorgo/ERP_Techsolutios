import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";

import type { HistoricalRecord, PrismaClient } from "@prisma/client";
import express from "express";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import {
  parseLegacyArchiveFilters,
  parseLegacyArchiveListInput,
} from "../src/modules/legacy-archive/legacy-archive.validators.js";
import {
  FakeLegacyArchiveRepository,
  historicalAttachment,
  historicalRecord,
  memoryApprovalService,
  TENANT_A,
  USER_ADMIN,
} from "./legacy-archive-test-support.js";

const sources = ["vistoria", "vistoria1", "vistoriacarro", "vistoriamoto", "vistoriacaminhao", "vistoriareboque"] as const;
const branch = "branch-1";
const yard = "yard-1";
const actor: AuthenticatedActor = { tenantId: TENANT_A, userId: USER_ADMIN, roles: [], permissions: [], explicitPermissions: true };
const inspection = { screen: "yard", sourceTable: "vistoria1" } as const;
const ordinary = { screen: "yard", sourceTable: "status_veiculos" } as const;
const unavailable = { statusCode: 503, reason: "scope_reader_unavailable" };
const recordId = (suffix: string) => `30000000-0000-4000-8000-0000000000${suffix}`;
const notFound = { statusCode: 404, code: "LEGACY_ARCHIVE_NOT_FOUND", reason: "not_found" };

test("T-15c-C accepts all six inspection sources in yard", () => {
  for (const source of sources) {
    assert.equal(parseLegacyArchiveFilters({ screen: "yard", source_table: source }).sourceTable, source);
    assert.throws(() => parseLegacyArchiveFilters({ screen: "media", source_table: source }), {
      reason: "source_not_allowed_for_screen",
    });
  }
});

test("T-15c-P2 scoped M02 source without scope reader fails closed", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository);
  await assert.rejects(service.list(actor, { ...inspection, limit: 10 }), unavailable);
  await assert.rejects(service.summary(actor, { screen: "yard" }), unavailable);
  await assert.rejects(service.get(actor, "record-1", inspection), unavailable);
  assert.deepEqual(repository.calls, []);
});

type Row = Record<string, unknown>;
type MemoryRecord = HistoricalRecord & { links: Row[] };

// Interpret the subset of Prisma predicates used by these service paths over the synthetic fixture.
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return (value as Row[]).every((part) => matches(row, part));
    if (key === "OR") return (value as Row[]).some((part) => matches(row, part));
    const actual = row[key];
    if (value instanceof Date) return actual instanceof Date && actual.getTime() === value.getTime();
    if (value === null || typeof value !== "object") return actual === value;
    return Object.entries(value).every(([operator, operand]) => {
      if (operator === "some") return (actual as Row[]).some((item) => matches(item, operand as Row));
      if (operator === "in") return (operand as unknown[]).includes(actual);
      if (operator === "notIn") return !(operand as unknown[]).includes(actual);
      if (operator === "lt") {
        if (actual instanceof Date && operand instanceof Date) return actual.getTime() < operand.getTime();
        return typeof actual === "string" && typeof operand === "string" && actual < operand;
      }
      assert.fail(`Unsupported Prisma predicate in fixture: ${key}.${operator}`);
    });
  });
}

function inspectionRecord(id: string, branchId: string | null, links: Row[]): MemoryRecord {
  return {
    ...historicalRecord({ id: recordId(id), source_table: "vistoria1", payload_schema_version: "vistoria1@1", payload: { vi_id: 1 } }),
    branch_id: branchId,
    links,
  };
}

const yardLink = { target_entity_type: "Yard", target_entity_id: yard, relation: "record_yard" };

async function scopedFixture() {
  const { PrismaLegacyArchiveReadRepository } = await import("../src/modules/legacy-archive/legacy-archive-prisma.repository.js");
  // Same dates, in descending ID order, matching the repository order for this fixture.
  const records = [
    inspectionRecord("08", branch, [{ ...yardLink, relation: "other_relation" }]),
    inspectionRecord("07", null, [yardLink]),
    inspectionRecord("06", null, [{ ...yardLink, target_entity_id: "yard-2" }]),
    inspectionRecord("05", branch, []),
    inspectionRecord("04", null, [yardLink]),
    inspectionRecord("03", null, []),
    { ...inspectionRecord("02", null, [yardLink]), source_table: "vistoria", payload_schema_version: "vistoria@1", payload: { vev_id: 1 } },
    { ...historicalRecord({ id: recordId("01"), branch_id: null }), links: [] },
  ];
  const read = (where: Row) => records.filter((record) => matches(record, where));
  const tx = {
    $executeRaw: async () => 0,
    yard: { findMany: async () => [{ branch_id: branch }] },
    historicalAttachment: { findMany: async () => [], findFirst: async () => null },
    historicalRecord: {
      findMany: async ({ where, take }: { where: Row; take?: number }) => read(where).slice(0, take),
      count: async ({ where }: { where: Row }) => read(where).length,
      findFirst: async ({ where }: { where: Row }) => read(where)[0] ?? null,
      groupBy: async ({ where }: { where: Row }) => {
        const totals = new Map<string, number>();
        for (const record of read(where)) totals.set(record.source_table, (totals.get(record.source_table) ?? 0) + 1);
        return [...totals].map(([source_table, total]) => ({ source_table, _count: { _all: total } }));
      },
    },
  };
  const client = { $transaction: async (callback: (transaction: typeof tx) => unknown) => callback(tx) } as unknown as PrismaClient;
  const repository = new PrismaLegacyArchiveReadRepository(client);
  return (row: PersistedUserAccessScope) => new LegacyArchiveService(repository, async () => memoryApprovalService(), undefined, undefined, {
    listByUserForTenant: async () => [row],
  });
}

test("T-15c-P1 M02 archive attachments and files require the media key in yard", async (t) => {
  const { createLegacyArchiveRouter } = await import("../src/modules/legacy-archive/legacy-archive.routes.js");
  const serviceFor = await scopedFixture();
  const service = serviceFor({ scope_type: "YARD", yard_id: yard });
  let resolutions = 0;
  const app = express();
  app.use("/api/v1", createLegacyArchiveRouter(async () => {
    resolutions += 1;
    return service;
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const attachmentsPath = "/attachments";
  const filePath = `${attachmentsPath}/${recordId("99")}/file`;
  const readYard = "legacy_archive:read,legacy_archive:read_yard";
  const readMedia = `${readYard},legacy_archive:read_media`;
  const read = async (id: string, path: string, permissions: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/legacy-archive/records/${recordId(id)}${path}?screen=yard&source_table=vistoria1`, {
      headers: { "x-tenant-id": TENANT_A, "x-user-id": USER_ADMIN, "x-role": "manager", "x-permissions": permissions },
    });
    return { status: response.status, body: await response.json() };
  };

  const attachments = await read("07", attachmentsPath, readYard);
  const file = await read("07", filePath, readYard);
  assert.deepEqual({ attachments: attachments.status, file: file.status }, { attachments: 403, file: 403 });
  assert.equal(attachments.body.error.reason, "permission_required");
  assert.equal(file.body.error.reason, "permission_required");
  assert.equal(resolutions, 0);

  assert.deepEqual(await read("07", attachmentsPath, readMedia), { status: 200, body: { data: [] } });
  assert.equal((await read("07", filePath, readMedia)).status, 404);
  for (const path of [attachmentsPath, filePath]) {
    const outsideYard = await read("06", path, readMedia);
    assert.equal(outsideYard.status, 404);
    assert.equal(outsideYard.body.error.code, notFound.code);
  }
});

test("T-15c-S1 m02 archive list total cursor and detail follow the record scope", async () => {
  const serviceFor = await scopedFixture();
  const service = serviceFor({ scope_type: "YARD", yard_id: yard });
  const first = await service.list(actor, { ...inspection, limit: 1 });
  assert.deepEqual(first.records.map(({ id }) => id), [recordId("07")]);
  assert.equal(first.total, 2);
  assert.ok(first.nextCursor);
  const second = await service.list(actor, parseLegacyArchiveListInput({
    screen: "yard", source_table: "vistoria1", limit: "1", cursor: first.nextCursor,
  }));
  assert.deepEqual(second.records.map(({ id }) => id), [recordId("04")]);
  assert.equal(second.total, 2);
  assert.equal(second.nextCursor, null);
  assert.equal((await service.get(actor, recordId("07"), inspection)).id, recordId("07"));
  for (const id of ["08", "06", "05", "03", "02", "99"]) {
    await assert.rejects(service.get(actor, recordId(id), inspection), notFound);
  }
  await assert.rejects(service.listAttachments(actor, recordId("06"), inspection), notFound);
  await assert.rejects(service.downloadAttachment(actor, recordId("06"), recordId("99"), inspection), notFound);
  const approval = await service.requestExportApproval({ ...actor, permissions: ["legacy_archive:export"] }, inspection, "Conferência");
  assert.equal(approval.recordCount, 2);
  const branchService = serviceFor({ scope_type: "BRANCH", branch_id: branch });
  assert.equal((await branchService.get(actor, recordId("05"), inspection)).id, recordId("05"));
  const organizationService = serviceFor({ scope_type: "ORGANIZATION" });
  assert.equal((await organizationService.list(actor, { ...inspection, limit: 10 })).total, 6);
  assert.equal((await service.get(actor, recordId("01"), ordinary)).id, recordId("01"));
});

test("T-15c-S1 m02 archive summary counts only records in the actor scope", async () => {
  const serviceFor = await scopedFixture();
  const service = serviceFor({ scope_type: "YARD", yard_id: yard });
  const { sources: counts } = await service.summary(actor, { screen: "yard" });
  assert.equal(counts.find(({ key }) => key === "vistoria1")?.total, 2);
  assert.equal(counts.find(({ key }) => key === "vistoria")?.total, 1);
  assert.equal(counts.find(({ key }) => key === "vistoriamoto")?.total, 0);
  assert.equal(counts.find(({ key }) => key === ordinary.sourceTable)?.total, 1);
  assert.ok(!counts.some(({ key }) => key === "conta_corrente"));
  const organizationService = serviceFor({ scope_type: "ORGANIZATION" });
  const summary = await organizationService.summary(actor, { screen: "yard" });
  assert.equal(summary.sources.find(({ key }) => key === "vistoria1")?.total, 6);
});

test("T-15c-R2 non M02 archive responses stay unchanged", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const [record] = repository.records;
  assert.ok(record);
  repository.attachments = [historicalAttachment({ historical_record_id: record.id })];
  const service = new LegacyArchiveService(repository);
  assert.deepEqual(await service.get(actor, record.id, ordinary), {
    id: record.id, deletedInSource: false, sourceTable: ordinary.sourceTable, recordClass: "historical",
    periodState: "closed", businessDate: record.business_date?.toISOString(),
    payloadSchemaVersion: "status_veiculos@1", payload: record.payload, importedAt: record.imported_at.toISOString(),
  });
  assert.deepEqual(await service.listAttachments(actor, record.id, ordinary), [{
    id: repository.attachments[0]?.id, kind: "photo", source_column: "ft_foto1", availability: "indisponivel",
    size_bytes: null, safe_message: "Arquivo indisponível.",
  }]);
});
