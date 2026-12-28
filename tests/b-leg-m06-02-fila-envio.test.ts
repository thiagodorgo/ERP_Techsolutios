import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { HeadObjectCommand, PutObjectCommand, S3ServiceException, type S3Client } from "@aws-sdk/client-s3";

import {
  startJobWorkerIfEnabled, type JobWorkerModules,
} from "../src/infra/jobs/job-worker.bootstrap.js";
import type { JobEnvelope } from "../src/infra/jobs/job.types.js";
import { S3AuctionLotArtifactStore } from "../src/modules/auction/auction-lot-artifact-store.js";
import {
  AUCTION_LOT_OUTBOX_LEASE_MS, AUCTION_LOT_OUTBOX_MAX_ATTEMPTS,
  createAuctionLotOutboxConsumer, isAuctionLotOutboxDue,
  type AuctionLotOutboxClaim, type AuctionLotOutboxEntry, type AuctionLotOutboxOutcome,
  type AuctionLotOutboxProgress, type AuctionLotOutboxRepository,
} from "../src/modules/auction/auction-lot-outbox.job.js";

test("T-P10 · o bootstrap do worker Prisma inicia o consumidor da outbox", async () => {
  let scans = 0;
  const skip = async () => {};
  const modules = {
    startWorker: () => ({ lastSuccessfulTickAt: undefined }) as ReturnType<JobWorkerModules["startWorker"]>,
    enqueueInitialScheduledNotificationScan: skip,
    enqueueInitialImpoundReconcileScan: skip,
    enqueueInitialChargingAccrueScan: skip,
    enqueueInitialImpoundNotifyDueScan: skip,
    enqueueInitialSubscriptionMeasureDaily: skip,
    enqueueInitialSubscriptionCloseStatements: skip,
    enqueueInitialBillingChannelJobs: skip,
    enqueueInitialCloudAllocationImportCatchUp: skip,
    enqueueInitialCommissionsReconcileScan: skip,
    enqueueInitialAuctionLotOutboxScan: async () => { scans += 1; },
  };
  const options = { coreSaasPersistence: "prisma", startHeartbeat: false, modules };
  await startJobWorkerIfEnabled({ ...options, jobsWorkerEnabled: false });
  assert.equal(scans, 0);
  await startJobWorkerIfEnabled({ ...options, jobsWorkerEnabled: true });
  assert.equal(scans, 1, "o worker deve agendar a primeira varredura");
});

type Row = AuctionLotOutboxEntry & AuctionLotOutboxProgress;
const initialTime = new Date("2026-11-01T12:00:00.000Z");
const tenantId = "test-tenant";
const created = "auction.lot_dispatch.created";
const requested = "auction.lot_dispatch.send_requested";

function outboxRow(id: string, overrides: Partial<Row> = {}): Row {
  return {
    id, tenantId, dispatchId: id, attemptId: null, eventType: created,
    createdAt: new Date(initialTime.getTime() - 86_400_000), nextAttemptAt: null,
    status: "PENDING", attempts: 0, processedAt: null, lastErrorCode: null,
    ...overrides,
  };
}

class MemoryOutbox implements AuctionLotOutboxRepository {
  readonly outcomes = new Map<string, AuctionLotOutboxOutcome>();

  constructor(private readonly rows: Row[]) {}

  async claim(org: string, now: Date, sendEnabled: boolean) {
    const row = this.rows.find((candidate) => candidate.tenantId === org &&
      candidate.status === "PENDING" && candidate.processedAt === null &&
      candidate.attempts < AUCTION_LOT_OUTBOX_MAX_ATTEMPTS &&
      (candidate.eventType === created || sendEnabled) && isAuctionLotOutboxDue(candidate, now));
    if (!row) return undefined;
    const leaseUntil = new Date(now.getTime() + AUCTION_LOT_OUTBOX_LEASE_MS);
    const entry = { ...row, leaseUntil };
    row.nextAttemptAt = leaseUntil;
    return entry;
  }

  async renew(): Promise<boolean> {
    throw new Error("o ensaio com relógio injetado termina antes da renovação");
  }

  async readOutcome(claim: AuctionLotOutboxClaim) {
    return this.outcomes.get(claim.id);
  }

  async finish(claim: AuctionLotOutboxClaim, progress: AuctionLotOutboxProgress) {
    const row = this.rows.find(({ id }) => id === claim.id);
    assert.ok(row);
    assert.equal(row.nextAttemptAt, claim.leaseUntil);
    Object.assign(row, progress);
  }
}

test("T-P10 · consome pendente legado e deixa evento futuro, acertado e envio desligado intactos", async () => {
  const legacy = outboxRow("legacy");
  const future = outboxRow("future", { nextAttemptAt: new Date(initialTime.getTime() + 1) });
  const completed = outboxRow("done", { status: "COMPLETED", processedAt: initialTime });
  const send = outboxRow("send", { eventType: requested, attemptId: "attempt-1" });
  const untouched = structuredClone([future, completed, send]);
  const repository = new MemoryOutbox([legacy, future, completed, send]);
  const calls: JobEnvelope[] = [];
  const consume = createAuctionLotOutboxConsumer({
    repository,
    now: () => initialTime,
    async prepare(payload, job) {
      calls.push(job);
      assert.deepEqual(payload, { dispatch_id: job.id });
      assert.equal(job.tenantId, tenantId);
      repository.outcomes.set(job.id, { status: "COMPLETED" });
    },
  });
  await consume(tenantId);
  assert.deepEqual(calls.map((job) => job.id), ["legacy"]);
  assert.equal(legacy.status, "COMPLETED");
  assert.equal(legacy.attempts, 1);
  assert.equal(legacy.processedAt, initialTime);
  assert.equal(legacy.lastErrorCode, null);
  assert.deepEqual([future, completed, send], untouched);
});

test("T-P10 · reagenda falhas vencidas até três tentativas e registra a falha terminal", async () => {
  const entry = outboxRow("retry", { eventType: requested, attemptId: "attempt-1" });
  const repository = new MemoryOutbox([entry]);
  let now = initialTime;
  const attempts: number[] = [];
  const consume = createAuctionLotOutboxConsumer({
    repository,
    now: () => now,
    prepare: async () => { throw new Error("handler inesperado"); },
    async send(payload, job) {
      assert.deepEqual(payload, { attempt_id: "attempt-1" });
      assert.equal(job.maxAttempts, 3);
      attempts.push(job.attempts);
      throw new Error("indisponível");
    },
  });
  for (const delay of [60_000, 120_000]) {
    await consume(tenantId);
    assert.equal(entry.status, "PENDING");
    assert.equal(entry.attempts, attempts.length);
    assert.equal(entry.processedAt, null);
    assert.equal(entry.lastErrorCode, "lot_send_failed");
    assert.equal(entry.nextAttemptAt?.getTime(), now.getTime() + delay);
    now = entry.nextAttemptAt!;
  }
  await consume(tenantId);
  await consume(tenantId);
  assert.deepEqual(attempts, [0, 1, 2]);
  assert.equal(entry.status, "FAILED");
  assert.equal(entry.attempts, 3);
  assert.equal(entry.nextAttemptAt, null);
  assert.equal(entry.processedAt, now);
  assert.equal(entry.lastErrorCode, "lot_send_failed");
});

test("T-P10 · replay após o upload mantém o ZIP já gravado para a versão", async () => {
  const commands: Array<HeadObjectCommand | PutObjectCommand> = [];
  const persisted = { sha256: "a".repeat(64), bytes: 2_048 };
  const client = {
    async send(command: HeadObjectCommand | PutObjectCommand) {
      commands.push(command);
      if (command instanceof PutObjectCommand) {
        throw new S3ServiceException({ name: "PreconditionFailed", $fault: "client", $metadata: { httpStatusCode: 412 } });
      }
      return { Metadata: { sha256: persisted.sha256 }, ContentLength: persisted.bytes };
    },
  } as unknown as S3Client;
  const store = new S3AuctionLotArtifactStore(client, "bucket-ficticio", "lotes");
  const artifact = await store.put({
    tenantId, dispatchId: "dispatch", version: 1, filePath: fileURLToPath(import.meta.url),
    bytes: 1024, sha256: "b".repeat(64),
  });
  assert.deepEqual(artifact, { ref: "dispatch/v1.zip", persisted });
  const [put, head] = commands;
  assert.ok(put instanceof PutObjectCommand);
  assert.equal(put.input.IfNoneMatch, "*");
  assert.ok(head instanceof HeadObjectCommand);
  assert.equal(put.input.Key, head.input.Key);
});
