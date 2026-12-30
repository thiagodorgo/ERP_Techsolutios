import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";

import { startJobWorkerIfEnabled, type JobWorkerModules } from "../src/infra/jobs/job-worker.bootstrap.js";
import { JobQueue } from "../src/infra/jobs/job.queue.js";
import { JobWorker } from "../src/infra/jobs/job.worker.js";
import { RedisClient, type RedisValue } from "../src/infra/redis/redis.client.js";
import {
  AUCTION_LOT_OUTBOX_JOB,
  createAuctionLotOutboxConsumer,
  createAuctionLotOutboxWorkerJobs,
  getAuctionLotOutboxProgress,
  type AuctionLotOutboxEntry,
  type AuctionLotOutboxOutcome,
  type AuctionLotOutboxProgress,
} from "../src/modules/auction/auction-lot-outbox.job.js";

const MINUTE = 60_000;
const RETRY = 5_000;
const START = new Date("2026-12-28T12:00:58Z");
const tenantId = "org";
type Row = AuctionLotOutboxEntry & AuctionLotOutboxProgress;

class MemoryRedis extends RedisClient {
  readonly values = new Map<string, string>();
  readonly delayed = new Map<string, number>();
  readonly pending: string[] = [];
  readonly submissions: string[] = [];
  failure?: "before" | "after";

  override async command(command: string, ...args: string[]): Promise<RedisValue> {
    const [key, value, member] = args;
    switch (command) {
      case "EVAL": {
        const [, keyCount] = args;
        if (keyCount === "1") {
          // Reinvindicação da cabeça observada (dequeue com admit): só retira o id espiado em LINDEX,
          // para a recusa da admissão não deixar outro trabalho fora da fila.
          const [, , pendingKey, jobId, mode] = args;
          assert.equal(pendingKey, "erp:jobs:pending");
          if (this.pending[0] !== jobId) return 0;
          const claimed = this.pending.shift();
          if (mode === "defer") this.pending.push(claimed);
          return 1;
        }
        const [, , receipt, data, destination, envelope, id, score] = args;
        assert.equal(keyCount, "3");
        this.submissions.push(id);
        const failure = this.failure;
        this.failure = undefined;
        if (failure === "before") throw new Error("Redis indisponível antes de aceitar");
        const previous = this.values.get(receipt);
        if (previous !== undefined) return previous;
        if (destination === "erp:jobs:delayed") this.delayed.set(id, Number(score));
        else {
          assert.equal(destination, "erp:jobs:pending");
          this.pending.push(id);
        }
        this.values.set(data, envelope);
        this.values.set(receipt, envelope);
        if (failure === "after") throw new Error("Confirmação do Redis perdida");
        return envelope;
      }
      case "SET": this.values.set(key, value); return "OK";
      case "GET": return this.values.get(key) ?? null;
      case "DEL": return Number(this.values.delete(key));
      case "RPUSH": this.pending.push(value); return this.pending.length;
      case "LPOP": return this.pending.shift() ?? null;
      case "LINDEX": return this.pending[0] ?? null;
      case "ZADD": this.delayed.set(member, Number(value)); return 1;
      case "ZREM": return Number(this.delayed.delete(value));
      case "ZRANGEBYSCORE":
        return [...this.delayed.entries()].filter(([, at]) => at <= Number(member)).map(([id]) => id);
      default: throw new Error(`Comando Redis inesperado: ${command}`);
    }
  }
}

function row(id: string, eventType: Row["eventType"] = "auction.lot_dispatch.created"): Row {
  return {
    id, tenantId, eventType, dispatchId: id, attemptId: eventType === "auction.lot_dispatch.send_requested" ? id : null,
    createdAt: new Date(START.getTime() - MINUTE), nextAttemptAt: null,
    status: "PENDING", attempts: 0, processedAt: null, lastErrorCode: null,
  };
}

function harness(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: START.getTime() });
  const redis = new MemoryRedis();
  const queue = new JobQueue({ redis });
  const sent: string[] = [];
  const prepared: string[] = [];
  const rows: Row[] = [];
  const outcomes = new Map<string, AuctionLotOutboxOutcome>();
  const consume = createAuctionLotOutboxConsumer({
    repository: {
      async claim(org, now, sendEnabled) {
        const entry = rows.find((candidate) => candidate.tenantId === org && candidate.status === "PENDING" &&
          (candidate.nextAttemptAt ?? candidate.createdAt) <= now &&
          (sendEnabled || candidate.eventType === "auction.lot_dispatch.created"));
        if (!entry) return undefined;
        const leaseUntil = new Date(now.getTime() + 5 * MINUTE);
        return { ...entry, leaseUntil };
      },
      async renew() { throw new Error("A varredura não deve esperar até a renovação"); },
      async readOutcome({ id }) { return outcomes.get(id); },
      async finish(claim, now) {
        const entry = rows.find(({ id }) => id === claim.id);
        assert.ok(entry);
        Object.assign(entry, getAuctionLotOutboxProgress(claim, now, outcomes.get(entry.id)));
      },
    },
    prepare(_, job) {
      prepared.push(job.id);
      outcomes.set(job.id, { status: "COMPLETED" });
    },
    send(_, job) { sent.push(job.id); },
  });
  const skip = async () => {};
  const modules: JobWorkerModules = {
    startWorker: (options) => new JobWorker(options),
    enqueueInitialScheduledNotificationScan: skip,
    enqueueInitialImpoundReconcileScan: skip,
    enqueueInitialChargingAccrueScan: skip,
    enqueueInitialImpoundNotifyDueScan: skip,
    enqueueInitialSubscriptionMeasureDaily: skip,
    enqueueInitialSubscriptionCloseStatements: skip,
    enqueueInitialBillingChannelJobs: skip,
    enqueueInitialCloudAllocationImportCatchUp: skip,
    enqueueInitialCommissionsReconcileScan: skip,
    createAuctionLotOutboxWorkerJobs: (queue) => createAuctionLotOutboxWorkerJobs(queue, () => consume(tenantId)),
  };
  return {
    redis, queue, rows, sent, prepared, outcomes,
    async start() {
      const { worker } = await startJobWorkerIfEnabled({
        jobsWorkerEnabled: true, coreSaasPersistence: "prisma", nationalNfseEnabled: false,
        startHeartbeat: false, modules, queue,
      });
      assert.ok(worker);
      t.after(() => worker.stop());
      return worker;
    },
    async advance(milliseconds: number) {
      t.mock.timers.tick(milliseconds);
      await setImmediate();
    },
  };
}

function tickId(dueAt: number): string {
  return `${AUCTION_LOT_OUTBOX_JOB}:${Math.floor(dueAt / MINUTE)}`;
}

test("T-L4-REARME · erro antes do aceite mantém a varredura e o sucessor recuperado progride", async (t) => {
  const h = harness(t);
  const worker = await h.start();
  const old = row("pendente-antigo");
  const unknown = row("envio-inconclusivo", "auction.lot_dispatch.send_requested");
  const unresolved = { status: "FAILED", errorCode: "lot_send_requires_review" } as const;
  h.outcomes.set(unknown.id, unresolved);
  h.rows.push(old, unknown);

  await h.advance(MINUTE);
  const dueAt = Date.now() + MINUTE;
  h.redis.failure = "before";
  assert.equal(await worker.processNextJob(), true);
  assert.equal(old.status, "COMPLETED");
  assert.equal(unknown.lastErrorCode, unresolved.errorCode);
  assert.deepEqual(h.outcomes.get(unknown.id), unresolved);
  assert.deepEqual(h.sent, []);
  assert.equal(h.redis.delayed.size, 0);

  const waiting = row("pendente-entre-ticks");
  h.rows.push(waiting);
  await h.advance(RETRY - 1);
  assert.equal(h.redis.delayed.size, 0);
  await h.advance(1);
  await h.advance(MINUTE - RETRY);
  assert.equal(await worker.processNextJob(), true, "o sucessor recuperado deve processar o pendente entre ticks");
  assert.deepEqual(h.prepared, [old.id, waiting.id]);
  assert.equal(waiting.status, "COMPLETED");
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.redis.submissions.slice(1), [tickId(dueAt), tickId(dueAt), tickId(dueAt + MINUTE)]);
  assert.deepEqual([...h.redis.delayed], [[tickId(dueAt + MINUTE), dueAt + MINUTE]]);
});

test("T-L4-REARME · confirmação perdida reutiliza a janela e conserva o vencimento", async (t) => {
  const h = harness(t);
  const worker = await h.start();
  await h.advance(MINUTE);
  const dueAt = Date.now() + MINUTE;
  h.redis.failure = "after";
  assert.equal(await worker.processNextJob(), true);
  assert.deepEqual([...h.redis.delayed], [[tickId(dueAt), dueAt]]);

  await h.advance(RETRY); // 12:02:03, já em outra janela em relação ao primeiro cálculo.
  assert.deepEqual(h.redis.submissions.slice(1), [tickId(dueAt), tickId(dueAt)]);
  assert.deepEqual([...h.redis.delayed], [[tickId(dueAt), dueAt]]);
  await h.advance(MINUTE - RETRY);
  assert.equal(await worker.processNextJob(), true);
  assert.equal(await worker.processNextJob(), false);
  assert.deepEqual([...h.redis.delayed], [[tickId(dueAt + MINUTE), dueAt + MINUTE]]);

  await h.queue.enqueue(AUCTION_LOT_OUTBOX_JOB, {}, { id: tickId(dueAt) });
  assert.equal(await worker.processNextJob(), false, "o recibo deve sobreviver à conclusão do tick");
});

test("T-L4-REARME · reinício com dois ciclos na mesma janela deixa um sucessor", async (t) => {
  const h = harness(t);
  const old = await h.queue.enqueue(AUCTION_LOT_OUTBOX_JOB, {});
  const second = await h.queue.enqueue(AUCTION_LOT_OUTBOX_JOB, {});
  assert.match(old.id, /^[0-9a-f-]{36}$/);
  assert.notEqual(old.id, second.id);
  const worker = await h.start();
  const dueAt = Date.now() + MINUTE;
  assert.equal(await worker.processNextJob(), true);
  worker.stop();

  await h.advance(1);
  const restarted = await h.start();
  assert.equal(await restarted.processNextJob(), true);
  assert.equal(await restarted.processNextJob(), false);
  assert.deepEqual(h.redis.submissions, Array(4).fill(tickId(dueAt)));
  assert.deepEqual([...h.redis.delayed], [[tickId(dueAt), dueAt]]);
});

test("T-L4-REARME · parar o worker cancela nova tentativa pendente", async (t) => {
  const h = harness(t);
  const worker = await h.start();
  await h.advance(MINUTE);
  h.redis.failure = "before";
  assert.equal(await worker.processNextJob(), true);
  h.redis.failure = "before";
  await h.advance(RETRY);
  assert.equal(h.redis.submissions.length, 3);
  worker.stop();
  await h.advance(MINUTE);
  assert.equal(h.redis.submissions.length, 3);
});
