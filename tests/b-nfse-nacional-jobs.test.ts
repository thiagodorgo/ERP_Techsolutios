import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { env } from "../src/config/env.js";
import { NfseDispatchClosedError } from "../src/modules/fiscal/nfse-issuer.port.js";

import {
  startJobWorkerIfEnabled,
  type JobWorkerModules,
} from "../src/infra/jobs/job-worker.bootstrap.js";
import { resetWorkerHealthSourceForTests } from "../src/infra/jobs/job.heartbeat.js";
import { JobQueue } from "../src/infra/jobs/job.queue.js";
import type { JobWorkerOptions } from "../src/infra/jobs/job.worker.js";
import { NATIONAL_NFSE_DISPATCH_JOB_NAME } from "../src/modules/fiscal/national-nfse-dispatch.job.js";
import { JOB_NAMES, type JobEnvelope } from "../src/infra/jobs/job.types.js";
import { RedisClient } from "../src/infra/redis/redis.client.js";
import { InMemoryCteCancelRepository } from "../src/modules/fiscal/cte-cancel.repository.js";
import { CteCancellationService } from "../src/modules/fiscal/cte-cancel.service.js";
import { ClosedCTeIssuer } from "../src/modules/fiscal/cte-issuer.port.js";
import {
  NATIONAL_NFSE_CANCEL_INTERVAL_MS,
  NATIONAL_NFSE_CANCEL_JOB_NAME,
  type NationalNfseCancelPorts,
} from "../src/modules/fiscal/national-nfse-cancel.job.js";
import {
  NATIONAL_NFSE_REFRESH_INTERVAL_MS,
  NATIONAL_NFSE_REFRESH_JOB_NAME,
  type NationalNfseRefreshPorts,
} from "../src/modules/fiscal/national-nfse-refresh.job.js";

// O registry compartilhado importa Prisma. A URL sintática permite instanciá-lo sem servidor.
process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:1/unused";
const { getDefaultJobRegistry, JobRegistry } = await import("../src/infra/jobs/job.registry.js");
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
      return new JobWorker({
        ...options,
        queue,
        logger: { info() {}, warn() {}, error() {} },
      });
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
      nationalNfseCancel: null,
      resolveFiscalDocumentService: async () => ({ resolveStalledCteCancel: async () => ({ processed: 0, pending: 0 }) }),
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

test("T-NAC-05 · o bootstrap compartilha o serviço fiscal só com canal apto", async (t) => {
  let available = false;
  let resolutions = 0;
  const issuerCalls: string[] = [];
  const channel = {
    channelEnabled: () => available,
    listActiveOrganizations: async () => {
      issuerCalls.push("organizações");
      return ["organização-dublê"];
    },
    issuer: {
      resolveDps: async () => {
        issuerCalls.push("emissão");
        return undefined;
      },
      resolveAction: async () => {
        issuerCalls.push("ação");
        return undefined;
      },
    },
    municipalityEvidence: {
      requiredParameterNames: ["issRate"],
      port: { lookup: async () => null },
    },
  };
  async function bootstrap(overrides = {}) {
    const harness = setup();
    const options = {
      ...harness.options,
      nationalNfseRefresh: undefined,
      nationalNfseCancel: undefined,
      resolveNationalNfseChannel: async () => {
        resolutions += 1;
        return channel;
      },
      ...overrides,
    };
    const worker = await startJobWorkerIfEnabled(options);
    return { ...harness, worker };
  }

  assert.deepEqual((await bootstrap({ nationalNfseEnabled: false })).redis.jobs, []);
  assert.deepEqual((await bootstrap({ jobsWorkerEnabled: false })).redis.jobs, []);
  assert.deepEqual((await bootstrap({ coreSaasPersistence: "memory" })).redis.jobs, []);
  assert.equal(resolutions, 0);

  const closed = await bootstrap();
  assert.deepEqual(closed.redis.jobs, []);
  assert.equal(closed.worker.fiscalDocumentService, undefined);
  assert.equal(closed.starts[0]?.registry?.get(NATIONAL_NFSE_CANCEL_JOB_NAME), undefined);
  assert.equal(resolutions, 1);

  available = true;
  const open = await bootstrap();
  const service = open.worker.fiscalDocumentService;
  assert.ok(service, "o serviço nacional também precisa chegar às rotas fiscais");
  const reconciliations: string[] = [];
  t.mock.method(service, "refreshNextDue", async (tenantId: string, selection?: { providerCode?: string }) => {
    reconciliations.push(`${tenantId}:${selection?.providerCode}`);
    return { outcome: "idle" };
  });
  assert.deepEqual(open.redis.jobs.map((job) => job.name), [
    NATIONAL_NFSE_REFRESH_JOB_NAME, NATIONAL_NFSE_DISPATCH_JOB_NAME, NATIONAL_NFSE_CANCEL_JOB_NAME,
  ]);
  assert.equal(resolutions, 2);
  assert.deepEqual(issuerCalls, []);
  const refresh = open.redis.jobs.find((job) => job.name === NATIONAL_NFSE_REFRESH_JOB_NAME);
  assert.ok(refresh);
  const handler = open.starts[0]?.registry?.get(refresh.name);
  assert.ok(handler);
  await handler(refresh.payload, refresh);
  assert.deepEqual(reconciliations, ["organização-dublê:NATIONAL"]);
  assert.deepEqual(issuerCalls, ["organizações"]);
  const scheduled = open.redis.jobs.length;
  available = false;
  for (const job of [...open.redis.jobs]) {
    const handler = open.starts[0]?.registry?.get(job.name);
    assert.ok(handler);
    await handler(job.payload, job);
  }
  assert.deepEqual(issuerCalls, ["organizações"]);
  assert.equal(open.redis.jobs.length, scheduled, "nenhum ciclo é enfileirado depois de fechar o canal");
});

test("T-NAC-05 · runtime nacional aplica o recorte nos quatro caminhos e fecha sem canal", async () => {
  const { options, starts, redis } = setup();
  const calls: string[] = [];
  let available = false;
  const jobOptions = {
    ...options,
    nationalNfseRefresh: undefined,
    nationalNfseCancel: undefined,
    nationalNfseRuntime: {
      channelEnabled: () => available,
      listActiveOrganizations: async () => ["org-fake"],
      fiscalDocuments: {
        refreshNextDue: operation("consulta"),
        dispatchNextPending: operation("despacho"),
        resolveStalledDispatch: operation("recuperação"),
        resolveStalledCancel: operation("cancelamento"),
      },
    },
  };

  function operation(label: string) {
    return async (tenantId: string, selection?: { providerCode?: "NATIONAL"; assertChannelOpen?: () => Promise<void> }) => {
      assert.equal(tenantId, "org-fake");
      assert.equal(typeof selection?.assertChannelOpen, "function");
      assert.deepEqual(selection, { providerCode: "NATIONAL", assertChannelOpen: selection?.assertChannelOpen });
      calls.push(label);
      return { outcome: "idle" as const };
    };
  }

  await startJobWorkerIfEnabled(jobOptions);
  assert.deepEqual(redis.jobs, []);
  available = true;
  await startJobWorkerIfEnabled({ ...jobOptions, nationalNfseEnabled: false });
  assert.deepEqual(redis.jobs, []);
  await startJobWorkerIfEnabled(jobOptions);
  const ticks = [...redis.jobs];
  assert.deepEqual(ticks.map(({ name }) => name).sort(), [
    "fiscal.nfse-cancel", "fiscal.nfse-dispatch", "fiscal.nfse-refresh",
  ]);
  for (const tick of ticks) {
    const handler = starts.at(-1)?.registry?.get(tick.name);
    assert.ok(handler);
    await handler(tick.payload, tick);
  }
  assert.deepEqual(calls.sort(), ["cancelamento", "consulta", "despacho", "recuperação"]);
});

for (const routine of ["despacho", "recuperação", "reconciliação"] as const) {
  test(`T-J1-NAC-5 · ${routine} para quando o canal fecha durante o tick`, async () => {
    const { options, starts, redis } = setup();
    const providerCalls: string[] = [];
    let available = true;
    const close = () => { available = false; };
    const record = (operation: string) => providerCalls.push(`${operation}:${available ? "ON" : "OFF"}`);

    await startJobWorkerIfEnabled({
      ...options,
      nationalNfseRefresh: undefined,
      nationalNfseCancel: undefined,
      nationalNfseRuntime: {
        channelEnabled: async () => available,
        listActiveOrganizations: async () => ["org-fake"],
        fiscalDocuments: {
          refreshNextDue: async () => ({ outcome: "idle" }),
          dispatchNextPending: async () => {
            record("despacho");
            if (routine === "recuperação") close();
            return { outcome: "idle" };
          },
          resolveStalledDispatch: async () => {
            record("recuperação");
            if (routine === "despacho") close();
            return { outcome: available ? "resolved-by-lookup" : "idle" };
          },
          resolveStalledCancel: async () => {
            record("reconciliação");
            if (!available) return { outcome: "idle" };
            close();
            return { outcome: "pending" };
          },
        },
      },
    });

    const name = routine === "reconciliação" ? NATIONAL_NFSE_CANCEL_JOB_NAME : "fiscal.nfse-dispatch";
    const initialTicks = [...redis.jobs];
    const tick = initialTicks.find((job) => job.name === name);
    const handler = starts[0]?.registry?.get(name);
    assert.ok(tick);
    assert.ok(handler);
    await handler(tick.payload, tick);
    const expectedCalls = {
      despacho: ["recuperação:ON"],
      recuperação: ["recuperação:ON", "despacho:ON"],
      reconciliação: ["reconciliação:ON"],
    };
    assert.deepEqual(providerCalls, expectedCalls[routine]);
    assert.deepEqual(redis.jobs, initialTicks);
  });
}

test("T-J1-NAC-5 · falha ao consultar o canal fecha a autorização de envio", async () => {
  const { options, starts, redis } = setup();
  const calls: string[] = [];
  let available = true;
  let failed = false;
  await startJobWorkerIfEnabled({
    ...options,
    nationalNfseRefresh: undefined,
    nationalNfseCancel: undefined,
    nationalNfseRuntime: {
      channelEnabled: async () => {
        if (failed) throw new Error("capacidade indisponível");
        return available;
      },
      listActiveOrganizations: async () => ["org-fake"],
      fiscalDocuments: {
        refreshNextDue: async () => ({ outcome: "idle" }),
        resolveStalledDispatch: async () => ({ outcome: "idle" }),
        resolveStalledCancel: async () => ({ outcome: "idle" }),
        dispatchNextPending: async (_tenantId, selection) => {
          assert.ok(selection?.assertChannelOpen);
          failed = true;
          await assert.rejects(selection.assertChannelOpen(), NfseDispatchClosedError);
          calls.push("sem envio");
          available = false;
          return { outcome: "closed" };
        },
      },
    },
  });
  const ticks = [...redis.jobs];
  const tick = ticks.find((job) => job.name === "fiscal.nfse-dispatch");
  const handler = starts[0]?.registry?.get("fiscal.nfse-dispatch");
  assert.ok(tick);
  assert.ok(handler);
  await assert.doesNotReject(handler(tick.payload, tick));
  assert.deepEqual(calls, ["sem envio"]);
  assert.deepEqual(redis.jobs, ticks);
});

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
  assert.deepEqual(calls, ["availability", "availability"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH"]);
  const firstTick = redis.jobs[0]!;
  assert.equal(firstTick.name, name);
  assert.deepEqual(firstTick.payload, {});
  assert.equal(firstTick.status, "queued");

  await handler(firstTick.payload, firstTick);

  assert.deepEqual(calls, ["availability", "availability", "availability", "list", "availability", "availability", "org-fake", "availability"]);
  assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "ZADD"]);
  const nextTick = redis.jobs[1]!;
  assert.equal(nextTick.name, name);
  assert.equal(Date.parse(nextTick.runAfter) - Date.parse(nextTick.createdAt), NATIONAL_NFSE_REFRESH_INTERVAL_MS);

  closeChannel();
  await handler(nextTick.payload, nextTick);
  assert.deepEqual(calls, ["availability", "availability", "availability", "list", "availability", "availability", "org-fake", "availability", "availability"]);
  assert.equal(redis.jobs.length, 2);
});

function setupCancel() {
  const harness = setup();
  const calls: string[] = [];
  const nationalNfseCancel: Omit<NationalNfseCancelPorts, "scheduleNextCycle"> = {
    channelEnabled: () => {
      calls.push("availability");
      return true;
    },
    listActiveOrganizations: async () => {
      calls.push("list");
      return ["org-fake"];
    },
    reconcileNextNationalCancel: async (tenantId) => {
      calls.push(tenantId);
      return { outcome: "idle" };
    },
  };
  return {
    ...harness,
    calls,
    options: { ...harness.options, nationalNfseRefresh: undefined, nationalNfseCancel },
  };
}

for (const { label, overrides, availabilityCalls } of [
  { label: "OFF", overrides: { nationalNfseEnabled: false }, availabilityCalls: [] },
  { label: "memória", overrides: { coreSaasPersistence: "memory" }, availabilityCalls: [] },
  { label: "worker desligado", overrides: { jobsWorkerEnabled: false }, availabilityCalls: [] },
  { label: "sem porta", overrides: { nationalNfseCancel: null }, availabilityCalls: [] },
  { label: "inapto", overrides: {}, availabilityCalls: ["availability"] },
]) {
  test(`T-NAC-05 · cancelamento ${label} não registra, enumera nem enfileira`, async (t) => {
    const { options, starts, redis, calls } = setupCancel();
    if (label === "inapto") {
      const check = options.nationalNfseCancel.channelEnabled;
      t.mock.method(options.nationalNfseCancel, "channelEnabled", () => {
        check();
        return false;
      });
    }

    await startJobWorkerIfEnabled({ ...options, ...overrides });

    const registry = starts[0]?.registry ?? getDefaultJobRegistry();
    assert.equal(registry.get(NATIONAL_NFSE_CANCEL_JOB_NAME), undefined);
    assert.deepEqual(calls, availabilityCalls);
    assert.deepEqual(redis.commands, []);
  });
}

for (const scenario of ["sucesso", "falha de enumeração", "controle sem registro"]) {
  test(`T-NAC-05 · primeiro tick de cancelamento no worker: ${scenario}`, async (t) => {
    const { options, starts, redis, calls } = setupCancel();
    const name = NATIONAL_NFSE_CANCEL_JOB_NAME;
    if (scenario === "falha de enumeração") {
      t.mock.method(options.nationalNfseCancel, "listActiveOrganizations", async () => {
        calls.push("list");
        throw new Error("enumeração indisponível");
      });
    }
    if (scenario === "controle sem registro") {
      const register = JobRegistry.prototype.register;
      type Registry = InstanceType<typeof JobRegistry>;
      t.mock.method(JobRegistry.prototype, "register", function (
        this: Registry,
        ...args: Parameters<Registry["register"]>
      ) {
        if (args[0] !== name) register.call(this, ...args);
      });
    }

    const { worker } = await startJobWorkerIfEnabled(options);
    assert.ok(worker);
    assert.equal(starts[0]?.queue, options.queue);
    assert.deepEqual(redis.commands, ["SET", "RPUSH"], "o boot deve enfileirar o primeiro tick de cancelamento");
    const [firstTick] = redis.jobs;
    assert.ok(firstTick);
    assert.equal(firstTick.name, name);
    assert.deepEqual(firstTick.payload, {});
    assert.equal(firstTick.status, "queued");
    assert.equal(firstTick.runAfter, firstTick.createdAt);
    assert.equal(firstTick.maxAttempts, 1);
    assert.ok(JOB_NAMES.includes(name));
    assert.equal(getDefaultJobRegistry().get(name), undefined);
    assert.deepEqual(calls, ["availability", "availability"]);

    t.mock.method(options.queue, "dequeue", async () => firstTick);

    assert.equal(await worker.processNextJob(), true);

    if (scenario === "controle sem registro") {
      assert.deepEqual(calls, ["availability", "availability"]);
      assert.equal(redis.jobs.length, 2);
      assert.equal(redis.jobs[1]?.id, firstTick.id);
      assert.equal(redis.jobs[1]?.status, "failed");
      assert.equal(redis.jobs[1]?.lastError, `No handler registered for job ${name}.`);
      assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "RPUSH"]);
      return;
    }

    const cycleCalls = ["availability", "availability", "availability", "list"];
    if (scenario === "sucesso") cycleCalls.push("availability", "org-fake");
    assert.deepEqual(calls, [...cycleCalls, "availability"], "o primeiro tick deve chegar ao handler");
    const nextTick = redis.jobs.find((job) => job.id !== firstTick.id);
    assert.ok(nextTick);
    assert.equal(nextTick.name, name);
    assert.equal(nextTick.maxAttempts, 1);
    assert.equal(Date.parse(nextTick.runAfter) - Date.parse(nextTick.createdAt), NATIONAL_NFSE_CANCEL_INTERVAL_MS);
    if (scenario === "falha de enumeração") {
      assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "ZADD", "SET", "RPUSH"]);
      assert.equal(redis.jobs[2]?.id, firstTick.id);
      assert.equal(redis.jobs[2]?.status, "failed");
    } else {
      assert.deepEqual(redis.commands, ["SET", "RPUSH", "SET", "ZADD", "DEL"]);
    }
  });
}


test("T04B-05 job de cancelamento resolve CT-e incerto sem replay HTTP", async (t) => {
  const { options, redis } = setupCancel();
  const tenantId = "org-fake";
  const documentId = randomUUID();
  const repository = new InMemoryCteCancelRepository();
  repository.seed({
    id: documentId,
    tenant_id: tenantId,
    process_id: randomUUID(),
    yard_id: randomUUID(),
    status: "CONFIRMED",
    number: 7,
    issuer_document: "00000000000000",
    environment: "TEST",
    access_key: "synthetic-test-access-key",
    cancelled_at: null,
  });
  const calls: string[] = [];
  const cancellation = new CteCancellationService(repository, Object.assign(new ClosedCTeIssuer(), {
    async cancel() {
      calls.push("send");
      return { kind: "unknown" } as const;
    },
    async lookupCancel() {
      calls.push("lookup");
      return { kind: "accepted" } as const;
    },
  }));
  const result = await cancellation.cancel({
    tenant_id: tenantId, document_id: documentId, actor_id: randomUUID(),
    reason: "Documento emitido em duplicidade", client_action_id: randomUUID(),
  });
  assert.equal(result.cancelPending, true);
  const afterLease = new Date(Date.now() + 31_000);

  const workerOptions = {
    ...options,
    resolveFiscalDocumentService: async () => ({
      resolveStalledCteCancel: (id: string, _now?: Date, limit?: number) => {
        assert.equal(limit, 1);
        return cancellation.reconcile(id, afterLease, limit);
      },
    }),
  };
  const { worker } = await startJobWorkerIfEnabled(workerOptions);
  assert.ok(worker);
  const [tick] = redis.jobs;
  assert.ok(tick);
  assert.equal(tick.name, NATIONAL_NFSE_CANCEL_JOB_NAME);
  t.mock.method(options.queue, "dequeue", async () => tick);

  assert.equal(await worker.processNextJob(), true);
  assert.equal((await repository.findById(tenantId, documentId))?.status, "CANCELLED");
  assert.deepEqual(calls, ["send", "lookup"]);
  const nextTick = redis.jobs.find((job) => job.id !== tick.id);
  assert.ok(nextTick);
  assert.equal(nextTick.name, tick.name);
  assert.equal(nextTick.status, "retrying");
  assert.equal(Date.parse(nextTick.runAfter) - Date.parse(nextTick.createdAt), NATIONAL_NFSE_CANCEL_INTERVAL_MS);
});

const bootFiscalJobNames = [
  NATIONAL_NFSE_CANCEL_JOB_NAME,
  "fiscal.nfse-dispatch",
  NATIONAL_NFSE_REFRESH_JOB_NAME,
] as const;

for (const enabled of [false, true]) {
  for (const hasRuntime of [false, true]) {
    test(`G1 · boot fiscal com flag ${enabled} e runtime ${hasRuntime}`, async (t) => {
      const { options, starts, redis } = setup();
      const previous = {
        JOBS_WORKER_ENABLED: env.JOBS_WORKER_ENABLED,
        CORE_SAAS_PERSISTENCE: env.CORE_SAAS_PERSISTENCE,
        NFSE_NATIONAL_ENABLED: env.NFSE_NATIONAL_ENABLED,
      };
      t.after(() => { Object.assign(env, previous); });
      Object.assign(env, {
        JOBS_WORKER_ENABLED: true,
        CORE_SAAS_PERSISTENCE: "prisma",
        NFSE_NATIONAL_ENABLED: enabled,
      });
      const idle = async () => ({ outcome: "idle" as const });

      const result = await startJobWorkerIfEnabled({
        modules: options.modules,
        queue: options.queue,
        startHeartbeat: false,
        ...(hasRuntime && {
          nationalNfseRuntime: {
            channelEnabled: () => true,
            listActiveOrganizations: async () => [],
            fiscalDocuments: {
              refreshNextDue: idle,
              dispatchNextPending: idle,
              resolveStalledDispatch: idle,
              resolveStalledCancel: idle,
            },
          },
        }),
      });

      assert.equal(result.started, true);
      const expected = enabled && hasRuntime ? bootFiscalJobNames : [];
      assert.deepEqual(redis.jobs.map(({ name }) => name).sort(), expected);
      const registry = starts[0]?.registry ?? getDefaultJobRegistry();
      assert.deepEqual(bootFiscalJobNames.filter((name) => registry.get(name)), expected);
    });
  }
}

for (const closeAt of ["outros scans", "primeiro tick"] as const) {
  test(`G1 · canal fecha durante ${closeAt} e o boot deixa de enfileirar jobs fiscais`, async (t) => {
    const { options, starts, redis } = setup();
    const idle = async () => ({ outcome: "idle" as const });
    let channelOpen = true;
    if (closeAt === "primeiro tick") {
      const record = redis.command.bind(redis);
      t.mock.method(redis, "command", async (command: string, ...args: readonly string[]) => {
        const result = await record(command, ...args);
        if (redis.jobs.length > 0) channelOpen = false;
        return result;
      });
    }

    const result = await startJobWorkerIfEnabled({
      ...options,
      nationalNfseRefresh: undefined,
      nationalNfseCancel: undefined,
      nationalNfseRuntime: {
        channelEnabled: () => channelOpen,
        listActiveOrganizations: async () => [],
        fiscalDocuments: {
          refreshNextDue: idle,
          dispatchNextPending: idle,
          resolveStalledDispatch: idle,
          resolveStalledCancel: idle,
        },
      },
      modules: {
        ...options.modules,
        async enqueueInitialScheduledNotificationScan() {
          if (closeAt === "outros scans") channelOpen = false;
        },
      },
    });

    assert.equal(result.started, true);
    const registry = starts[0]?.registry;
    assert.deepEqual(bootFiscalJobNames.filter((name) => registry?.get(name)), bootFiscalJobNames);
    assert.deepEqual(redis.jobs.map(({ name }) => name), closeAt === "outros scans" ? [] : [NATIONAL_NFSE_REFRESH_JOB_NAME]);
  });
}
