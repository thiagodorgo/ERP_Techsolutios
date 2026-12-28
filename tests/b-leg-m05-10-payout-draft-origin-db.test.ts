import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";
import { auditReason, originInput, originTaxReader, sourceSystem } from "./helpers/m05-payout-draft-origin-fixture.js";

test("CA-Y5-ER5 -db: gravador M05 persiste origem, lote e UUID exatos sem vincular rascunho manual ou duplicar no replay", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "O teste exige o PostgreSQL migrado do backend-postgres.");
  const db = createPrismaClient(url);
  try {
    const suffix = randomUUID();
    const { id: tenantId } = await db.tenant.create({ data: { name: "Organização sintética M05", slug: `origem-m05-${suffix}` } });
    let now = new Date("2026-12-27T10:00:00Z");
    const { actorId, branchId, batches, yards, manualId } = await withTenantRls(db, tenantId, async (tx) => {
      const { id: actorId } = await tx.user.create({ data: {
        tenant_id: tenantId, name: "Operador sintético", email: `origem-${suffix}@example.test`,
      } });
      const { id: branchId } = await tx.branch.create({ data: {
        tenant_id: tenantId, code: "FIL-1", name: "Filial sintética", kind: "FILIAL", status: "active",
      } });
      const { id: groupId } = await tx.yardGroup.create({ data: { tenant_id: tenantId, name: "Grupo sintético" } });
      const batches = [];
      for (const snapshot of ["primeira-carga", "segunda-carga"]) {
        batches.push(await tx.legacyImportBatch.create({ data: {
          tenant_id: tenantId, source_snapshot: snapshot, extractor_version: "1",
          transformer_version: "1", dictionary_version: "1", scope: "finance",
        } }));
      }

      const yards = new Map<string, { id: string; profileId: string }>();
      const payouts = new PrismaPayoutRepository(tx);
      for (const [sourceKey, normalizedKey] of [["42", "42"], ["007", "7"], ["13", "13"]] as const) {
        const { id: yardId } = await tx.yard.create({ data: {
          tenant_id: tenantId, branch_id: branchId, yard_group_id: groupId,
          name: `Pátio sintético ${sourceKey}`, address: "Endereço sintético",
        } });
        await tx.legacyRecordMap.create({ data: {
          tenant_id: tenantId, source_system: sourceSystem, source_table: "patios",
          source_key: sourceKey, source_key_normalized: normalizedKey,
          target_model: "Yard", target_id: yardId, relation_type: "1:1", import_batch_id: batches[0]!.id,
        } });
        const { id: recipientId } = await tx.payoutRecipient.create({ data: {
          tenant_id: tenantId, yard_id: yardId, display_name: "Recebedor sintético",
          status: "PENDING_ACCOUNT", effective_from: now, created_by: actorId, updated_by: actorId,
        } });
        const profile = await payouts.publishYardPayoutProfile({
          tenantId, yardId, actorId, occurredAt: now,
          receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId, percentage: "100" }],
        });
        yards.set(sourceKey, { id: yardId, profileId: profile.id });
      }
      const manual = yards.get("13")!;
      const { id: manualId } = await payouts.createDraftRuleFromProfile({
        tenantId, yardId: manual.id, profileId: manual.profileId, scope: "YARD",
        reason: auditReason, actorId, occurredAt: now,
      });
      return { actorId, branchId, batches, yards, manualId };
    });

    const writer = new PrismaLegacyImportRepository(db, () => now, originTaxReader(actorId, [...yards.values()].map(({ id }) => id)));
    const first = originInput(actorId, branchId, batches[0]!.id, "42");
    const second = originInput(actorId, branchId, batches[1]!.id, "007", "13");
    await writer.projectM05Archive(tenantId, first);
    now = new Date("2026-12-28T10:00:00Z");
    await writer.projectM05Archive(tenantId, second);
    await writer.projectM05Archive(tenantId, first);
    await writer.projectM05Archive(tenantId, second);

    const { rules, origins, manualHistory } = await withTenantRls(db, tenantId, async (tx) => ({
      rules: await tx.payoutRule.findMany({ where: { tenant_id: tenantId } }),
      origins: await tx.legacyRecordMap.findMany({
        where: { tenant_id: tenantId, target_model: "PayoutRule" },
        orderBy: { source_key: "asc" },
      }),
      manualHistory: await tx.historicalRecord.count({
        where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: "13" },
      }),
    }));
    assert.equal(rules.length, 3);
    assert.ok(rules.every(({ status, reason }) => status === "DRAFT" && reason === auditReason));
    const ruleFor = (sourceKey: string) => rules.find(({ yard_id }) => yard_id === yards.get(sourceKey)!.id)?.id;
    assert.equal(ruleFor("13"), manualId);
    assert.deepEqual(origins.map((map) => [
      map.tenant_id, map.source_system, map.source_table, map.source_key, map.source_key_normalized,
      map.target_id, map.relation_type, map.import_batch_id, map.created_by,
    ]), [
      [tenantId, sourceSystem, "patios", "007", "7", ruleFor("007"), "1:1", batches[1]!.id, actorId],
      [tenantId, sourceSystem, "patios", "42", "42", ruleFor("42"), "1:1", batches[0]!.id, actorId],
    ]);
    assert.equal(manualHistory, 1);
  } finally {
    await db.$disconnect();
  }
});
