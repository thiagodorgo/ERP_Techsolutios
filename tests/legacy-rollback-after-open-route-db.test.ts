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
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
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
  const financeUserId = randomUUID();
  const pendingAdmissionId = randomUUID();
  const t0 = "2027-01-01T03:42:15.271Z";

  await db.tenant.create({ data: { id: tenantId, name: "Organização de ensaio", slug: tenantId } });
  // A rota confere a sessão viva no banco: cada pessoa do ensaio precisa existir e ter sessão aberta.
  const sessionOf = async (userId: string, email: string) => {
    await db.user.create({ data: { id: userId, tenant_id: tenantId, name: "Pessoa de ensaio", email, status: "active" } });
    const session = await db.authSession.create({ data: {
      tenant_id: tenantId, user_id: userId, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
    } });
    return session.id;
  };
  const actorSessionId = await sessionOf(actorUserId, `fixture-${actorUserId}@example.invalid`);
  const financeSessionId = await sessionOf(financeUserId, `finance-${financeUserId}@example.invalid`);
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
  let unknownDispatch = true;
  let financeRevoked = false;
  let measuredAt = new Date(0);
  let tamperReport = true;
  const reconciliation = reconcileLegacySnapshot({
    batchId,
    tables: [{ sourceTable: "synthetic", sourceKeys: ["fact_1", "fact_2"], preservedKeys: ["fact_1", "fact_2"], heldKeys: [], structureOnlyKeys: [] }],
    money: [], fiscal: [], media: [],
    parity: [{ reportCode: "synthetic_total", sourceCents: "720", targetCents: "720" }],
  });
  const sources: ResolveAfterOpenRollbackSources = (tx) => ({
    async revalidateApprovals(financeRequired) {
      if (!financeRequired) return true;
      if (financeRevoked) return false;
      const finance = await tx.legacyCutoverEvent.findFirst({
        where: { tenant_id: tenantId, import_batch_id: batchId, rollback_id: rollbackId, event_type: "FINANCE_APPROVED" },
        orderBy: { sequence_no: "desc" },
        select: { actor_user_id: true },
      });
      return finance?.actor_user_id === financeUserId;
    },
    async verifyDrain() { return isDrained; },
    async readFacts(boundary) {
      assert.equal(boundary, t0);
      if (unknownDispatch) {
        return [{ kind: "dispatch", sourceRef: "synthetic_legacy_send", confirmed: true, confirmedAt: null,
          occurredAt: t0, cents: 0, decision: "KEEP_ERP_CONFIRMED" }];
      }
      return [
        { kind: "payment", sourceRef: "synthetic_payment", occurredAt: t0, cents: 720, confirmed: true, decision: "KEEP_ERP_CONFIRMED" },
        { kind: "fiscal", sourceRef: "synthetic_invoice", occurredAt: t0, cents: 0, confirmed: true, decision: "KEEP_ERP_CONFIRMED" },
      ];
    },
    async verifyReentry(_fact, destinationRef) { return destinationRef === "synthetic_destination"; },
    async readReconciliation(capture) {
      const measurement = { count: 2, digest: capture.captureDigest };
      return {
        tenantId, importBatchId: batchId, rollbackId, captureDigest: capture.captureDigest,
        reportRef: "synthetic_reconciliation", measuredAt,
        report: tamperReport ? {
          ...reconciliation,
          parity: [{ reportCode: "synthetic_total", sourceCents: "720", targetCents: "700" }],
        } : reconciliation,
        reactivation: { before: measurement, after: measurement },
      };
    },
  });
  const service = createPrismaLegacyRollbackService(clientWithFault, undefined, undefined, sources, {
    async revalidateStamp(_tx, _scope, { eventType, actorUserId }) {
      return eventType === "FINANCE_APPROVED" && actorUserId === financeUserId;
    },
    async readPreOpenRehearsal() { return undefined; },
  });
  const app = express();
  app.use(express.json(), attachAuthenticatedActor());
  app.use(createLegacyRollbackRouter(async () => service, {
    async resolveAuthorization({ userId }) {
      return userId === financeUserId
        ? { roles: ["finance"], permissions: ["legacy_import:read", "screen:tenant.legacyRollback"], source: "persistent_rbac" }
        : { roles: ["platform_admin"], permissions: ["platform:legacy-import:run", "legacy_import:read", "screen:tenant.legacyRollback"], source: "persistent_rbac" };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/batches/${batchId}/rollback/${rollbackId}`;
  const token = await signAccessToken({
    user_id: actorUserId, tenant_id: tenantId, email: "fixture@example.invalid", roles: ["platform_admin"], session_id: actorSessionId,
  });
  async function post(action: string, clientActionId: string, reasonNote = "", destinationRef?: string) {
    const result = await fetch(`${url}/${action}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ clientActionId, reasonCode: "fixture", reasonNote, destinationRef }),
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
  const interrupted = await post("freeze-after-open", "freeze_1");
  assert.ok(interrupted.status >= 400 && ![401, 403].includes(interrupted.status), `a falha injetada chega ao serviço: ${interrupted.status}`);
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

  const unknown = await post("capture-after-open", "capture_1");
  assert.equal(unknown.status, 409);
  assert.equal(unknown.body.error.reason, "legacy_rollback_dispatch_time_unknown");
  assert.match(unknown.body.error.message, /sem horário registrado/);
  assert.deepEqual(await state(), frozen);

  unknownDispatch = false;
  const missingFinance = await post("capture-after-open", "capture_1");
  assert.equal(missingFinance.status, 409);
  assert.equal(missingFinance.body.error.reason, "legacy_rollback_finance_pending");
  assert.match(missingFinance.body.error.message, /permanece congelada/);
  assert.deepEqual(await state(), frozen);

  const currentUrl = new URL("/legacy-import/rollback/current", url);
  const current = await fetch(currentUrl, { headers: { authorization: "Bearer " + token } });
  assert.equal(current.status, 200);
  const { data: frozenView } = await current.json();
  assert.equal(frozenView.state.status, "WRITES_FROZEN");
  assert.equal(frozenView.pending.code, "legacy_rollback_finance_pending");

  const financeToken = await signAccessToken({
    user_id: financeUserId, tenant_id: tenantId, email: "finance@example.invalid", roles: ["finance"], session_id: financeSessionId,
  });
  const approveFinance = (actorToken: string) => fetch(url + "/approvals", {
    method: "POST",
    headers: { authorization: "Bearer " + actorToken, "content-type": "application/json" },
    body: JSON.stringify({ kind: "finance", clientActionId: "renew_finance", reasonCode: "fixture" }),
  });
  assert.equal((await approveFinance(token)).status, 409);
  assert.deepEqual(await state(), frozen);
  assert.equal((await approveFinance(financeToken)).status, 200);
  assert.equal((await approveFinance(financeToken)).status, 200);
  const renewed = await state();
  assert.deepEqual(renewed.policy, frozen.policy);
  assert.deepEqual(renewed.events.slice(frozen.events.length).map(({ event_type }) => event_type), ["FINANCE_APPROVED"]);

  const [captured, repeated] = await Promise.all([
    post("capture-after-open", "capture_1"),
    post("capture-after-open", "capture_1"),
  ]);
  assert.equal(captured.status, 200);
  assert.deepEqual(repeated, captured);
  const conflict = await post("capture-after-open", "capture_1", "nota diferente");
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.reason, "idempotency_conflict");
  const capturedState = await state();
  assert.deepEqual(capturedState.events.slice(-3).map(({ event_type }) => event_type),
    ["EVENTS_CAPTURED", "REENTRY_PENDING", "REENTRY_PENDING"]);

  const packageResponse = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(packageResponse.status, 200);
  const packet = (await packageResponse.json()).data.reentryPackage;
  assert.equal(packet.eventCount, 2);
  assert.equal(packet.confirmedCount, 0);
  assert.equal(packet.totalCents, 720);
  assert.deepEqual(packet.facts.map(({ decision }: { decision: string }) => decision),
    ["KEEP_ERP_CONFIRMED", "KEEP_ERP_CONFIRMED"]);
  assert.deepEqual(await state(), capturedState, "exportar o pacote não grava transição");

  const finalize = () => post("finalize-after-open", "finalize_1");
  const uncovered = await finalize();
  assert.equal(uncovered.status, 409);
  assert.equal(uncovered.body.error.reason, "legacy_rollback_invalid_transition");
  assert.deepEqual(await state(), capturedState);

  const firstFact = capturedState.events.at(-2)?.metadata as { factRef: string };
  financeRevoked = true;
  const revoked = await post(`events/${firstFact.factRef}/confirm-reentry`, "confirm_0", "", "synthetic_destination");
  assert.equal(revoked.status, 409);
  assert.equal(revoked.body.error.reason, "legacy_rollback_finance_pending");
  assert.deepEqual(await state(), capturedState);
  financeRevoked = false;

  for (const [index, pendingEvent] of capturedState.events.slice(-2).entries()) {
    const metadata = pendingEvent.metadata as { factRef?: string } | null;
    assert.ok(metadata?.factRef);
    const confirmed = await post(`events/${metadata.factRef}/confirm-reentry`, `confirm_${index}`, "", "synthetic_destination");
    assert.equal(confirmed.status, 200);
  }
  const covered = await state();
  const last = covered.events.at(-1);
  assert.ok(last);
  measuredAt = new Date(last.source_occurred_at.getTime() + 1);
  const altered = await finalize();
  assert.equal(altered.status, 409);
  assert.equal(altered.body.error.reason, "legacy_rollback_reconciliation_pending");
  assert.deepEqual(await state(), covered);

  tamperReport = false;
  assert.deepEqual(await finalize(), { status: 200, body: { data: { phase: "AFTER_OPEN", status: "FINALIZED" } } });
  const finalized = await state();
  assert.deepEqual(finalized.policy, frozen.policy);
  assert.deepEqual(finalized.events.slice(-2).map(({ event_type }) => event_type), ["RECONCILED", "FINALIZED"]);
  const finalPackageResponse = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(finalPackageResponse.status, 200);
  const finalPackage = (await finalPackageResponse.json()).data.reentryPackage;
  assert.equal(finalPackage.confirmedCount, 2);
  assert.equal(finalPackage.captureDigest, packet.captureDigest);
  assert.notEqual(finalPackage.integritySha256, packet.integritySha256);
  assert.deepEqual(await state(), finalized);
});
