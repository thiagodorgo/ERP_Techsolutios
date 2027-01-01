import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  appendRollbackEvent,
  createPrismaLegacyRollbackService,
} from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { computeRollbackEventIntegrity } from "../src/modules/legacy-import/rollback.repository.js";
import { createLegacyRollbackRouter } from "../src/modules/legacy-import/rollback.routes.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";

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

test("T-04/T-05: erro HTTP na volta preserva ledger, lote e política no PostgreSQL", {
  timeout: 900_000,
}, async (t) => {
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

    // A mesma falha também precisa chegar pela rota e responder erro sem estado parcial.
    const actorUserId = randomUUID();
    await client.user.create({ data: {
      id: actorUserId, tenant_id: tenantId, name: "Pessoa de ensaio",
      email: `fixture-${actorUserId}@example.invalid`, status: "active",
    } });
    const session = await client.authSession.create({ data: {
      tenant_id: tenantId, user_id: actorUserId, refresh_token_hash: randomUUID(),
      expires_at: new Date(Date.now() + 3_600_000),
    } });
    let selectedService = invalidBatch;
    const app = express();
    app.use(express.json(), attachAuthenticatedActor(), createLegacyRollbackRouter(async () => selectedService, {
      async resolveAuthorization() {
        return { roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], source: "persistent_rbac" };
      },
    }));
    const server = app.listen(0, "127.0.0.1");
    t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
    await once(server, "listening");
    const token = await signAccessToken({
      user_id: actorUserId, tenant_id: tenantId, email: "fixture@example.invalid",
      roles: ["platform_admin"], session_id: session.id,
    });
    const post = () => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/batches/${batchId}/rollback/${rollbackId}/execute-before-open`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ reasonCode: context.reasonCode, reasonNote: context.reasonNote, clientActionId: "http-execute" }),
    });
    // T-08: conteúdo não vazio do lote, acervo, mídia e de-para precisa sobreviver à falha e ao sucesso.
    await withTenantRls(client, tenantId, async (tx) => {
      const archived = await tx.historicalRecord.create({ data: {
        tenant_id: tenantId, import_batch_id: batchId, source_system: "drill", source_table: "preserved_record",
        source_key: "1", record_class: "historical", period_state: "historical",
        payload: { reference: "preserved", detail: { value: "original" } }, payload_schema_version: "preserved_record@1",
      } });
      await tx.historicalAttachment.create({ data: {
        tenant_id: tenantId, import_batch_id: batchId, historical_record_id: archived.id,
        source_system: "drill", source_table: "preserved_record", source_key: "1", source_column: "document",
        piece_role: "pdf", kind: "pdf", status: "missing",
      } });
      await tx.historicalLink.create({ data: {
        tenant_id: tenantId, import_batch_id: batchId, historical_record_id: archived.id,
        target_entity_type: "LegacyImportBatch", target_entity_id: batchId, relation: "origin", match_confidence: "exact",
      } });
      await tx.legacyRecordMap.create({ data: {
        tenant_id: tenantId, import_batch_id: batchId, source_system: "drill", source_table: "preserved_record",
        source_key: "1", source_key_normalized: "1", target_model: "HistoricalRecord", target_id: archived.id, relation_type: "1:1",
      } });
    });
    const snapshot = () => withTenantRls(client, tenantId, async (tx) => ({
      events: await tx.legacyCutoverEvent.findMany({
        where: { tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId }, orderBy: { sequence_no: "asc" },
      }),
      batch: await tx.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: tenantId, id: batchId } }),
      policy: await tx.legacyCutoverState.findFirstOrThrow({ where: { tenant_id: tenantId, import_batch_id: batchId } }),
      archive: await tx.historicalRecord.findMany({ where: { tenant_id: tenantId, import_batch_id: batchId }, orderBy: { id: "asc" } }),
      attachments: await tx.historicalAttachment.findMany({ where: { tenant_id: tenantId, import_batch_id: batchId }, orderBy: { id: "asc" } }),
      links: await tx.historicalLink.findMany({ where: { tenant_id: tenantId, import_batch_id: batchId }, orderBy: { id: "asc" } }),
      maps: await tx.legacyRecordMap.findMany({ where: { tenant_id: tenantId, import_batch_id: batchId }, orderBy: { id: "asc" } }),
    }));
    const beforeHttp = await snapshot();
    for (const kind of ["archive", "attachments", "links", "maps"] as const) assert.equal(beforeHttp[kind].length, 1);
    const interrupted = await post();
    assert.equal(interrupted.status, 409);
    assert.equal(((await interrupted.json()) as { error: { reason: string } }).error.reason, "legacy_rollback_batch_conflict");
    assert.deepEqual(await snapshot(), beforeHttp, "resposta de erro não deixa evento, lote ou política alterados");
    await withTenantRls(client, tenantId, async (tx) => {
      const events = await tx.legacyCutoverEvent.count({ where: { tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId } });
      assert.equal(events, APPROVAL_SEQUENCE.length);
      const policy = await tx.legacyCutoverState.findFirst({ where: { tenant_id: tenantId, import_batch_id: batchId } });
      assert.equal(policy?.operational_mode, "FROZEN_FOR_LOAD");
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } });
      assert.ok(batch);
      assert.notEqual(batch.state, "rolled_back");
    });
    selectedService = service;
    const applied = await post();
    assert.equal(applied.status, 200);
    assert.equal(((await applied.json()) as { data: { status: string } }).data.status, "executed");
    const httpState = await snapshot();
    assert.equal(httpState.batch.state, "rolled_back");
    assert.equal(httpState.policy.operational_mode, "FROZEN_FOR_ROLLBACK");
    assert.equal(httpState.events.length, APPROVAL_SEQUENCE.length + 1);
    for (const kind of ["archive", "attachments", "links", "maps"] as const) {
      assert.deepEqual(httpState[kind], beforeHttp[kind], `${kind}: conteúdo integral preservado depois da volta`);
    }
    // A repetição direta usa a mesma identidade e a mesma ação já confirmadas pela rota.
    context.actorUserId = actorUserId;
    context.clientActionId = "http-execute";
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