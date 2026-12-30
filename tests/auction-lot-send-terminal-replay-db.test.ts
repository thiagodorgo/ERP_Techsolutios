import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma, PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { JobQueue } from "../src/infra/jobs/job.queue.js";
import { JobRegistry } from "../src/infra/jobs/job.registry.js";
import type { JobEnvelope } from "../src/infra/jobs/job.types.js";
import { JobWorker } from "../src/infra/jobs/job.worker.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { issueLotLink } from "../src/modules/auction/auction-lot-link.js";
import { createAuctionLotOutboxConsumer, PrismaAuctionLotOutboxRepository } from "../src/modules/auction/auction-lot-outbox.job.js";
import { createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { lotArtifactMetadata, lotArtifactStore } from "./helpers/auction-lot-artifact.fixture.js";
import { cleanupIdentityFixture, createOrgWithUser, type OrgFixture } from "./helpers/auth-identity-fixture.js";

test("reentrega do trabalho de envio de lote", async (t) => {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "teste requer DATABASE_URL");
  const client = createPrismaClient(databaseUrl);
  let fixtureTenantId: string | undefined;
  t.after(async () => {
    try {
      if (fixtureTenantId) await cleanup(client, fixtureTenantId);
    } finally {
      await client.$disconnect();
    }
  });

  const slug = `lot-replay-${randomUUID()}`;
  const org = await createOrgWithUser(client, {
    name: slug,
    slug,
    email: `${slug}@test.invalid`,
    password: "P@ssw0rd-fixture",
  });
  fixtureTenantId = org.tenantId;

  await t.test("T-4-INCONCLUSIVO · resposta sem recibo exige conferência e não repete o envio", async (scenario) => {
    const job = await prepareJob(client, org);
    const repository = new PrismaAuctionLotOutboxRepository(client);
    const send = scenario.mock.fn(async () => ({ messageId: " " }));
    const prepare = scenario.mock.fn(async () => undefined);
    const scanAt = new Date(Date.now() + 1_000);
    const consume = createAuctionLotOutboxConsumer({
      repository,
      prepare,
      now: () => scanAt,
      send: createAuctionLotDispatchSendJobHandler({
        client, store: lotArtifactStore, mailer: { send },
        reserveDelivery: repository.reserveDelivery.bind(repository),
      }),
    });

    await consume(org.tenantId);
    assert.equal(send.mock.callCount(), 1);
    assert.equal(prepare.mock.callCount(), 0);
    const persisted = await dispatchState(client, org.tenantId, job.payload.attempt_id);
    assert.equal(persisted.attempt.status, "PENDING");
    assert.equal(persisted.attempt.message_id, null);
    assert.equal(persisted.attempt.error_code, "lot_send_requires_review");
    assert.equal(persisted.dispatch.status, "SENDING");
    assert.equal(persisted.tokens.length, 2);
    assert.ok(persisted.tokens.every((token) => token.revoked_at === null));
    assert.equal(persisted.outboxes.length, 1);
    assert.equal(persisted.outboxes[0].row.status, "FAILED");
    assert.equal(persisted.outboxes[0].row.last_error_code, "lot_send_requires_review");
    assert.ok(persisted.outboxes[0].protected_links);

    await consume(org.tenantId);
    assert.equal(send.mock.callCount(), 1);
    assert.deepEqual(await dispatchState(client, org.tenantId, job.payload.attempt_id), persisted);
  });

  await t.test("SENT confirma o mesmo trabalho, com um único envio e estado intacto", async (scenario) => {
    const job = await prepareJob(client, org);
    const send = scenario.mock.fn(async () => ({ messageId: "accepted" }));
    const deliver = simulatedQueue(scenario, createAuctionLotDispatchSendJobHandler({ client, store: lotArtifactStore, mailer: { send } }));

    await deliver(job);
    const sent = await dispatchState(client, org.tenantId, job.payload.attempt_id);
    assert.equal(sent.attempt.status, "SENT");
    assert.equal(sent.attempt.message_id, "accepted");
    assert.equal(sent.dispatch.status, "SENT");
    assert.equal(sent.tokens.length, 2);
    assert.ok(sent.tokens.every((token) => token.revoked_at === null));
    assert.equal(sent.outboxes.length, 1);
    assert.equal(sent.outboxes[0].protected_links, null);

    await deliver(job);
    assert.equal(send.mock.callCount(), 1);
    assert.deepEqual(await dispatchState(client, org.tenantId, job.payload.attempt_id), sent);
  });

  await t.test("FAILED confirma o mesmo trabalho e preserva a falha registrada", async (scenario) => {
    const job = await prepareJob(client, org);
    const send = scenario.mock.fn(async () => { throw new Error("provider_rejected"); });
    const deliver = simulatedQueue(scenario, createAuctionLotDispatchSendJobHandler({ client, store: lotArtifactStore, mailer: { send } }));

    await assert.rejects(() => deliver(job), { message: "provider_rejected" });
    const failed = await dispatchState(client, org.tenantId, job.payload.attempt_id);
    assert.equal(failed.attempt.status, "FAILED");
    assert.equal(failed.attempt.error_code, "provider_rejected");
    assert.equal(failed.dispatch.status, "FAILED");
    assert.equal(failed.tokens.length, 2);
    assert.ok(failed.tokens.every((token) => typeof token.revoked_at === "string"));
    assert.equal(failed.outboxes.length, 1);
    assert.equal(failed.outboxes[0].protected_links, null);

    await deliver(job);
    assert.equal(send.mock.callCount(), 1);
    assert.deepEqual(await dispatchState(client, org.tenantId, job.payload.attempt_id), failed);
  });

  await t.test("tentativa inexistente, pendente incompleta ou trabalho sem contexto é recusado", async (scenario) => {
    const send = scenario.mock.fn(async () => ({ messageId: "unexpected" }));
    const deliver = simulatedQueue(scenario, createAuctionLotDispatchSendJobHandler({ client, store: lotArtifactStore, mailer: { send } }));
    const unknown = sendJob(org.tenantId, randomUUID());

    await assert.rejects(() => deliver(unknown), { message: "lot_send_unavailable" });
    await assert.rejects(() => deliver({ ...unknown, tenantId: undefined }), { message: "lot_send_job_context_required" });
    await assert.rejects(() => deliver({ ...unknown, payload: {} }), { message: "lot_send_job_context_required" });

    const pending = await prepareJob(client, org);
    const attemptId = pending.payload.attempt_id;
    await withTenantRls(client, org.tenantId, (tx) => tx.$executeRaw`
      DELETE FROM auction_lot_dispatch_tokens
       WHERE tenant_id=${org.tenantId}::uuid AND attempt_id=${attemptId}::uuid AND kind='CONFIRM'`);
    const incomplete = await dispatchState(client, org.tenantId, attemptId);
    assert.equal(incomplete.attempt.status, "PENDING");
    assert.equal(incomplete.tokens.length, 1);
    await assert.rejects(() => deliver(pending), { message: "lot_send_unavailable" });
    assert.deepEqual(await dispatchState(client, org.tenantId, attemptId), incomplete);

    assert.equal(send.mock.callCount(), 0);
  });
});

function simulatedQueue(t: test.TestContext, handler: ReturnType<typeof createAuctionLotDispatchSendJobHandler>) {
  const queue = new JobQueue();
  const registry = new JobRegistry();
  registry.register("auction.lot-dispatch.send", handler);
  let delivery: JobEnvelope;
  t.mock.method(queue, "dequeue", async () => delivery);
  t.mock.method(queue, "fail", async (_job: JobEnvelope, error: unknown) => { throw error; });
  const complete = t.mock.method(queue, "complete", async (job: JobEnvelope) => ({ ...job, status: "completed" as const }));
  const worker = new JobWorker({
    queue,
    registry,
    captureJobExecution: async () => {},
    logger: { info() {}, warn() {}, error() {} },
  });

  return async (job: JobEnvelope) => {
    delivery = job;
    const previousCompletions = complete.mock.callCount();
    assert.equal(await worker.processNextJob(), true);
    assert.equal(complete.mock.callCount(), previousCompletions + 1);
    assert.equal(complete.mock.calls[previousCompletions].arguments[0], job);
  };
}

function sendJob(tenantId: string, attemptId: string): JobEnvelope<{ attempt_id: string }> {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), name: "auction.lot-dispatch.send", payload: { attempt_id: attemptId },
    tenantId, status: "processing", attempts: 0, maxAttempts: 1, backoffMs: 0,
    correlationId: randomUUID(), runAfter: now, createdAt: now, updatedAt: now,
  };
}

async function prepareJob(client: PrismaClient, { tenantId, userId }: OrgFixture) {
  const branchId = randomUUID();
  const eventId = randomUUID();
  const auctioneerId = randomUUID();
  const dispatchId = randomUUID();
  await withTenantRls(client, tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO branches (id, tenant_id, name, code)
      VALUES (${branchId}::uuid, ${tenantId}::uuid, 'Pátio', ${branchId.slice(0, 8)})`;
    await tx.$executeRaw`
      INSERT INTO auction_events (id, tenant_id, branch_id, name, auction_on, status, version, client_action_id, created_by, updated_by)
      VALUES (${eventId}::uuid, ${tenantId}::uuid, ${branchId}::uuid, 'Leilão', now() + interval '1 day',
              'DRAFT', 1, gen_random_uuid(), ${userId}::uuid, ${userId}::uuid)`;
    await tx.$executeRaw`
      INSERT INTO official_auctioneers (id, tenant_id, name, email, created_by, updated_by)
      VALUES (${auctioneerId}::uuid, ${tenantId}::uuid, 'Leiloeiro', 'leiloeiro@test.invalid', ${userId}::uuid, ${userId}::uuid)`;
    await tx.$executeRaw`
      INSERT INTO auction_lot_dispatches
        (id, tenant_id, branch_id, event_id, auctioneer_id, recipient_email, status, artifact_ref, created_by, updated_by, artifact_sha256, artifact_bytes)
      VALUES (${dispatchId}::uuid, ${tenantId}::uuid, ${branchId}::uuid, ${eventId}::uuid, ${auctioneerId}::uuid,
              'leiloeiro@test.invalid', 'READY', 'opaque/v1.zip', ${userId}::uuid, ${userId}::uuid,
              ${lotArtifactMetadata.artifact_sha256}, ${lotArtifactMetadata.artifact_bytes})`;
  });

  const now = new Date();
  const downloadId = randomUUID();
  const confirmId = randomUUID();
  const download = await issueLotLink({ tenantId, tokenId: downloadId, kind: "DOWNLOAD", now });
  const confirm = await issueLotLink({ tenantId, tokenId: confirmId, kind: "CONFIRM", now });
  const repository = new PrismaAuctionLotDispatchRepository(client);
  const { attemptId } = await repository.createSendAttempt({
    tenantId, dispatchId, actorId: userId, senderEmail: "sender@test.invalid", ccEmails: [], subject: "Lote", resend: false,
    downloadToken: { id: downloadId, hash: download.nonceHash, expiresAt: download.expiresAt },
    confirmToken: { id: confirmId, hash: confirm.nonceHash, expiresAt: confirm.expiresAt },
  });
  return sendJob(tenantId, attemptId);
}

async function dispatchState(client: PrismaClient, tenantId: string, attemptId: string) {
  return withTenantRls(client, tenantId, async (tx) => {
    const [state] = await tx.$queryRaw<Array<{
      attempt: Prisma.JsonObject;
      dispatch: Prisma.JsonObject;
      tokens: Prisma.JsonObject[];
      outboxes: Array<{ row: Prisma.JsonObject; protected_links: string | null }>;
    }>>`
      SELECT to_jsonb(a) AS attempt, to_jsonb(d) AS dispatch,
             (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]'::jsonb)
                FROM auction_lot_dispatch_tokens t
               WHERE t.tenant_id=a.tenant_id AND t.attempt_id=a.id) AS tokens,
             (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'row', to_jsonb(o), 'protected_links', o.payload->>'protected_links') ORDER BY o.id), '[]'::jsonb)
                     FROM auction_lot_dispatch_outboxes o
                    WHERE o.tenant_id=d.tenant_id AND o.dispatch_id=d.id
                      AND o.event_type='auction.lot_dispatch.send_requested'
                      AND o.payload->>'attempt_id'=a.id::text) AS outboxes
        FROM auction_lot_dispatch_attempts a
        JOIN auction_lot_dispatches d ON d.tenant_id=a.tenant_id AND d.id=a.dispatch_id
       WHERE a.tenant_id=${tenantId}::uuid AND a.id=${attemptId}::uuid`;
    assert.ok(state);
    return state;
  });
}

async function cleanup(client: PrismaClient, tenantId: string) {
  await withTenantRls(client, tenantId, async (tx) => {
    await tx.$executeRaw`DELETE FROM auction_lot_dispatch_tokens WHERE tenant_id=${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM auction_lot_dispatch_outboxes WHERE tenant_id=${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM auction_lot_dispatch_attempts WHERE tenant_id=${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM auction_lot_dispatches WHERE tenant_id=${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM official_auctioneers WHERE tenant_id=${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM auction_events WHERE tenant_id=${tenantId}::uuid`;
    await tx.$executeRaw`DELETE FROM branches WHERE tenant_id=${tenantId}::uuid`;
  });
  await cleanupIdentityFixture(client, [tenantId]);
}
