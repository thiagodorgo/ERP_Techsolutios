import type { JobEnvelope, JobName, JobPayload } from "./job.types.js";
import { createVehiclePositionCleanupJobHandler } from "../../modules/field-location/vehicle-last-position.jobs.js";
import {
  createNationalNfseCancelJobHandler,
  NATIONAL_NFSE_CANCEL_JOB_NAME,
  type NationalNfseCancelPorts,
} from "../../modules/fiscal/national-nfse-cancel.job.js";
import {
  createNationalNfseDispatchJobHandler,
  NATIONAL_NFSE_DISPATCH_JOB_NAME,
  type NationalNfseDispatchPorts,
} from "../../modules/fiscal/national-nfse-dispatch.job.js";
import {
  createNationalNfseRefreshJobHandler,
  NATIONAL_NFSE_REFRESH_JOB_NAME,
  type NationalNfseRefreshPorts,
} from "../../modules/fiscal/national-nfse-refresh.job.js";
import { createCloudCostAllocationRunJobHandler } from "../../modules/cloud-cost-allocation/cloud-cost-allocation.jobs.js";
import { createAwsCurImportCostFileJobHandler } from "../../modules/cloud-costs/aws-cur.jobs.js";
import { createCloudUsageAggregateDailyJobHandler } from "../../modules/cloud-usage/cloud-usage.jobs.js";
import {
  createBillingDispatchOutboxJobHandler,
  createBillingPollPendingJobHandler,
  createBillingPollSettledJobHandler,
  createBillingReconcileWebhookJobHandler,
  createSubscriptionCloseStatementsJobHandler,
  createSubscriptionMeasureDailyJobHandler,
} from "../../modules/subscription-billing/subscription-billing.jobs.js";
import { createNotificationDispatchJobHandler } from "../../modules/notifications/notification.jobs.js";
import { createNotificationsScanDueJobHandler } from "../../modules/notifications/scheduled-notification.jobs.js";
import { createFieldOpsEventFanoutJobHandler } from "../../modules/field-dispatch/field-ops-event-fanout.jobs.js";
import { createImpoundReconcileRemovalsJobHandler } from "../../modules/impound/impound.jobs.js";
import { createChargingAccrueDailyJobHandler } from "../../modules/charging/charge.jobs.js";
import { createImpoundNotifyDueJobHandler } from "../../modules/impound/impound.notifications.jobs.js";
import { createCommissionsReconcileJobHandler } from "../../modules/commissions/commission.jobs.js";
import { createAuctionLotDispatchPrepareJobHandler, createAuctionLotDispatchSendJobHandler } from "../../modules/auction/auction-lot-send.job.js";
import { AUCTION_LOT_OUTBOX_JOB, createAuctionLotOutboxScanJobHandler } from "../../modules/auction/auction-lot-outbox.job.js";

export type JobHandler<TPayload extends JobPayload = JobPayload> = (
  payload: TPayload,
  job: JobEnvelope<TPayload>,
) => Promise<void> | void;

export class JobRegistry {
  private readonly handlers = new Map<JobName, JobHandler>();

  register<TPayload extends JobPayload>(name: JobName, handler: JobHandler<TPayload>): void {
    this.handlers.set(name, handler as JobHandler);
  }

  get(name: JobName): JobHandler | undefined {
    return this.handlers.get(name);
  }
}

let defaultRegistry: JobRegistry | undefined;

export function getDefaultJobRegistry(): JobRegistry {
  defaultRegistry ??= createDefaultJobRegistry();
  return defaultRegistry;
}

export function resetDefaultJobRegistryForTests(): void {
  defaultRegistry = undefined;
}

export function createDefaultJobRegistry(
  nationalNfseRefresh?: NationalNfseRefreshPorts,
  nationalNfseDispatch?: NationalNfseDispatchPorts,
  nationalNfseCancel?: NationalNfseCancelPorts,
): JobRegistry {
  const registry = new JobRegistry();
  registry.register("vehicle-positions.cleanup", createVehiclePositionCleanupJobHandler());

  registry.register("aws-cur.import-cost-file", createAwsCurImportCostFileJobHandler());
  registry.register("cloud-cost-allocation.run", createCloudCostAllocationRunJobHandler());
  registry.register("checklist-attachment-postprocess", async () => {
    // Placeholder for future checksum enrichment, thumbnail generation, AV scan or cloud sync.
  });
  registry.register("cloud-usage.aggregate-daily", createCloudUsageAggregateDailyJobHandler());
  registry.register("subscription.measure-daily", createSubscriptionMeasureDailyJobHandler());
  registry.register("subscription.close-statements", createSubscriptionCloseStatementsJobHandler());
  // B-ASS-08b — o canal de cobrança. Cada handler é inerte com BILLING_PROVIDERS_ENABLED=false (não roda, não re-enfileira).
  registry.register("billing.dispatch-outbox", createBillingDispatchOutboxJobHandler());
  registry.register("billing.reconcile-webhook", createBillingReconcileWebhookJobHandler());
  registry.register("billing.poll-pending", createBillingPollPendingJobHandler());
  registry.register("billing.poll-settled", createBillingPollSettledJobHandler());
  registry.register("auth.email-change-notice", async (payload) => {
    if (typeof payload.email !== "string") throw new Error("email_notice_invalid");
    const [{ env }, { createTransactionalEmailSender, emailDeliveryConfigFromEnv }] = await Promise.all([import("../../config/env.js"), import("../email/create-email-sender.js")]);
    const sender = createTransactionalEmailSender(emailDeliveryConfigFromEnv(env));
    try {
      await sender.send({ to: payload.email, subject: "Pedido de alteração de e-mail", text: "Foi solicitado alterar o e-mail de acesso desta conta. A alteração só será concluída após confirmação no novo endereço.", html: "<p>Foi solicitado alterar o e-mail de acesso desta conta. A alteração só será concluída após confirmação no novo endereço.</p>" });
    } catch {
      throw new Error("email_notice_delivery_failed");
    }
    // B-USUARIO-TROCA-EMAIL (conserto n5): enviado pela fila, marca a linha pendente para a recuperação periódica
    // não reenviar. Falha na marcação não repete o envio do e-mail (a recuperação, se marcar antes, é idempotente).
    if (typeof payload.tenantId === "string" && typeof payload.changeId === "string") {
      const [{ markEmailChangeNoticeSent }, { prisma }] = await Promise.all([import("../../modules/auth/services/email-change-notice-recovery.js"), import("../../database/prisma.js")]);
      await markEmailChangeNoticeSent(prisma, { tenantId: payload.tenantId, changeId: payload.changeId }).catch(() => {});
    }
  });
  registry.register("notification-dispatch", createNotificationDispatchJobHandler());
  registry.register("notifications.scan-due", createNotificationsScanDueJobHandler());
  registry.register("audit-log-fanout", async () => {
    // Placeholder for future audit fanout/export.
  });
  registry.register("field-ops-event-fanout", createFieldOpsEventFanoutJobHandler());
  registry.register("impound.reconcile-removals", createImpoundReconcileRemovalsJobHandler());
  registry.register("charging.accrue-daily", createChargingAccrueDailyJobHandler());
  registry.register("impound.notify-due", createImpoundNotifyDueJobHandler());
  registry.register("auction.lot-dispatch.prepare", createAuctionLotDispatchPrepareJobHandler());
  registry.register("auction.lot-dispatch.send", createAuctionLotDispatchSendJobHandler());
  registry.register(AUCTION_LOT_OUTBOX_JOB, createAuctionLotOutboxScanJobHandler());
  registry.register("commissions.reconcile", createCommissionsReconcileJobHandler());
  if (nationalNfseRefresh) {
    const refresh = createNationalNfseRefreshJobHandler(nationalNfseRefresh);
    registry.register(NATIONAL_NFSE_REFRESH_JOB_NAME, async () => { await refresh(); });
  }
  if (nationalNfseDispatch) {
    registry.register(NATIONAL_NFSE_DISPATCH_JOB_NAME, createNationalNfseDispatchJobHandler(nationalNfseDispatch));
  }
  if (nationalNfseCancel) {
    const cancel = createNationalNfseCancelJobHandler(nationalNfseCancel);
    registry.register(NATIONAL_NFSE_CANCEL_JOB_NAME, async () => { await cancel(); });
  }

  return registry;
}
