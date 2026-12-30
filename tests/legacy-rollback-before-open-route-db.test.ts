import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  appendRollbackEvent,
  createPrismaLegacyRollbackService,
} from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { computeRollbackEventIntegrity } from "../src/modules/legacy-import/rollback.repository.js";

const identity = {
  batch_ref: "fixture-batch-ref",
  snapshot_sha256: "a".repeat(64),
  manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40),
  contract_version: "v1",
  transformer_version: "v2",
};
const t0 = "2027-01-01T03:42:15.271Z";

const APPROVAL_SEQUENCE = [
  ["REQUESTED", {}],
  ["PLATFORM_APPROVED", {}],
  ["GROUP_APPROVED", {}],
  ["PREOPEN_READY", { rehearsalRef: "rehearsal_1" }],
] as const;

test("T-04/T-05: executor Prisma da volta preserva o ledger e a política se o lote não puder mudar", {
  timeout: 900_000,
}, async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é necessária no backend-postgres");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const batchId = randomUUID();
  const rollbackId = randomUUID();
  const now = new Date("2027-01-01T04:00:00Z");
  try {
    await client.tenant.create({ data: { id: tenantId, name: `Volta ${randomUUID()}`, slug: `volta-${randomUUID()}` } });
    await client.tenant.create({ data: { id: otherTenantId, name: `Volta outra ${randomUUID()}`, slug: `volta-outra-${randomUUID()}` } });
    const scope = { tenantId, importBatchId: batchId, rollbackId };
    await withTenantRls(client, tenantId, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO public.legacy_import_batches
          (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
        VALUES (${batchId}::uuid, ${tenantId}::uuid, 'frozen-fixture', 'v1', 'v2', 'v1', 'archive')
      `;
      await tx.$executeRaw`
        INSERT INTO public.legacy_cutover_states
          (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
           contract_version, transformer_version, is_current, t0, operational_mode, policy_version)
        VALUES (${tenantId}::uuid, ${batchId}::uuid, ${identity.batch_ref}, ${identity.snapshot_sha256},
                ${identity.manifest_sha256}, ${identity.approved_head}, ${identity.contract_version},
                ${identity.transformer_version}, true, ${t0}, 'FROZEN_FOR_LOAD', 2)
      `;
      let previousHash: string | null = null;
      for (const [eventType, metadata] of APPROVAL_SEQUENCE) {
        const actorUserId = randomUUID();
        const client_action_id = `${rollbackId}:seed:${eventType}`;
        const integrity_sha256 = computeRollbackEventIntegrity({
          eventType, eventRef: `${rollbackId}_${eventType}`, clientActionId: client_action_id,
          sourceOccurredAt: now.toISOString(), actorUserId,
          reasonCode: "legacy_rollback_requested", reasonNote: "fixture", metadata, previousHash,
        });
        await appendRollbackEvent(tx, scope, {
          phase: "BEFORE_OPEN", event_type: eventType, event_ref: `${rollbackId}_${eventType}`,
          client_action_id, source_occurred_at: now, actor_user_id: actorUserId,
          reason_code: "legacy_rollback_requested", reason_note: "fixture", metadata, integrity_sha256,
        });
        previousHash = integrity_sha256;
      }
    });

    const service = createPrismaLegacyRollbackService(client, async () => true);
    const before = await service.readState(tenantId, batchId, rollbackId);
    assert.equal(before.state.status, "PREOPEN_READY");

    const context = {
      actorUserId: randomUUID(), reasonCode: "legacy_rollback_executed", reasonNote: "volta aprovada",
      clientActionId: "execute-rollback",
    };
    const withoutApprovals = createPrismaLegacyRollbackService(client);
    await assert.rejects(withoutApprovals.executeBeforeOpen(tenantId, batchId, rollbackId, context),
      { reason: "legacy_rollback_not_approved" });

    const invalidBatch = createPrismaLegacyRollbackService(client, async (tx) => {
      await tx.legacyImportBatch.updateMany({
        where: { tenant_id: tenantId, id: batchId }, data: { state: "rolled_back" },
      });
      return true;
    });
    await assert.rejects(invalidBatch.executeBeforeOpen(tenantId, batchId, rollbackId, context),
      { reason: "legacy_rollback_batch_conflict" });
    await withTenantRls(client, tenantId, async (tx) => {
      const events = await tx.legacyCutoverEvent.count({ where: { tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId } });
      assert.equal(events, APPROVAL_SEQUENCE.length);
      const policy = await tx.legacyCutoverState.findFirst({ where: { tenant_id: tenantId, import_batch_id: batchId } });
      assert.equal(policy?.operational_mode, "FROZEN_FOR_LOAD");
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } });
      assert.ok(batch);
      assert.notEqual(batch.state, "rolled_back");
    });
    const result = await service.executeBeforeOpen(tenantId, batchId, rollbackId, context);
    assert.equal(result.status, "executed");
    assert.deepEqual(await service.executeBeforeOpen(tenantId, batchId, rollbackId, context), result);
    await assert.rejects(service.executeBeforeOpen(tenantId, batchId, rollbackId, {
      ...context, reasonNote: "conteúdo divergente",
    }), { statusCode: 409, reason: "idempotency_conflict" });
    assert.equal(await withTenantRls(client, tenantId, (tx) => tx.legacyCutoverEvent.count({
      where: { tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId, client_action_id: context.clientActionId },
    })), 1);

    const after = await service.readState(tenantId, batchId, rollbackId);
    assert.equal(after.state.status, "PREOPEN_EXECUTED");

    const stateRow = await withTenantRls(client, tenantId, (tx) => tx.legacyCutoverState.findFirst({
      where: { tenant_id: tenantId, import_batch_id: batchId },
    }));
    assert.equal(stateRow?.is_current, true, "política continua sendo a corrente");
    assert.equal(stateRow?.operational_mode, "FROZEN_FOR_ROLLBACK");
    assert.equal(stateRow?.policy_version, 3, "a repetição não atualiza a política");

    const [batchRow] = await withTenantRls(client, tenantId, (tx) => tx.$queryRaw<Array<{ state: string }>>`
      SELECT state FROM public.legacy_import_batches WHERE tenant_id = ${tenantId}::uuid AND id = ${batchId}::uuid`);
    assert.equal(batchRow?.state, "rolled_back");

    // Outra organização intocada: nenhuma linha da volta ou do corte.
    await withTenantRls(client, otherTenantId, async (tx) => {
      const [events] = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM public.legacy_cutover_events WHERE tenant_id = ${otherTenantId}::uuid`;
      assert.equal(events?.count, 0);
      const [states] = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count FROM public.legacy_cutover_states WHERE tenant_id = ${otherTenantId}::uuid`;
      assert.equal(states?.count, 0);
    });
  } finally {
    await client.$disconnect();
  }
});
