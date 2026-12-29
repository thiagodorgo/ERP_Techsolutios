import assert from "node:assert/strict";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";

import {
  legacyArchiveScopeWhere,
  PrismaLegacyArchiveReadRepository,
} from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyArchivePromotionService } from "../src/modules/legacy-archive/legacy-archive-promotion.service.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import {
  FakeLegacyArchivePromotionRepository,
  PROMOTION_RECORD_ID,
  PROMOTION_YARD_ID,
  promotableRecord,
  promotionRequest,
} from "./legacy-archive-promotion-test-support.js";
import { FakeLegacyArchiveRepository, memoryApprovalService, TENANT_A, USER_ADMIN } from "./legacy-archive-test-support.js";

const branchId = "80000000-0000-4000-8000-000000000001";
const scope = { organizationWide: false, branchIds: [branchId], financialBranchIds: [], yardIds: [PROMOTION_YARD_ID] };
const filters = { screen: "yard", sourceTable: "patios", periodState: "closed" } as const;
const actor = {
  tenantId: TENANT_A,
  userId: USER_ADMIN,
  roles: ["manager"],
  permissions: ["legacy_archive:read_financial", "legacy_archive:promote", "impound:create"],
} as const;

test("F08b memória: lista, total, detalhe, resumo e exportação usam o vínculo nominal", async () => {
  const queries: Prisma.HistoricalRecordWhereInput[] = [];
  const capture = ({ where }: { where: Prisma.HistoricalRecordWhereInput }) => queries.push(where);
  const tx = {
    $executeRaw: async () => 0,
    historicalRecord: {
      findMany: async (query: Parameters<typeof capture>[0]) => { capture(query); return []; },
      count: async (query: Parameters<typeof capture>[0]) => { capture(query); return 0; },
      findFirst: async (query: Parameters<typeof capture>[0]) => { capture(query); return null; },
      groupBy: async (query: Parameters<typeof capture>[0]) => { capture(query); return []; },
    },
  };
  const client = { $transaction: async (work: (trx: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
  const repository = new PrismaLegacyArchiveReadRepository(client);
  const predicate = legacyArchiveScopeWhere(scope);
  assert.deepEqual(predicate.OR?.[1], {
    source_table: { in: ["patios", "patio_split", "itens_planilha_setor_split"] },
    links: { some: { target_entity_type: "Yard", relation: "record_yard", target_entity_id: { in: [PROMOTION_YARD_ID] } } },
  });

  const cursor = { businessDate: null, id: PROMOTION_RECORD_ID };
  assert.deepEqual(await repository.list(TENANT_A, { ...filters, cursor, limit: 1 }, scope), { records: [], hasMore: false, total: 0 });
  assert.equal(await repository.findById(TENANT_A, PROMOTION_RECORD_ID, filters.sourceTable, scope), null);
  assert.deepEqual(await repository.listAll(TENANT_A, filters, scope), []);
  assert.deepEqual(await repository.countBySource(TENANT_A, ["patios", "conferencia_evidencia"], scope), [{ key: "patios", total: 0 }]);

  const [pageWhere, countWhere, detailWhere, exportWhere, summaryWhere] = queries;
  for (const where of [pageWhere, countWhere, detailWhere, exportWhere]) {
    assert.deepEqual((where!.AND as Prisma.HistoricalRecordWhereInput[])[0], predicate);
  }
  assert.deepEqual(pageWhere!.AND, [predicate, { business_date: null, id: { lt: cursor.id } }]);
  assert.deepEqual(countWhere, exportWhere);
  assert.equal(countWhere!.period_state, "closed");
  assert.ok(summaryWhere!.OR?.some(({ AND }) =>
    Array.isArray(AND) && AND.some((clause) => clause.OR?.[1]?.links)));
});

test("T-F08b-NO-READER: fontes C1 falham com 503 antes da consulta", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository);
  for (const sourceTable of ["patios", "patio_split", "itens_planilha_setor_split"] as const) {
    await assert.rejects(
      service.list(actor, { ...filters, sourceTable, limit: 1 }),
      (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 503,
    );
  }
  await assert.rejects(service.summary(actor, { screen: "yard" }), { statusCode: 503, reason: "scope_reader_unavailable" });

  const promotion = new LegacyArchivePromotionService(repository, new FakeLegacyArchivePromotionRepository());
  await assert.rejects(
    promotion.requestPromotionApproval(actor, PROMOTION_RECORD_ID, promotionRequest()),
    { statusCode: 503, reason: "scope_reader_unavailable" },
  );
  await assert.rejects(
    promotion.executePromotion(actor, PROMOTION_RECORD_ID, PROMOTION_RECORD_ID, promotionRequest()),
    { statusCode: 503, reason: "scope_reader_unavailable" },
  );
  assert.deepEqual(repository.calls, []);
});

test("F08b memória: pedido e execução consultam a fonte no alcance nominal antes do alvo", async (t) => {
  const read = new FakeLegacyArchiveRepository();
  read.records = [promotableRecord()];
  const findById = t.mock.method(read, "findById", async (
    _tenantId: string, _id: string, _source: unknown, readScope?: typeof scope,
  ) => readScope?.yardIds.includes(PROMOTION_YARD_ID) ? null : read.records[0]);
  const promotion = new FakeLegacyArchivePromotionRepository();
  const yardExists = t.mock.method(promotion, "yardExists");
  const approvals = memoryApprovalService();
  const requestApproval = t.mock.method(approvals, "request");
  const service = new LegacyArchivePromotionService(read, promotion, async () => approvals, {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: PROMOTION_YARD_ID }],
  });

  const isNotFound = (error: unknown) => error instanceof LegacyArchiveError && error.statusCode === 404;
  // O corpo é válido para o controller. O alvo vazio é recusado pela regra do serviço.
  const invalidTarget = promotionRequest({ yardId: undefined });
  await assert.rejects(service.requestPromotionApproval(actor, PROMOTION_RECORD_ID, invalidTarget), isNotFound);
  await assert.rejects(service.executePromotion(actor, PROMOTION_RECORD_ID, PROMOTION_RECORD_ID, invalidTarget), isNotFound);
  assert.deepEqual(findById.mock.calls.map(({ arguments: args }) => args), [
    [TENANT_A, PROMOTION_RECORD_ID, undefined, { ...scope, branchIds: [] }],
    [TENANT_A, PROMOTION_RECORD_ID, undefined, { ...scope, branchIds: [] }],
  ]);
  assert.equal(yardExists.mock.callCount(), 0);
  assert.equal(requestApproval.mock.callCount(), 0);
});
