import assert from "node:assert/strict";
import test from "node:test";

import {
  startJobWorkerIfEnabled,
  type JobWorkerModules,
} from "../src/infra/jobs/job-worker.bootstrap.js";
import { resetWorkerHealthSourceForTests } from "../src/infra/jobs/job.heartbeat.js";
import { JobQueue } from "../src/infra/jobs/job.queue.js";
import type { JobWorkerOptions } from "../src/infra/jobs/job.worker.js";
import { JOB_NAMES, type JobEnvelope } from "../src/infra/jobs/job.types.js";
import { RedisClient } from "../src/infra/redis/redis.client.js";
import {
  NATIONAL_NFSE_REFRESH_INTERVAL_MS,
  NATIONAL_NFSE_REFRESH_JOB_NAME,
  type NationalNfseRefreshPorts,
} from "../src/modules/fiscal/national-nfse-refresh.job.js";

// O registry compartilhado importa Prisma. A URL sintática permite instanciá-lo sem servidor.
process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
const { getDefaultJobRegistry } = await import("../src/infra/jobs/job.registry.js");
const { JobWorker } = await import("../src/infra/jobs/job.worker.js");

class RecordingRedis extends RedisClient {
  readonly jobs: JobEnvelope[] = [];
  readonly commands: string[] = [];

  override async command(command: string, ...args: readonly string[]) {
    this.commands.push(command);
    if (command === "SET") this.jobs.push(JSON.parse(args[1]!) as JobEnvelope);
    return null;
  }
}

function setup() {
  const redis = new RecordingRedis();
  const queue = new JobQueue({ redis });
  const starts: JobWorkerOptions[] = [];
  const calls: string[] = [];
  let available = true;
  const nationalNfseRefresh: Omit<NationalNfseRefreshPorts, "scheduleNextCycle"> = {
    channelEnabled: () => {
      calls.push("availability");
      return available;
    },
    listActiveOrganizations: async () => {
      calls.push("list");
      return ["org-fake"];
    },
    refreshNextDue: async (tenantId) => {
      calls.push(tenantId);
      return { outcome: "idle" };
    },
  };
  const skip = async () => {};
  const modules: JobWorkerModules = {
    startWorker: (options: JobWorkerOptions = {}) => {
      starts.push(options);
      return new JobWorker({ ...options, queue });
    },
    enqueueInitialScheduledNotificationScan: skip,
    enqueueInitialImpoundReconcileScan: skip,
    enqueueInitialChargingAccrueScan: skip,
    enqueueInitialImpoundNotifyDueScan: skip,
    enqueueInitialSubscriptionMeasureDaily: skip,
    enqueueInitialSubscriptionCloseStatements: skip,
    enqueueInitialBillingChannelJobs: skip,
    enqueueInitialCloudAllocationImportCatchUp: skip,
    enqueueInitialCommissionsReconcileScan: skip,
  };
  return {
    options: {
      jobsWorkerEnabled: true,
      coreSaasPersistence: "prisma",
      nationalNfseEnabled: true,
      nationalNfseRefresh,
      queue,
      modules,
      startHeartbeat: false,
    },
    calls,
    starts,
    redis,
    closeChannel: () => { available = false; },
  };
}

test.afterEach(resetWorkerHealthSourceForTests);

for (const { name, overrides, started } of [
  { name: "canal OFF", overrides: { nationalNfseEnabled: false }, started: true },
  { name: "memória", overrides: { coreSaasPersistence: "memory" }, started: false },
  { name: "worker desligado", overrides: { jobsWorkerEnabled: false }, started: false },
  { name: "sem dependência de consulta", overrides: { nationalNfseRefresh: undefined }, started: true },
]) {
  test(`T-NAC-05 · ${name} não registra nem enfileira consulta`, async () => {
    const { options, starts, redis, calls } = setup();
    const result = await startJobWorkerIfEnabled({ ...options, ...overrides });

    assert.equal(result.started, started);
    assert.equal(starts.length, Number(started));
    assert.equal((starts[0]?.registry ?? getDefaultJobRegistry()).get(NATIONAL_NFSE_REFRESH_JOB_NAME), undefined);
    assert.deepEqual(redis.commands, []);
    assert.deepEqual(calls, []);
  });
}

test("T-NAC-05 · consulta indisponível não registra nem enfileira o ciclo", async () => {
  const { options, starts, redis, calls, closeChannel } = setup();
  closeChannel();

  const result = await startJobWorkerIfEnabled(options);

  assert.equal(result.started, true);
  assert.equal((starts[0]?.registry ?? getDefaultJobRegistry()).get(NATIONAL_NFSE_REFRESH_JOB_NAME), undefined);
  assert.deepEqual(redis.commands, []);
  assert.deepEqual(calls, ["availability"]);
});

test("T-NAC-05 · ON registra no worker, enfileira o primeiro tick e executa o ciclo injetado", async () => {
  const { options, starts, redis, calls, closeChannel } = setup();
  const name = NATIONAL_NFSE_REFRESH_JOB_NAME;
  const defaultRegistry = getDefaultJobRegistry();
  assert.equal(defaultRegistry.get(name), undefined);

  const result = await startJobWorkerIfEnabled(options);

  assert.equal(result.started, true);
  assert.equal(starts[0]?.queue, options.queue);
  const handler = starts[0]?.registry?.get(name);
  assert.ok(handler, "o registry passado ao worker deve conter o handler de consulta");
  assert.ok(JOB_NAMES.includes(name));
  assert.equal(defaultRegistry.get(name), undefined);
  assert.deepEqual(calls, ["availability"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH"]);
  const firstTick = redis.jobs[0]!;
  assert.equal(firstTick.name, name);
  assert.deepEqual(firstTick.payload, {});
  assert.equal(firstTick.status, "queued");

  await handler(firstTick.payload, firstTick);

  assert.deepEqual(calls, ["availability", "availability", "list", "org-fake"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "ZADD"]);
  const nextTick = redis.jobs[1]!;
  assert.equal(nextTick.name, name);
  assert.equal(Date.parse(nextTick.runAfter) - Date.parse(nextTick.createdAt), NATIONAL_NFSE_REFRESH_INTERVAL_MS);

  closeChannel();
  await handler(nextTick.payload, nextTick);
  assert.deepEqual(calls, ["availability", "availability", "list", "org-fake", "availability"]);
  assert.equal(redis.jobs.length, 2);
});
