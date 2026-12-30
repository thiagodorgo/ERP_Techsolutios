import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { createPrismaCutoverAdmission } from "../src/modules/legacy-import/cutover-admission-prisma.js";
import { createPrismaLegacyRollbackService, type ResolveAfterOpenRollbackSources } from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { computeRollbackEventIntegrity } from "../src/modules/legacy-import/rollback.repository.js";
import { createLegacyRollbackRouter } from "../src/modules/legacy-import/rollback.routes.js";

test("CA-2912-07 / T-17 · rota congela com o ledger e a repetição não duplica a captura", { timeout: 900_000 }, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const rollbackId = randomUUID();
  const actorUserId = randomUUID();
  const pendingAdmissionId = randomUUID();
  const t0 = "2027-01-01T03:42:15.271Z";

  await db.tenant.create({ data: { id: tenantId, name: "Organização de ensaio", slug: tenantId } });
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO public.legacy_import_batches
        (id, tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
      VALUES (${batchId}::uuid, ${tenantId}::uuid, 'synthetic', 'v1', 'v2', 'v1', 'archive')
    `;
    await tx.$executeRaw`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, t0, phase, operational_mode, policy_version)
      VALUES (${tenantId}::uuid, ${batchId}::uuid, 'synthetic-batch', ${"a".repeat(64)}, ${"b".repeat(64)}, ${"c".repeat(40)},
              'v1', 'v2', true, ${t0}, 'AFTER_OPEN', 'OPEN', 2)
    `;
    let previousHash: string | null = null;
    const sourceOccurredAt = new Date(t0);
    const approvalLedger = ["REQUESTED", "PLATFORM_APPROVED", "GROUP_APPROVED", "FINANCE_APPROVED"].map((eventType, sequence) => {
      const approvalActor = randomUUID();
      const clientActionId = "seed_" + eventType;
      const reasonCode = "synthetic_approval";
      const integrity = computeRollbackEventIntegrity({
        eventType, eventRef: clientActionId, clientActionId, sourceOccurredAt: sourceOccurredAt.toISOString(),
        actorUserId: approvalActor, reasonCode, reasonNote: "", metadata: {}, previousHash,
      });
      const row = {
        tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId, phase: "AFTER_OPEN",
        sequence_no: sequence + 1, event_type: eventType, event_ref: clientActionId, client_action_id: clientActionId,
        source_occurred_at: sourceOccurredAt, actor_user_id: approvalActor, reason_code: reasonCode,
        integrity_sha256: integrity, previous_hash: previousHash,
      };
      previousHash = integrity;
      return row;
    });
    await tx.legacyCutoverEvent.createMany({ data: approvalLedger });
    await tx.$executeRaw`
      INSERT INTO public.legacy_cutover_admissions (tenant_id, id, edge)
      VALUES (${tenantId}::uuid, ${pendingAdmissionId}::uuid, 'http')
    `;
  });

  let faultOnAppend = true;
  const clientWithFault = {
    $transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>, options?: { isolationLevel: Prisma.TransactionIsolationLevel }) {
      return db.$transaction((tx) => run(new Proxy(tx, {
        get(target, property, receiver) {
          const original: unknown = Reflect.get(target, property, receiver);
          if (property === "legacyCutoverEvent" && faultOnAppend) {
            return new Proxy(target.legacyCutoverEvent, {
              get(delegate, operation, proxy) {
                if (operation === "createMany") return async () => { throw new Error("fixture_write_failed"); };
                return Reflect.get(delegate, operation, proxy);
              },
            });
          }
          return typeof original === "function" ? original.bind(target) : original;
        },
      })), options);
    },
  } as unknown as PrismaClient;
  let isDrained = false;
  const sources: ResolveAfterOpenRollbackSources = () => ({
    async revalidateApprovals() { return true; },
    async verifyDrain() { return isDrained; },
    async readFacts(boundary) {
      assert.equal(boundary, t0);
      return [
        { kind: "payment", sourceRef: "synthetic_payment", occurredAt: t0, cents: 720, confirmed: true, decision: "KEEP_ERP_CONFIRMED" },
        { kind: "fiscal", sourceRef: "synthetic_invoice", occurredAt: t0, cents: 0, confirmed: true, decision: "KEEP_ERP_CONFIRMED" },
      ];
    },
    async verifyReentry() { return false; },
    async readReconciliation() { return undefined; },
  });
  const service = createPrismaLegacyRollbackService(clientWithFault, undefined, undefined, sources);
  const app = express();
  app.use(express.json(), attachAuthenticatedActor());
  app.use(createLegacyRollbackRouter(async () => service, {
    async resolveAuthorization() {
      return { roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], source: "persistent_rbac" };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/batches/${batchId}/rollback/${rollbackId}`;
  const token = await signAccessToken({
    user_id: actorUserId, tenant_id: tenantId, email: "fixture@example.invalid", roles: ["platform_admin"],
  });
  async function post(action: string, clientActionId: string, reasonNote = "") {
    const result = await fetch(`${url}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ clientActionId, reasonCode: "fixture", reasonNote }),
    });
    return { status: result.status, body: await result.json() };
  }
  function state() {
    return withTenantRls(db, tenantId, async (tx) => ({
      policy: await tx.legacyCutoverState.findFirstOrThrow({
        where: { tenant_id: tenantId, import_batch_id: batchId, is_current: true },
        select: { phase: true, operational_mode: true, policy_version: true },
      }),
      events: await tx.legacyCutoverEvent.findMany({
        where: { tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId },
        orderBy: { sequence_no: "asc" },
      }),
    }));
  }

  const before = await state();
  assert.ok((await post("freeze-after-open", "freeze_1")).status >= 400);
  assert.deepEqual(await state(), before);

  faultOnAppend = false;
  assert.equal((await post("freeze-after-open", "freeze_1")).status, 200);
  const frozen = await state();
  assert.deepEqual(frozen.policy, { phase: "AFTER_OPEN", operational_mode: "FROZEN_FOR_ROLLBACK", policy_version: 3 });
  assert.equal(frozen.events.at(-1)?.event_type, "WRITES_FROZEN");
  assert.equal((await post("capture-after-open", "capture_1")).status, 409);
  assert.deepEqual(await state(), frozen);

  isDrained = true;
  const pending = await post("capture-after-open", "capture_1");
  assert.equal(pending.status, 409);
  assert.equal(pending.body.error.reason, "legacy_rollback_drain_pending");
  assert.deepEqual(await state(), frozen);
  await createPrismaCutoverAdmission(db).complete(tenantId, pendingAdmissionId);

  const [captured, repeated] = await Promise.all([
    post("capture-after-open", "capture_1"),
    post("capture-after-open", "capture_1"),
  ]);
  assert.equal(captured.status, 200);
  assert.deepEqual(repeated, captured);
  const conflict = await post("capture-after-open", "capture_1", "nota diferente");
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.reason, "idempotency_conflict");
  assert.deepEqual((await state()).events.slice(-3).map(({ event_type }) => event_type),
    ["EVENTS_CAPTURED", "REENTRY_PENDING", "REENTRY_PENDING"]);
});
