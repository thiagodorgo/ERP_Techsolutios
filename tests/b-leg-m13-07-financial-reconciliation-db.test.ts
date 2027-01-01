import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createCensusPrismaClient } from "./helpers/census-db.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { appendFinancialComplementsParity, buildFinancialResult, FINANCIAL_COMPLEMENTS_MANIFEST, type CashFlowProjectionResult } from "../src/modules/reports/index.js";
import { financialComplementsCode } from "../src/modules/reports/financial-complements.code.js";

function snapshotFor(batchId: string) {
  const scope = { kind: "selection", yardIds: ["yard-a"] } as const;
  const result = buildFinancialResult({ tenantId: "org-a", yardIds: new Set(["yard-a"]), competence: "2026-12", currency: "BRL" }, [], { classifyCost: () => undefined, isAuctionReceived: () => false });
  const zeros = { confirmedIn: "0.00", confirmedOut: "0.00", forecastIn: "0.00", forecastOut: "0.00" };
  const day = "2026-12-01";
  const flow: CashFlowProjectionResult = { currency: "BRL", consolidated: true, openingConfirmedBalance: "0.00", totals: zeros, overdueOpen: { count: 0, receivable: "0.00", payable: "0.00" }, period: { from: day, to: day, timezone: "America/Sao_Paulo" }, days: [{ ...zeros, date: day, confirmedBalance: "0.00", projectedBalance: "0.00" }] };
  const source = new Map<string, string>();
  for (const code of FINANCIAL_COMPLEMENTS_MANIFEST.result) source.set(financialComplementsCode("result", result.competence, scope, code), "0");
  for (const { field } of FINANCIAL_COMPLEMENTS_MANIFEST.cashFlow) {
    for (const prefix of [day, "total"]) source.set(financialComplementsCode("cash_flow", `${day}_${day}`, scope, `${prefix}.${field}`), "0");
  }
  source.set(financialComplementsCode("cash_flow", `${day}_${day}`, scope, `${day}.projected_balance`), "0");
  return appendFinancialComplementsParity({ ...syntheticReconciliationSnapshot(), batchId }, source, result, flow, scope);
}

test("T-C08/C09/C10/C11/C12-db paridade persiste snapshot inteiro, reexecuta e desfaz falha na terceira dimensão", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL da janela de testes é obrigatória");
  const client = createCensusPrismaClient(process.env.DATABASE_URL);
  const suffix = randomUUID();
  const tenant = await client.tenant.create({ data: { name: "Financial report test", slug: `financial-report-${suffix}` } });
  const other = await client.tenant.create({ data: { name: "Other report test", slug: `other-report-${suffix}` } });
  try {
    const batch = await client.legacyImportBatch.create({ data: { tenant_id: tenant.id, source_snapshot: "synthetic", extractor_version: "v1", transformer_version: "v1", dictionary_version: "v1", scope: "archive" } });
    const repository = new PrismaLegacyReconciliationRepository(client);
    let writes = 0;
    const failing = client.$extends({ query: { legacyReconciliationResult: {
      async upsert({ args, query }) {
        writes++;
        if (writes === 3) throw new Error("third_dimension_failed");
        return query(args);
      },
    } } });
    const snapshot = snapshotFor(batch.id);
    const failedService = new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(failing as unknown as PrismaClient));
    await assert.rejects(failedService.generate(tenant.id, null, snapshot), /third_dimension_failed/);
    assert.equal(writes, 3);
    assert.deepEqual(await repository.list(tenant.id, batch.id), [], "nova transação: zero delta em todas as dimensões");
    const service = new LegacyReconciliationService(repository);
    const report = await service.generate(tenant.id, null, snapshot);
    const expected = reconcileLegacySnapshot(snapshot);
    assert.deepEqual(report.counts.tables, expected.counts.tables);
    for (const dimension of ["money", "fiscal", "media", "parity"] as const) assert.deepEqual(report[dimension], expected[dimension]);
    const before = await repository.list(tenant.id, batch.id);
    assert.deepEqual(before.map(({ dimension }) => dimension).sort(), ["counts", "fiscal", "media", "money", "parity"]);
    for (const dimension of ["counts", "money", "fiscal", "media", "parity"] as const) {
      assert.deepEqual((before.find((row) => row.dimension === dimension)!.result as { data: unknown }).data, JSON.parse(JSON.stringify(report[dimension])));
    }
    await service.generate(tenant.id, null, snapshot);
    assert.deepEqual(await repository.list(tenant.id, batch.id), before);
    assert.deepEqual(await repository.list(other.id, batch.id), []);
    const indexes = await client.$queryRaw<Array<{ indexdef: string }>>`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'legacy_reconciliation_results_batch_dimension_key'`;
    assert.equal(indexes.length, 1);
    const normalize = (value: string) => value.replaceAll('"', "").replace(/\s+/g, " ").trim();
    assert.equal(normalize(indexes[0]!.indexdef), "CREATE UNIQUE INDEX legacy_reconciliation_results_batch_dimension_key ON public.legacy_reconciliation_results USING btree (tenant_id, import_batch_id, report_version, dimension)");
  } finally {
    await client.legacyReconciliationResult.deleteMany({ where: { tenant_id: tenant.id } });
    await client.legacyImportBatch.deleteMany({ where: { tenant_id: tenant.id } });
    await client.tenant.deleteMany({ where: { id: { in: [tenant.id, other.id] } } });
    await client.$disconnect();
  }
});
