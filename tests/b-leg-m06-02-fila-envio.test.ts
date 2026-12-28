import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3ServiceException, type S3Client } from "@aws-sdk/client-s3";

import {
  startJobWorkerIfEnabled, type JobWorkerModules,
} from "../src/infra/jobs/job-worker.bootstrap.js";
import type { JobEnvelope } from "../src/infra/jobs/job.types.js";
import { S3AuctionLotArtifactStore } from "../src/modules/auction/auction-lot-artifact-store.js";
import {
  AUCTION_LOT_OUTBOX_LEASE_MS, AUCTION_LOT_OUTBOX_MAX_ATTEMPTS,
  createAuctionLotOutboxConsumer, getAuctionLotOutboxProgress, isAuctionLotOutboxDue, PrismaAuctionLotOutboxRepository, SEND_PROVIDER_STARTED,
  type AuctionLotOutboxClaim, type AuctionLotOutboxEntry, type AuctionLotOutboxOutcome,
  type AuctionLotOutboxProgress, type AuctionLotOutboxRepository,
} from "../src/modules/auction/auction-lot-outbox.job.js";

import { assertLotDispatchSendStatus } from "../src/modules/auction/auction-lot-dispatch.types.js";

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

  async finish(claim: AuctionLotOutboxClaim, finishedAt: Date) {
    const row = this.rows.find(({ id }) => id === claim.id);
    assert.ok(row);
    assert.equal(row.nextAttemptAt, claim.leaseUntil);
    Object.assign(row, getAuctionLotOutboxProgress(claim, finishedAt, this.outcomes.get(claim.id)));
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

function artifactIntegrity(body: Buffer) {
  return { bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") };
}

function objectStorage(orphan: Buffer, current: Buffer) {
  const originalRef = "dispatch/v1.zip";
  const originalKey = `lotes/${tenantId}/${originalRef}`;
  const objects = new Map([[originalKey, orphan]]);
  const client = {
    async send(command: GetObjectCommand | HeadObjectCommand | PutObjectCommand) {
      const key = command.input.Key!;
      if (command instanceof PutObjectCommand) {
        assert.equal(command.input.IfNoneMatch, "*");
        if (objects.has(key)) {
          throw new S3ServiceException({ name: "PreconditionFailed", $fault: "client", $metadata: { httpStatusCode: 412 } });
        }
        assert.equal(command.input.ContentLength, current.length);
        objects.set(key, current);
        return {};
      }
      const body = objects.get(key);
      assert.ok(body, key);
      if (command instanceof GetObjectCommand) return { Body: Readable.from([body]) };
      const { sha256, bytes } = artifactIntegrity(body);
      return { Metadata: { sha256 }, ContentLength: bytes };
    },
  } as unknown as S3Client;
  const store = new S3AuctionLotArtifactStore(client, "bucket-ficticio", "lotes");
  const put = () => store.put({
    tenantId, dispatchId: "dispatch", version: 1, filePath: fileURLToPath(import.meta.url),
    ...artifactIntegrity(current),
  });
  return { put, objects, originalKey, originalRef, keyFor: (ref: string) => `lotes/${tenantId}/${ref}` };
}

test("J1-03 · reaproveita órfão com os mesmos bytes da seleção atual", async () => {
  const body = Buffer.from("ZIP atual");
  const s3 = objectStorage(body, body);
  assert.equal((await s3.put()).ref, s3.originalRef);
  assert.equal(s3.objects.size, 1);
});

test("J1-03 · órfão diferente fica intacto e a referência aponta para o ZIP atual", async () => {
  const orphan = Buffer.from("ZIP antigo");
  const current = Buffer.from("ZIP novo!!");
  assert.equal(orphan.length, current.length, "o tamanho sozinho não distingue os pacotes");
  const s3 = objectStorage(orphan, current);
  const { ref } = await s3.put();
  assert.notEqual(ref, s3.originalRef);
  assert.deepEqual(s3.objects.get(s3.originalKey), orphan);
  assert.deepEqual(s3.objects.get(s3.keyFor(ref)), current);
});

test("J1-03 · replay após retirada de foto mantém apenas a seleção atual na referência publicada", async () => {
  const { buildLotPackage } = await import("../src/modules/auction/auction-lot-package.js");
  async function zip(photoRefs: string[]) {
    const chunks: Buffer[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, done) { chunks.push(chunk); done(); },
    });
    const result = await buildLotPackage({
      eventPublicId: "evento", vehicles: [{ publicId: "abcd1234", data: { lotNumber: "1" }, photoRefs }],
    }, async () => Buffer.from("foto retirada"), destination);
    return { ...result, body: Buffer.concat(chunks) };
  }
  const orphan = await zip(["foto"]);
  const current = await zip([]);
  assert.ok(orphan.entries.includes("1-abcd1234/fotos/001.jpg"));
  assert.ok(!current.entries.some((entry) => entry.includes("/fotos/")));
  const s3 = objectStorage(orphan.body, current.body);
  const { ref } = await s3.put();
  assert.notEqual(ref, s3.originalRef);
  assert.deepEqual(s3.objects.get(s3.originalKey), orphan.body);
  assert.deepEqual(s3.objects.get(s3.keyFor(ref)), current.body);
});

const readyArtifact = Buffer.from("ZIP pronto");
const readyIntegrity = artifactIntegrity(readyArtifact);

class SendOutboxFixture {
  readonly entry: Row;
  dispatch: string = "SENDING";
  attempt = "PENDING";
  error: string | null = null;
  revoked = false;
  protectedLinks: string | null = null;
  artifactBody = readyArtifact;
  providerCalls = 0;
  now = initialTime;

  constructor(attempts: number) {
    this.entry = outboxRow("send", { eventType: requested, attemptId: "attempt-1", attempts });
  }

  resume() {
    this.now = new Date(this.now.getTime() + AUCTION_LOT_OUTBOX_LEASE_MS);
  }

  async scan(fault: (step: string) => void, messageId = "accepted") {
    const { createAuctionLotDispatchSendJobHandler } = await import("../src/modules/auction/auction-lot-send.job.js");
    const { issueLotLink } = await import("../src/modules/auction/auction-lot-link.js");
    const download = await issueLotLink({ tenantId, tokenId: "download", kind: "DOWNLOAD", now: initialTime });
    const confirm = await issueLotLink({ tenantId, tokenId: "confirm", kind: "CONFIRM", now: initialTime });
    let checkpoint = false;

    const tx = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join("?");
        if (sql.includes('AS "eventType"')) {
          fault("claim");
          return this.entry.status === "PENDING" && isAuctionLotOutboxDue(this.entry, this.now) ? [{ ...this.entry }] : [];
        }
        if (sql.includes('AS "dispatchStatus"')) {
          fault(checkpoint ? "checkpoint outcome" : "initial outcome");
          return [{ dispatchStatus: this.dispatch, prepared: true, attemptStatus: this.attempt, attemptError: this.error }];
        }
        if (sql.includes("FOR NO KEY UPDATE")) return [{ id: this.entry.dispatchId }];
        if (sql.includes("FOR UPDATE")) {
          if (sql.includes("protected_links")) {
            fault("loadRetryLinks");
            return [{ id: this.entry.id, protected_links: this.protectedLinks }];
          }
          checkpoint = true;
          return [{ id: this.entry.id }];
        }
        assert.ok(sql.includes("AS download_id"), sql);
        fault("loadSend");
        return [{
          dispatch_id: this.entry.dispatchId, recipient_email: "recipient@example.invalid", artifact_ref: "zip",
          artifact_sha256: readyIntegrity.sha256, artifact_bytes: BigInt(readyIntegrity.bytes),
          attempt_id: this.entry.attemptId, sender_email: "sender@example.invalid", cc_emails: [], subject: "Lote",
          download_id: "download", download_hash: download.nonceHash, download_expires_at: download.expiresAt,
          confirm_id: "confirm", confirm_hash: confirm.nonceHash, confirm_expires_at: confirm.expiresAt, has_withdrawn_lot: false,
        }];
      },
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join("?");
        if (sql.includes("set_config")) return 1;
        if (sql.includes("UPDATE auction_lot_dispatches")) {
          fault("write dispatch");
          this.dispatch = String(values[0]);
        } else if (sql.includes("UPDATE auction_lot_dispatch_attempts")) {
          if (values[0] === SEND_PROVIDER_STARTED) {
            fault("reserve provider");
            if (this.error !== null || this.attempt !== "PENDING") return 0;
            this.error = SEND_PROVIDER_STARTED;
          } else {
            fault("write attempt");
            this.attempt = sql.includes("'SENT'") ? "SENT" : "FAILED";
            this.error = null;
          }
        } else if (sql.includes("UPDATE auction_lot_dispatch_outboxes")) {
          fault(sql.includes("payload-'") ? "clear links" : "save links");
          this.protectedLinks = sql.includes("payload-'") ? null : String(values[0]);
        } else {
          assert.fail(sql);
        }
        return 1;
      },
      auctionLotDispatch: {
        updateMany: async ({ data }: { data: { status: string } }) => {
          this.dispatch = data.status;
          return { count: 1 };
        },
      },
      auctionLotDispatchAttempt: {
        updateMany: async ({ data }: { data: { status?: string; error_code: string } }) => {
          if (!data.status) fault("write review");
          if (data.status) this.attempt = data.status;
          this.error = data.error_code;
          return { count: 1 };
        },
      },
      auctionLotDispatchToken: {
        updateMany: async () => {
          this.revoked = true;
          return { count: 2 };
        },
      },
      auctionLotDispatchOutbox: {
        update: async ({ data }: { data: {
          status?: Row["status"]; attempts?: number; next_attempt_at: Date | null;
          processed_at?: Date | null; last_error_code?: string | null;
        } }) => {
          if (!data.status) {
            fault("write lease");
            this.entry.nextAttemptAt = data.next_attempt_at;
            return;
          }
          fault("checkpoint outbox");
          Object.assign(this.entry, {
            status: data.status, attempts: data.attempts, nextAttemptAt: data.next_attempt_at,
            processedAt: data.processed_at, lastErrorCode: data.last_error_code,
          });
        },
      },
    };
    const client = {
      $transaction: async <T>(work: (db: typeof tx) => Promise<T>) => {
        const snapshot = structuredClone({
          entry: this.entry, dispatch: this.dispatch, attempt: this.attempt,
          error: this.error, revoked: this.revoked, protectedLinks: this.protectedLinks,
        });
        let result: T;
        try {
          result = await work(tx);
        } catch (error) {
          Object.assign(this.entry, snapshot.entry);
          const { entry: _entry, ...state } = snapshot;
          Object.assign(this, state);
          throw error;
        }
        if (this.error === SEND_PROVIDER_STARTED && snapshot.error === null) fault("reserve provider commit");
        return result;
      },
    } as unknown as import("@prisma/client").PrismaClient;
    const repository = new PrismaAuctionLotOutboxRepository(client);
    const send = createAuctionLotDispatchSendJobHandler({
      client,
      store: { open: async () => Readable.from([this.artifactBody]) },
      reserveDelivery: repository.reserveDelivery.bind(repository),
      mailer: {
        send: async () => {
          this.providerCalls += 1;
          fault("provider");
          return { messageId };
        },
      },
    });
    await createAuctionLotOutboxConsumer({ repository, send, prepare: async () => {}, now: () => this.now })(tenantId);
  }
}

test("J1-03 · troca de bytes entre READY e envio impede chamada ao provedor", async () => {
  const fixture = new SendOutboxFixture(AUCTION_LOT_OUTBOX_MAX_ATTEMPTS - 1);
  fixture.artifactBody = Buffer.from("ZIP trocou");
  assert.equal(fixture.artifactBody.length, readyArtifact.length);
  await fixture.scan(() => {});
  assert.equal(fixture.providerCalls, 0);
  assert.equal(fixture.dispatch, "FAILED");
  assert.equal(fixture.entry.status, "FAILED");
  assert.equal(fixture.revoked, true);
});

const beforeProvider = ["initial outcome", "loadSend", "loadRetryLinks", "save links", "reserve provider"];
const afterProvider = ["provider", "missing receipt", "write dispatch", "write attempt", "clear links"];
const firstOrLast = [0, AUCTION_LOT_OUTBOX_MAX_ATTEMPTS - 1];

function injectedFailure(...stages: string[]) {
  return (stage: string) => {
    if (stages.includes(stage)) throw new Error(stage);
  };
}

function assertGates(fixture: SendOutboxFixture, resend: boolean) {
  assert.throws(() => assertLotDispatchSendStatus(fixture.dispatch, false));
  const tryResend = () => assertLotDispatchSendStatus(fixture.dispatch, true);
  if (resend) assert.doesNotThrow(tryResend);
  else assert.throws(tryResend);
}

function assertReview(fixture: SendOutboxFixture, attempts: number, providerCalls = 1) {
  assert.equal(fixture.entry.status, "FAILED");
  assert.equal(fixture.entry.attempts, attempts);
  assert.equal(fixture.entry.lastErrorCode, "lot_send_requires_review");
  assert.equal(fixture.entry.processedAt, fixture.now);
  assert.equal(fixture.entry.nextAttemptAt, null);
  assert.equal(fixture.dispatch, "SENDING");
  assert.equal(fixture.attempt, "PENDING");
  assert.equal(fixture.error, "lot_send_requires_review");
  assert.equal(fixture.revoked, false);
  assert.equal(fixture.providerCalls, providerCalls);
  assertGates(fixture, false);
}

for (const previousAttempts of firstOrLast) {
  const attempts = previousAttempts + 1;
  for (const stage of beforeProvider) {
    test(`J1-01 · tentativa ${attempts}: falha anterior ao provedor em ${stage}`, async () => {
      const fixture = new SendOutboxFixture(previousAttempts);
      await fixture.scan(injectedFailure(stage));
      const exhausted = attempts === AUCTION_LOT_OUTBOX_MAX_ATTEMPTS;
      assert.equal(fixture.entry.status, exhausted ? "FAILED" : "PENDING");
      assert.equal(fixture.entry.attempts, attempts);
      assert.equal(fixture.entry.lastErrorCode, "lot_send_failed");
      assert.equal(fixture.entry.processedAt, exhausted ? fixture.now : null);
      assert.equal(fixture.entry.nextAttemptAt?.getTime(), exhausted ? undefined : fixture.now.getTime() + 60_000);
      assert.equal(fixture.dispatch, exhausted ? "FAILED" : "SENDING");
      assert.equal(fixture.attempt, exhausted ? "FAILED" : "PENDING");
      assert.equal(fixture.error, exhausted ? "lot_send_failed" : null);
      assert.equal(fixture.revoked, exhausted);
      assert.equal(fixture.providerCalls, 0);
      assertGates(fixture, exhausted);
    });
  }

  for (const stage of afterProvider) {
    test(`J1-01 · tentativa ${attempts}: exige conferência após ${stage}`, async () => {
      const fixture = new SendOutboxFixture(previousAttempts);
      await fixture.scan(stage === "missing receipt" ? () => {} : injectedFailure(stage), stage === "missing receipt" ? "" : "accepted");
      assertReview(fixture, attempts);
      fixture.resume();
      await fixture.scan(() => {});
      assert.equal(fixture.providerCalls, 1);
      assertGates(fixture, false);
    });
  }

  for (const stage of ["claim", "write lease"]) {
    test(`J1-01 · tentativa ${attempts}: retoma após falha em ${stage}`, async () => {
      const fixture = new SendOutboxFixture(previousAttempts);
      await assert.rejects(() => fixture.scan(injectedFailure(stage)), new Error(stage));
      assert.equal(fixture.entry.status, "PENDING");
      assert.equal(fixture.entry.attempts, previousAttempts);
      assert.equal(fixture.entry.nextAttemptAt, null);
      assert.equal(fixture.providerCalls, 0);
      assert.equal(fixture.dispatch, "SENDING");
      assertGates(fixture, false);
      await fixture.scan(() => {});
      assert.equal(fixture.providerCalls, 1);
      assert.equal(fixture.entry.status, "COMPLETED");
      assert.equal(fixture.entry.attempts, attempts);
      assert.equal(fixture.dispatch, "SENT");
      assertGates(fixture, true);
    });
  }

  for (const stage of ["checkpoint outcome", "write review", "checkpoint outbox"]) {
    test(`J1-01 · tentativa ${attempts}: recupera a conferência se falhar ${stage}`, async () => {
      const fixture = new SendOutboxFixture(previousAttempts);
      await assert.rejects(() => fixture.scan(injectedFailure("provider", stage)), new Error(stage));
      assert.equal(fixture.entry.status, "PENDING");
      assert.equal(fixture.entry.attempts, previousAttempts);
      assert.equal(fixture.entry.processedAt, null);
      assert.equal(fixture.dispatch, "SENDING");
      assert.equal(fixture.error, SEND_PROVIDER_STARTED);
      assert.equal(fixture.providerCalls, 1);
      assertGates(fixture, false);
      fixture.resume();
      await fixture.scan(() => {});
      assertReview(fixture, attempts);
    });
  }

  test(`J1-01 · tentativa ${attempts}: recupera reserva durável sem confirmação da gravação`, async () => {
    const fixture = new SendOutboxFixture(previousAttempts);
    await assert.rejects(() => fixture.scan(injectedFailure("reserve provider commit", "checkpoint outcome")), /checkpoint outcome/);
    assert.equal(fixture.entry.status, "PENDING");
    assert.equal(fixture.dispatch, "SENDING");
    assert.equal(fixture.error, SEND_PROVIDER_STARTED);
    assert.equal(fixture.providerCalls, 0);
    assertGates(fixture, false);
    fixture.resume();
    await fixture.scan(() => {});
    assertReview(fixture, attempts, 0);
  });

  test(`J1-01 · tentativa ${attempts}: confirma aceitação durável após falha no checkpoint`, async () => {
    const fixture = new SendOutboxFixture(previousAttempts);
    await assert.rejects(() => fixture.scan(injectedFailure("checkpoint outbox")), /checkpoint outbox/);
    assert.equal(fixture.entry.status, "PENDING");
    assert.equal(fixture.dispatch, "SENT");
    assert.equal(fixture.attempt, "SENT");
    assert.equal(fixture.error, null);
    assertGates(fixture, true);
    fixture.resume();
    await fixture.scan(() => {});
    assert.equal(fixture.entry.status, "COMPLETED");
    assert.equal(fixture.entry.attempts, attempts);
    assert.equal(fixture.entry.lastErrorCode, null);
    assert.equal(fixture.providerCalls, 1);
  });

  test(`J1-01 · tentativa ${attempts}: recupera falha pré-provedor se o checkpoint também falhar`, async () => {
    const fixture = new SendOutboxFixture(previousAttempts);
    const exhausted = attempts === AUCTION_LOT_OUTBOX_MAX_ATTEMPTS;
    await assert.rejects(() => fixture.scan(injectedFailure("loadSend", "checkpoint outbox")), /checkpoint outbox/);
    assert.equal(fixture.entry.status, "PENDING");
    assert.equal(fixture.entry.attempts, previousAttempts);
    assert.equal(fixture.dispatch, "SENDING");
    assert.equal(fixture.attempt, "PENDING");
    assert.equal(fixture.revoked, false);
    assertGates(fixture, false);
    fixture.resume();
    await fixture.scan(injectedFailure("loadSend"));
    assert.equal(fixture.entry.status, exhausted ? "FAILED" : "PENDING");
    assert.equal(fixture.entry.attempts, attempts);
    assert.equal(fixture.entry.lastErrorCode, "lot_send_failed");
    assert.equal(fixture.dispatch, exhausted ? "FAILED" : "SENDING");
    assert.equal(fixture.attempt, exhausted ? "FAILED" : "PENDING");
    assert.equal(fixture.revoked, exhausted);
    assert.equal(fixture.providerCalls, 0);
    assertGates(fixture, exhausted);
  });
}
