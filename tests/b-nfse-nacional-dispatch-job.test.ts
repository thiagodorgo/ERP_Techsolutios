import assert from "node:assert/strict";
import test from "node:test";

import { startJobWorkerIfEnabled, type JobWorkerModules } from "../src/infra/jobs/job-worker.bootstrap.js";
import { resetWorkerHealthSourceForTests } from "../src/infra/jobs/job.heartbeat.js";
import { JobQueue } from "../src/infra/jobs/job.queue.js";
import { JOB_NAMES, type JobEnvelope } from "../src/infra/jobs/job.types.js";
import type { JobWorkerOptions } from "../src/infra/jobs/job.worker.js";
import { RedisClient } from "../src/infra/redis/redis.client.js";
import type { NfseDispatchRunResult } from "../src/modules/fiscal/nfse-dispatch.jobs.js";

const jobName = "fiscal.nfse-dispatch";
const refreshJobName = "fiscal.nfse-refresh";
const cycleLimit = 50;
const intervalMs = 60_000;

// Os imports do registry instanciam o cliente, sem abrir conexão neste teste.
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
  const service = {
    available: true,
    list: async (): Promise<readonly string[]> => ["org-empty", "org-ready"],
    dispatch: async (tenantId: string): Promise<NfseDispatchRunResult> =>
      tenantId === "org-empty" ? { outcome: "idle" } : { outcome: "accepted" },
    recover: async (tenantId: string): Promise<NfseDispatchRunResult> =>
      tenantId === "org-empty" ? { outcome: "idle" } : { outcome: "resolved-by-lookup" },
  };
  const nationalNfseDispatch = {
    channelEnabled: async () => { calls.push("availability"); return service.available; },
    listActiveOrganizations: async () => { calls.push("list"); return service.list(); },
    dispatchNextPendingNationalNfse: async (tenantId: string) => {
      calls.push(`dispatch:${tenantId}`);
      return service.dispatch(tenantId);
    },
    resolveStalledNationalNfseDispatch: async (tenantId: string) => {
      calls.push(`recover:${tenantId}`);
      return service.recover(tenantId);
    },
  };
  const skip = async () => {};
  const modules: JobWorkerModules = {
    startWorker: (options = {}) => {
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
      nationalNfseCancel: null,
      nationalNfseDispatch,
      queue,
      modules,
      startHeartbeat: false,
    },
    calls,
    starts,
    redis,
    service,
  };
}

test.afterEach(resetWorkerHealthSourceForTests);

for (const { name, overrides, started } of [
  { name: "canal OFF", overrides: { nationalNfseEnabled: false }, started: true },
  { name: "memória", overrides: { coreSaasPersistence: "memory" }, started: false },
  { name: "worker OFF", overrides: { jobsWorkerEnabled: false }, started: false },
  { name: "sem porta de despacho", overrides: { nationalNfseDispatch: undefined }, started: true },
]) {
  test(`T-NAC-05 · ${name} mantém o despacho fechado`, async () => {
    const { options, starts, redis, calls } = setup();
    const result = await startJobWorkerIfEnabled({ ...options, ...overrides });

    assert.equal(result.started, started);
    assert.equal(starts.length, Number(started));
    assert.equal((starts[0]?.registry ?? getDefaultJobRegistry()).get(jobName), undefined);
    assert.deepEqual(calls, []);
    assert.deepEqual(redis.commands, []);
  });
}

test("T-NAC-05 · porta nacional indisponível não registra, lê ou enfileira despacho", async () => {
  const { options, starts, redis, calls, service } = setup();
  service.available = false;
  const result = await startJobWorkerIfEnabled(options);

  assert.equal(result.started, true);
  assert.equal((starts[0]?.registry ?? getDefaultJobRegistry()).get(jobName), undefined);
  assert.deepEqual(calls, ["availability"]);
  assert.deepEqual(redis.commands, []);
});

test("T-NAC-05 · ON agenda um tick e alterna recuperação e despacho sob um limite compartilhado", async () => {
  const { options, starts, redis, calls } = setup();
  await startJobWorkerIfEnabled(options);
  const handler = starts[0]?.registry?.get(jobName);

  assert.ok(handler, "o registry passado ao worker deve conter o handler de despacho");
  assert.ok(JOB_NAMES.includes(jobName), "nome de despacho ausente em JOB_NAMES");
  assert.equal(getDefaultJobRegistry().get(jobName), undefined);
  assert.equal(starts[0]?.queue, options.queue);
  assert.deepEqual(calls, ["availability", "availability"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH"]);
  const initial = redis.jobs[0]!;
  assert.deepEqual([initial.name, initial.payload, initial.status], [jobName, {}, "queued"]);

  await handler(initial.payload, initial);

  assert.deepEqual(calls.slice(0, 3), ["availability", "availability", "availability"]);
  assert.equal(calls.at(-1), "availability");
  const work = calls.slice(3, -1);
  assert.deepEqual(work.slice(0, 5), ["list", "availability", "recover:org-empty", "availability", "dispatch:org-empty"]);
  assert.deepEqual(work.slice(5), Array.from({ length: cycleLimit / 2 }, () => [
    "availability", "recover:org-ready", "availability", "dispatch:org-ready",
  ]).flat());
  assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "ZADD"]);
  const next = redis.jobs[1]!;
  assert.equal(next.name, jobName);
  assert.equal(Date.parse(next.runAfter) - Date.parse(next.createdAt), intervalMs);
});

test("T-NAC-05 · uma fila vazia deixa a outra drenar até o primeiro idle", async () => {
  const { options, starts, redis, calls, service } = setup();
  let recovered = false;
  service.list = async () => ["org-ready"];
  service.dispatch = async () => ({ outcome: "idle" });
  service.recover = async () => {
    if (recovered) return { outcome: "idle" };
    recovered = true;
    return { outcome: "resolved-by-lookup" };
  };
  await startJobWorkerIfEnabled(options);
  const handler = starts[0]?.registry?.get(jobName);
  assert.ok(handler, "handler de despacho ausente no registry do worker");

  const initial = redis.jobs[0]!;
  await handler(initial.payload, initial);

  assert.deepEqual(calls.slice(3), ["list", "availability", "recover:org-ready", "availability", "dispatch:org-ready", "availability", "recover:org-ready", "availability"]);
  assert.equal(redis.jobs.length, 2);
});

test("T-NAC-05 · falha unitária preserva a outra fila e agenda o próximo tick", async () => {
  const { options, starts, redis, calls, service } = setup();
  service.recover = async () => { throw new Error("lookup_failed"); };
  service.dispatch = async () => ({ outcome: "idle" });
  service.list = async () => ["org-ready"];
  await startJobWorkerIfEnabled(options);
  const handler = starts[0]?.registry?.get(jobName);
  assert.ok(handler, "handler de despacho ausente no registry do worker");

  const initial = redis.jobs[0]!;
  await assert.rejects(async () => handler(initial.payload, initial), /nfse_dispatch_cycle_failed/);

  assert.deepEqual(calls.slice(3), ["list", "availability", "recover:org-ready", "availability", "dispatch:org-ready", "availability"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "ZADD"]);
  assert.equal(redis.jobs[0]!.maxAttempts, 1, "o worker não deve criar uma segunda cadeia ao repetir o tick falho");
  assert.equal(Date.parse(redis.jobs[1]!.runAfter) - Date.parse(redis.jobs[1]!.createdAt), intervalMs);
});

test("T-NAC-05 · falha na leitura das organizações ainda agenda o próximo tick", async () => {
  const { options, starts, redis, calls, service } = setup();
  service.list = async () => { throw new Error("list_failed"); };
  await startJobWorkerIfEnabled(options);
  const handler = starts[0]?.registry?.get(jobName);
  assert.ok(handler, "handler de despacho ausente no registry do worker");

  const initial = redis.jobs[0]!;
  await assert.rejects(async () => handler(initial.payload, initial), /list_failed/);

  assert.deepEqual(calls.slice(3), ["list", "availability"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "ZADD"]);
});

test("T-NAC-05 · tick já enfileirado é inerte se a porta ficar indisponível", async () => {
  const { options, starts, redis, calls, service } = setup();
  await startJobWorkerIfEnabled(options);
  const handler = starts[0]?.registry?.get(jobName);
  assert.ok(handler, "handler de despacho ausente no registry do worker");
  service.available = false;

  const initial = redis.jobs[0]!;
  await handler(initial.payload, initial);

  assert.deepEqual(calls, ["availability", "availability", "availability"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH"]);
});

test("T-NAC-05 · fechamento da porta durante o ciclo impede seu reenfileiramento", async () => {
  const { options, starts, redis, service } = setup();
  service.list = async () => {
    service.available = false;
    return [];
  };
  await startJobWorkerIfEnabled(options);
  const handler = starts[0]?.registry?.get(jobName);
  assert.ok(handler, "handler de despacho ausente no registry do worker");

  const initial = redis.jobs[0]!;
  await handler(initial.payload, initial);

  assert.deepEqual(redis.commands, ["SET", "RPUSH"]);
});

test("T-NAC-05 · refresh e despacho mantêm handlers e ticks iniciais independentes", async () => {
  const { options, starts, redis } = setup();
  await startJobWorkerIfEnabled({
    ...options,
    nationalNfseRefresh: {
      channelEnabled: () => true,
      listActiveOrganizations: async () => [],
      refreshNextDue: async () => ({ outcome: "idle" }),
    },
  });

  const registry = starts[0]?.registry;
  assert.ok(registry?.get(refreshJobName), "handler de consulta ausente no registry do worker");
  assert.ok(registry?.get(jobName), "handler de despacho ausente no registry do worker");
  assert.deepEqual(redis.jobs.map(({ name }) => name).sort(), [jobName, refreshJobName]);
});
