import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { M03ReconciliationMoneyFact } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("T-11D-10 PostgreSQL: relatório M03 relido conserva bloqueio e detalhe financeiro", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "T-11D-10 exige DATABASE_URL do backend-postgres.");
  const client = createPrismaClient(url);
  const tenantId = randomUUID();
  t.after(async () => {
    try {
      await withTenantRls(client, tenantId, async (tx) => {
        await tx.legacyReconciliationResult.deleteMany({ where: { tenant_id: tenantId } });
        await tx.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
        await tx.tenant.deleteMany({ where: { id: tenantId } });
      });
    } finally {
      await client.$disconnect();
    }
  });
  const batch = await withTenantRls(client, tenantId, async (tx) => {
    await tx.tenant.create({ data: { id: tenantId, slug: `m03-reconciliation-${tenantId}`, name: "Reconciliação sintética M03" } });
    return tx.legacyImportBatch.create({
      data: {
        tenant_id: tenantId, scope: "finance", source_snapshot: "m03-sintetico",
        extractor_version: "v1", transformer_version: "v1", dictionary_version: "v1",
      },
    });
  });

  const repository = new PrismaLegacyReconciliationRepository(client);
  const scopeReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" as const }] };
  const service = new LegacyReconciliationService(repository, scopeReader);
  const fact: M03ReconciliationMoneyFact = {
    obligationKey: "obrigação sintética privada", settlementKey: "liquidação sintética privada",
    process: "processo sintético privado", account: "conta sintética privada",
    beneficiary: "beneficiário sintético privado", currency: "BRL", month: "2026-12", state: "open",
    amounts: {
      calculatedCents: "12000", chargedCents: "12000", paidCents: "12000",
      refundedCents: "0", netCents: "12000", balanceCents: "0",
    },
  };
  const unknownCurrency = { ...fact, currency: "ZZQ", settlementKey: "moeda sem identificação" };
  const saved = await service.generate(tenantId, null, {
    ...syntheticReconciliationSnapshot(),
    batchId: batch.id,
    m03Money: {
      source: [fact, unknownCurrency],
      target: [{ ...fact, amounts: { ...fact.amounts, paidCents: "11999" } }, unknownCurrency],
    },
  });
  const actor = {
    tenantId, userId: randomUUID(), roles: ["manager"], explicitPermissions: true,
    permissions: ["legacy_import:read", "legacy_import:read_reconciliation"],
  } satisfies AuthenticatedActor;
  const finance: AuthenticatedActor = { ...actor, permissions: [...actor.permissions, "legacy_archive:read_financial"] };
  const common = await service.get(actor, batch.id);
  const detailed = await service.get(finance, batch.id, saved.version);
  assert.equal(common.status, "blocked");
  assert.equal(common.integritySha256, saved.integritySha256);
  assert.deepEqual(common.dimensions, {});
  const stored = await repository.list(tenantId, batch.id);
  assert.equal(stored.length, 5);
  assert.equal(stored.every((dimension) => dimension.status === "blocked"), true);
  assert.equal(saved.money.m03?.incompleteFacts, 2);
  assert.deepEqual(saved.money.m03?.currencies.map(({ currency }) => currency), ["BRL"]);
  const output = JSON.stringify(detailed);
  assert.ok(output.includes('"differenceCents":"1"'));
  assert.match(output, /"incompleteFacts":2\b/);
  assert.equal(output.includes("sintético privado"), false);
});
