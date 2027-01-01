import { env } from "../../config/env.js";
import { getRedisClient } from "../redis/redis.client.js";
import {
  WorkerHeartbeatWriter,
  publishWorkerHealthSource,
  type HeartbeatRedis,
} from "./job.heartbeat.js";
import { NfseDispatchClosedError } from "../../modules/fiscal/nfse-issuer.port.js";
import type { NationalNfseDispatchPorts } from "../../modules/fiscal/national-nfse-dispatch.job.js";
import type { NationalNfseRefreshPorts } from "../../modules/fiscal/national-nfse-refresh.job.js";
import type { NationalNfseCancelPorts } from "../../modules/fiscal/national-nfse-cancel.job.js";
import type { FiscalDocumentService } from "../../modules/fiscal/fiscal-document.service.js";
import type { NationalMunicipalityEvidence } from "../../modules/fiscal/fiscal-nfse-issue.js";
import type { NationalNfseChannelResolver } from "../../modules/fiscal/providers/national/national-nfse.issuer.js";
import type { JobQueue } from "./job.queue.js";
import type { JobWorker, JobWorkerOptions } from "./job.worker.js";

/**
 * Ω4C PR-04 (D-Ω4C-NOTIF-SCHEDULER) — sobe o worker in-process (setInterval → dequeue → registry) SÓ com a flag
 * JOBS_WORKER_ENABLED ligada ∧ persistence=prisma, e enfileira o 1º `notifications.scan-due` (que se re-enfileira
 * a cada 60s). Guardado FORA de `app.ts` → CI/testes que importam app.ts NUNCA sobem o loop.
 * Ligar a flag também drena a fila de jobs de evento pré-existente (notification-dispatch) — comportamento
 * LATENTE do worker compartilhado, ativado deliberadamente (D-007 v), não é regressão.
 *
 * Ω6R-DIN-006 — este corpo saiu de `src/server.ts` para cá porque lá ele era INTESTÁVEL: não era exportado e
 * importar `server.ts` executa `main()`. Testar por leitura de texto seria guard-teatro. Três mudanças, e só
 * três: (1) dependências injetáveis; (2) o retorno MUDO de "flag ligada mas persistência não é prisma" agora
 * AVISA — o silêncio era o modo de falha; (3) publica o estado do worker que o `/health/worker` lê e liga a
 * escrita do sinal de vida. Os imports dinâmicos foram preservados VERBATIM: eles existem para que quem
 * importa `app.ts` não puxe o worker.
 */

export type JobWorkerBootstrapLogger = {
  info(payload: Record<string, unknown>, message: string): void;
  warn(payload: Record<string, unknown>, message: string): void;
};

/** As cinco peças que o boot do worker precisa. Injetáveis para o teste não exigir Redis/Postgres. */
export type JobWorkerModules = {
  readonly startWorker: (options?: JobWorkerOptions) => JobWorker;
  readonly enqueueInitialScheduledNotificationScan: () => Promise<unknown>;
  readonly enqueueInitialVehiclePositionCleanup?: () => Promise<unknown>;
  readonly enqueueInitialImpoundReconcileScan: () => Promise<unknown>;
  readonly enqueueInitialChargingAccrueScan: () => Promise<unknown>;
  readonly enqueueInitialImpoundNotifyDueScan: () => Promise<unknown>;
  readonly enqueueInitialSubscriptionMeasureDaily: () => Promise<unknown>;
  readonly enqueueInitialSubscriptionCloseStatements: () => Promise<unknown>;
  /** B-ASS-08b — 1ºs ticks do canal de cobrança; a própria função não enfileira nada com o canal desligado. */
  readonly enqueueInitialBillingChannelJobs: () => Promise<unknown>;
  /** B-ASS-09a — 1º tick da varredura do rateio automático (`cloud-cost-allocation.run`, `mode: import_catch_up`, 6 h). */
  readonly enqueueInitialCloudAllocationImportCatchUp: () => Promise<unknown>;
  /** B-COMISSAO-MOTOR (F3) — 1º tick da varredura do motor de comissão (`commissions.reconcile`, 60 s). */
  readonly enqueueInitialCommissionsReconcileScan: () => Promise<unknown>;
  readonly enqueueInitialAuctionLotOutboxScan?: () => Promise<unknown>;
  readonly createAuctionLotOutboxWorkerJobs?: typeof import("../../modules/auction/auction-lot-outbox.job.js").createAuctionLotOutboxWorkerJobs;
};

type NationalNfseWorkerRuntime = Pick<NationalNfseDispatchPorts, "channelEnabled" | "listActiveOrganizations"> & {
  readonly fiscalDocuments: Pick<FiscalDocumentService,
    "refreshNextDue" | "dispatchNextPending" | "resolveStalledDispatch" | "resolveStalledCancel">;
};

type NationalNfseWorkerChannel = Pick<NationalNfseWorkerRuntime, "channelEnabled" | "listActiveOrganizations"> & {
  readonly issuer: Omit<NationalNfseChannelResolver, "assertChannelOpen">;
  readonly municipalityEvidence: NationalMunicipalityEvidence;
};

export type JobWorkerBootstrapOptions = {
  readonly jobsWorkerEnabled?: boolean;
  readonly coreSaasPersistence?: string;
  readonly nationalNfseEnabled?: boolean;
  /** O canal homologado informa aptidão e entrega as portas. Sem ele, a flag sozinha é inerte. */
  readonly resolveNationalNfseChannel?: () => Promise<NationalNfseWorkerChannel | undefined>;
  readonly nationalNfseRuntime?: NationalNfseWorkerRuntime;
  /** A mesma capacidade nacional confirma disponibilidade e executa consultas; ausente no boot padrão. */
  readonly nationalNfseRefresh?: Omit<NationalNfseRefreshPorts, "scheduleNextCycle">;
  /** Seleção e lease restritos a documentos nacionais. Ausente na composição padrão. */
  readonly nationalNfseDispatch?: Omit<NationalNfseDispatchPorts, "scheduleNextCycle">;
  /** Canal nacional apto e reconciliação com seleção nacional antes do lease. */
  readonly nationalNfseCancel?: Omit<NationalNfseCancelPorts, "scheduleNextCycle" | "reconcileStalledCteCancel"> | null;
  readonly resolveFiscalDocumentService?: () => Promise<Pick<FiscalDocumentService, "resolveStalledCteCancel">>;
  readonly queue?: JobQueue;
  readonly logger?: JobWorkerBootstrapLogger;
  readonly modules?: JobWorkerModules;
  readonly redis?: HeartbeatRedis;
  /** Só os testes desligam; em produção o sinal de vida sobe junto com o laço. */
  readonly startHeartbeat?: boolean;
};

export type JobWorkerBootstrapResult = {
  readonly started: boolean;
  /** Por que NÃO subiu — `undefined` quando subiu. */
  readonly reason?: "disabled" | "persistence_not_prisma";
  readonly worker?: JobWorker;
  readonly heartbeat?: WorkerHeartbeatWriter;
  readonly fiscalDocumentService?: FiscalDocumentService;
};

const noopLogger: JobWorkerBootstrapLogger = {
  info() {},
  warn() {},
};

/**
 * Corpo VERBATIM do `server.ts:19-31` original — mesmos seis imports dinâmicos, mesma ordem (o sexto é a medição diária do
 * B-ASS-03). B-ASS-09a acrescenta o sétimo, no fim: a varredura do rateio automático.
 */
async function loadJobWorkerModules(): Promise<JobWorkerModules> {
  const [
    { startWorker },
    { enqueueInitialScheduledNotificationScan },
    { enqueueInitialImpoundReconcileScan },
    { enqueueInitialChargingAccrueScan },
    { enqueueInitialImpoundNotifyDueScan },
    { enqueueInitialSubscriptionMeasureDaily, enqueueInitialSubscriptionCloseStatements, enqueueInitialBillingChannelJobs },
    { enqueueInitialCloudAllocationImportCatchUp },
    { enqueueInitialCommissionsReconcileScan },
    { createAuctionLotOutboxWorkerJobs },
    { enqueueInitialVehiclePositionCleanup },
  ] = await Promise.all([
    import("./job.worker.js"),
    import("../../modules/notifications/scheduled-notification.jobs.js"),
    import("../../modules/impound/impound.jobs.js"),
    import("../../modules/charging/charge.jobs.js"),
    import("../../modules/impound/impound.notifications.jobs.js"),
    import("../../modules/subscription-billing/subscription-billing.jobs.js"),
    import("../../modules/cloud-cost-allocation/cloud-cost-allocation.jobs.js"),
    import("../../modules/commissions/commission.jobs.js"),
    import("../../modules/auction/auction-lot-outbox.job.js"),
    import("../../modules/field-location/vehicle-last-position.jobs.js"),
  ]);

  return {
    startWorker,
    enqueueInitialScheduledNotificationScan,
    enqueueInitialVehiclePositionCleanup,
    enqueueInitialImpoundReconcileScan,
    enqueueInitialChargingAccrueScan,
    enqueueInitialImpoundNotifyDueScan,
    enqueueInitialSubscriptionMeasureDaily,
    enqueueInitialSubscriptionCloseStatements,
    enqueueInitialBillingChannelJobs,
    enqueueInitialCloudAllocationImportCatchUp: () => enqueueInitialCloudAllocationImportCatchUp(),
    enqueueInitialCommissionsReconcileScan,
    createAuctionLotOutboxWorkerJobs,
  };
}

async function readNationalNfseChannel(channelEnabled: () => boolean | Promise<boolean>): Promise<boolean> {
  try {
    return await channelEnabled();
  } catch {
    return false;
  }
}

async function assertNationalNfseChannelOpen(channelEnabled: () => boolean | Promise<boolean>): Promise<void> {
  if (!(await readNationalNfseChannel(channelEnabled))) throw new NfseDispatchClosedError();
}

function guardNationalNfseOperation<Result>(
  channelEnabled: () => boolean | Promise<boolean>,
  run: (tenantId: string) => Promise<Result>,
): (tenantId: string) => Promise<Result | { outcome: "idle" }> {
  return async (tenantId) => {
    try {
      await assertNationalNfseChannelOpen(channelEnabled);
    } catch (error) {
      if (error instanceof NfseDispatchClosedError) return { outcome: "idle" };
      throw error;
    }
    return run(tenantId);
  };
}

async function prepareNationalNfseJobs(
  refresh: Omit<NationalNfseRefreshPorts, "scheduleNextCycle"> | undefined,
  dispatch: Omit<NationalNfseDispatchPorts, "scheduleNextCycle"> | undefined,
  cancel: Omit<NationalNfseCancelPorts, "scheduleNextCycle" | "reconcileStalledCteCancel"> | undefined,
  injectedQueue: JobQueue | undefined,
  resolveFiscalDocumentService: NonNullable<JobWorkerBootstrapOptions["resolveFiscalDocumentService"]>,
) {
  const [
    { createDefaultJobRegistry },
    { getDefaultJobQueue },
    { NATIONAL_NFSE_REFRESH_JOB_NAME },
    { NATIONAL_NFSE_DISPATCH_JOB_NAME },
    { NATIONAL_NFSE_CANCEL_JOB_NAME },
  ] = await Promise.all([
    import("./job.registry.js"),
    import("./job.queue.js"),
    import("../../modules/fiscal/national-nfse-refresh.job.js"),
    import("../../modules/fiscal/national-nfse-dispatch.job.js"),
    import("../../modules/fiscal/national-nfse-cancel.job.js"),
  ]);
  const queue = injectedQueue ?? getDefaultJobQueue();
  const enqueueRefreshTick = async (options?: { readonly delayMs: number }) => {
    await queue.enqueue(NATIONAL_NFSE_REFRESH_JOB_NAME, {}, options);
  };
  const enqueueDispatchTick = async (options?: { readonly delayMs: number }) => {
    // O finally já agenda o sucessor quando o processamento falha.
    await queue.enqueue(NATIONAL_NFSE_DISPATCH_JOB_NAME, {}, { ...options, maxAttempts: 1 });
  };
  const enqueueCancelTick = async (options?: { readonly delayMs: number }) => {
    // O ciclo agenda o sucessor no finally, inclusive em falha de enumeração.
    await queue.enqueue(NATIONAL_NFSE_CANCEL_JOB_NAME, {}, { ...options, maxAttempts: 1 });
  };
  const registry = createDefaultJobRegistry(
    refresh && {
      channelEnabled: () => readNationalNfseChannel(() => refresh.channelEnabled()),
      listActiveOrganizations: () => refresh.listActiveOrganizations(),
      refreshNextDue: guardNationalNfseOperation(() => refresh.channelEnabled(), (tenantId) => refresh.refreshNextDue(tenantId)),
      scheduleNextCycle: enqueueRefreshTick,
    },
    dispatch && {
      channelEnabled: () => readNationalNfseChannel(() => dispatch.channelEnabled()),
      listActiveOrganizations: () => dispatch.listActiveOrganizations(),
      dispatchNextPendingNationalNfse: guardNationalNfseOperation(() => dispatch.channelEnabled(), (tenantId) => dispatch.dispatchNextPendingNationalNfse(tenantId)),
      resolveStalledNationalNfseDispatch: guardNationalNfseOperation(() => dispatch.channelEnabled(), (tenantId) => dispatch.resolveStalledNationalNfseDispatch(tenantId)),
      scheduleNextCycle: enqueueDispatchTick,
    },
    cancel && {
      channelEnabled: () => readNationalNfseChannel(() => cancel.channelEnabled()),
      listActiveOrganizations: () => cancel.listActiveOrganizations(),
      reconcileStalledCteCancel: async (tenantId, limit) =>
        (await resolveFiscalDocumentService()).resolveStalledCteCancel(tenantId, undefined, limit),
      reconcileNextNationalCancel: guardNationalNfseOperation(() => cancel.channelEnabled(), (tenantId) => cancel.reconcileNextNationalCancel(tenantId)),
      scheduleNextCycle: enqueueCancelTick,
    },
  );
  return {
    workerOptions: { queue, registry },
    enqueueInitialTicks: async () => {
      if (refresh && await readNationalNfseChannel(() => refresh.channelEnabled())) await enqueueRefreshTick();
      if (dispatch && await readNationalNfseChannel(() => dispatch.channelEnabled())) await enqueueDispatchTick();
      if (cancel && await readNationalNfseChannel(() => cancel.channelEnabled())) await enqueueCancelTick();
    },
  };
}

async function prepareAuctionLotOutbox(
  createJobs: NonNullable<JobWorkerModules["createAuctionLotOutboxWorkerJobs"]>,
  workerOptions: JobWorkerOptions | undefined,
  injectedQueue: JobQueue | undefined,
) {
  const [{ createDefaultJobRegistry }, { getDefaultJobQueue }] = await Promise.all([
    import("./job.registry.js"),
    import("./job.queue.js"),
  ]);
  const queue = workerOptions?.queue ?? injectedQueue ?? getDefaultJobQueue();
  const registry = workerOptions?.registry ?? createDefaultJobRegistry();
  const outbox = createJobs(queue);
  registry.register(outbox.name, outbox.handler);
  return { ...outbox, workerOptions: { ...workerOptions, queue, registry } };
}

async function composeNationalNfseWorkerRuntime(
  resolveChannel: NonNullable<JobWorkerBootstrapOptions["resolveNationalNfseChannel"]>,
): Promise<(NationalNfseWorkerRuntime & { readonly fiscalDocuments: FiscalDocumentService }) | undefined> {
  let channel: NationalNfseWorkerChannel | undefined;
  try {
    channel = await resolveChannel();
  } catch {
    return undefined;
  }
  if (!channel) return undefined;

  const { issuer, municipalityEvidence } = channel;
  const channelEnabled = () => channel.channelEnabled();
  if (!(await readNationalNfseChannel(channelEnabled))) return undefined;

  const [{ createPrismaFiscalDocumentService }, { NationalNfseIssuer }] = await Promise.all([
    import("../../modules/fiscal/fiscal-document.service.js"),
    import("../../modules/fiscal/providers/national/national-nfse.issuer.js"),
  ]);
  const fiscalDocuments = await createPrismaFiscalDocumentService(new NationalNfseIssuer({
    resolveDps: (document) => issuer.resolveDps(document),
    resolveAction: (context) => issuer.resolveAction(context),
    assertChannelOpen: () => assertNationalNfseChannelOpen(channelEnabled),
  }), {
    requiredParameterNames: municipalityEvidence.requiredParameterNames,
    port: {
      async lookup(request) {
        if (!(await readNationalNfseChannel(channelEnabled))) return null;
        const evidence = await municipalityEvidence.port.lookup(request);
        return await readNationalNfseChannel(channelEnabled) ? evidence : null;
      },
    },
  });
  return { channelEnabled, listActiveOrganizations: () => channel.listActiveOrganizations(), fiscalDocuments };
}

export async function startJobWorkerIfEnabled(
  options: JobWorkerBootstrapOptions = {},
): Promise<JobWorkerBootstrapResult> {
  const jobsWorkerEnabled = options.jobsWorkerEnabled ?? env.JOBS_WORKER_ENABLED;
  const coreSaasPersistence = options.coreSaasPersistence ?? env.CORE_SAAS_PERSISTENCE;
  const logger = options.logger ?? noopLogger;

  if (!jobsWorkerEnabled) {
    // Ninguém prometeu worker neste processo — `/health/worker` responde `not_expected`/200.
    publishWorkerHealthSource({ expected: "none", getLastSuccessfulTickAt: () => undefined });

    return { started: false, reason: "disabled" };
  }

  if (coreSaasPersistence !== "prisma") {
    // O CONSERTO DO SILÊNCIO: antes isto era um `return` mudo. A flag foi LIGADA, então o worker
    // É esperado — e não subiu. O log diz por quê, e o `/health/worker` deixa de responder 200
    // depois da carência de boot, em vez de fingir saúde.
    logger.warn(
      { coreSaasPersistence, jobsWorkerEnabled },
      "JOBS_WORKER_ENABLED está ligada, mas CORE_SAAS_PERSISTENCE não é 'prisma' — o worker de jobs NÃO subiu.",
    );
    publishWorkerHealthSource({ expected: "local", getLastSuccessfulTickAt: () => undefined });

    return { started: false, reason: "persistence_not_prisma" };
  }

  const modules = options.modules ?? (await loadJobWorkerModules());
  const nationalNfseEnabled = options.nationalNfseEnabled ?? env.NFSE_NATIONAL_ENABLED;
  const resolveChannel = options.resolveNationalNfseChannel;
  const composedRuntime = nationalNfseEnabled && !options.nationalNfseRuntime && resolveChannel
    ? await composeNationalNfseWorkerRuntime(resolveChannel)
    : undefined;
  const runtime = nationalNfseEnabled ? options.nationalNfseRuntime ?? composedRuntime : undefined;
  const channel = runtime && {
    channelEnabled: () => runtime.channelEnabled(),
    listActiveOrganizations: () => runtime.listActiveOrganizations(),
  };
  const nationalSelection = channel && {
    providerCode: "NATIONAL" as const,
    assertChannelOpen: () => assertNationalNfseChannelOpen(channel.channelEnabled),
  };
  const refresh = options.nationalNfseRefresh ?? (runtime && channel && {
    ...channel,
    refreshNextDue: (tenantId: string) => runtime.fiscalDocuments.refreshNextDue(tenantId, nationalSelection),
  });
  const dispatch = options.nationalNfseDispatch ?? (runtime && channel && {
    ...channel,
    dispatchNextPendingNationalNfse: (tenantId: string) => runtime.fiscalDocuments.dispatchNextPending(tenantId, nationalSelection),
    resolveStalledNationalNfseDispatch: (tenantId: string) => runtime.fiscalDocuments.resolveStalledDispatch(tenantId, nationalSelection),
  });
  const cancel = options.nationalNfseCancel === undefined ? (runtime && channel && {
    ...channel,
    reconcileNextNationalCancel: (tenantId: string) => runtime.fiscalDocuments.resolveStalledCancel(tenantId, nationalSelection),
  }) : options.nationalNfseCancel ?? undefined;
  const readyRefresh = nationalNfseEnabled && refresh && (await readNationalNfseChannel(() => refresh.channelEnabled())) ? refresh : undefined;
  const readyDispatch = nationalNfseEnabled && dispatch && (await readNationalNfseChannel(() => dispatch.channelEnabled())) ? dispatch : undefined;
  const readyCancel = nationalNfseEnabled && cancel && (await readNationalNfseChannel(() => cancel.channelEnabled())) ? cancel : undefined;
  const nationalNfse = readyRefresh || readyDispatch || readyCancel
    ? await prepareNationalNfseJobs(
      readyRefresh, readyDispatch, readyCancel, options.queue,
      options.resolveFiscalDocumentService ?? (async () => {
        const { createDefaultFiscalDocumentService } = await import("../../modules/fiscal/fiscal-document.service.js");
        return createDefaultFiscalDocumentService();
      }),
    )
    : undefined;
  const workerOptions = nationalNfse?.workerOptions;
  const auctionOutbox = modules.createAuctionLotOutboxWorkerJobs
    ? await prepareAuctionLotOutbox(modules.createAuctionLotOutboxWorkerJobs, workerOptions, options.queue)
    : undefined;
  const worker = modules.startWorker(auctionOutbox?.workerOptions ?? workerOptions);
  if (auctionOutbox) {
    const stopWorker = worker.stop.bind(worker);
    worker.stop = () => {
      auctionOutbox.stop();
      stopWorker();
    };
  }

  publishWorkerHealthSource({
    expected: "local",
    getLastSuccessfulTickAt: () => worker.lastSuccessfulTickAt,
  });

  let heartbeat: WorkerHeartbeatWriter | undefined;

  if (options.startHeartbeat ?? true) {
    heartbeat = new WorkerHeartbeatWriter({
      redis: options.redis ?? getRedisClient(),
      getLastSuccessfulTickAt: () => worker.lastSuccessfulTickAt,
      logger: {
        warn: (...data: unknown[]) => {
          const [payload, message] = data;
          logger.warn(
            (payload ?? {}) as Record<string, unknown>,
            typeof message === "string" ? message : "Falha no sinal de vida do worker de jobs.",
          );
        },
      },
    });
    heartbeat.start();
  }

  await modules.enqueueInitialScheduledNotificationScan();
  await modules.enqueueInitialVehiclePositionCleanup?.();
  // Ω5P PR-06 — 1º tick do SWEEP de reconciliação OS→custódia (auto-reenfileirante 60s). Gated pela mesma flag.
  await modules.enqueueInitialImpoundReconcileScan();
  // Ω5P PR-07 — 1º tick do SWEEP do motor de diárias I4 (auto-reenfileirante 1h). Gated pela mesma flag.
  await modules.enqueueInitialChargingAccrueScan();
  // Ω5P PR-09 — 1º tick do SWEEP da trilha de notificações legais I6 (auto-reenfileirante 1h). Gated pela mesma flag.
  await modules.enqueueInitialImpoundNotifyDueScan();
  // B-ASS-03 — 1º tick da medição diária da franquia (auto-reenfileirante até 12:00/23:30 SP).
  await modules.enqueueInitialSubscriptionMeasureDaily();
  await modules.enqueueInitialSubscriptionCloseStatements();
  // B-ASS-08b — o canal de cobrança: só enfileira com BILLING_PROVIDERS_ENABLED=true (desligado → nenhum tick).
  await modules.enqueueInitialBillingChannelJobs();
  // B-ASS-09a — 1º tick da varredura do rateio automático (auto-reenfileirante 6 h). Gated pela mesma flag.
  await modules.enqueueInitialCloudAllocationImportCatchUp();
  // B-COMISSAO-MOTOR (F3) — 1º tick da varredura do motor de comissão (auto-reenfileirante 60 s).
  await modules.enqueueInitialCommissionsReconcileScan();
  if (auctionOutbox) {
    await auctionOutbox.schedule().catch(() => {
      logger.warn({}, "Falha ao agendar a primeira varredura da outbox de leilão.");
    });
  } else {
    await modules.enqueueInitialAuctionLotOutboxScan?.();
  }
  await nationalNfse?.enqueueInitialTicks();
  if (env.ATTACHMENT_PURGE_WORKER_ENABLED) {
    const [{ startAttachmentPurgeWorker }, { RlsPrismaAttachmentRepository }, { prisma }] = await Promise.all([
      import("../../modules/attachments/attachment-purge.jobs.js"),
      import("../../modules/attachments/attachment-prisma.repository.js"),
      import("../../database/prisma.js"),
    ]);
    startAttachmentPurgeWorker(prisma, new RlsPrismaAttachmentRepository(prisma));
  }
  logger.info({ pollIntervalMs: 1000 }, "In-process job worker started (JOBS_WORKER_ENABLED).");

  return {
    started: true, worker,
    ...(heartbeat ? { heartbeat } : {}),
    ...(composedRuntime ? { fiscalDocumentService: composedRuntime.fiscalDocuments } : {}),
  };
}
