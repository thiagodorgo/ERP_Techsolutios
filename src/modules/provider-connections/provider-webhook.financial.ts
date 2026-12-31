// B-LEG-M10-06f — o CONSUMIDOR FINANCEIRO do webhook por conexão. Dentro da transação do envelope
// (provider-webhook-prisma.repository.ts chama `deliver(event, tx)`), grava o recibo GLOBAL idempotente
// (`billing_webhook_events`, ON CONFLICT (provider, external_event_id) DO NOTHING) e dispara a fila
// `billing.reconcile-webhook`, cujo trabalhador reconsulta o provedor e faz a baixa UMA vez
// (R-WH-4/5: o corpo do webhook NUNCA decide — o recurso externo vem do vínculo PERSISTIDO e a
// organização vem do nosso índice). Erro de vínculo derruba a entrega e a transação inteira volta:
// envelope e recibo somem juntos, o provedor repete o aviso e nada fica pago (T-06F-04). Repetição
// com recibo já gravado (rota global ou replay) não cria segundo efeito (T-06F-03).
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";

import { createLogger } from "../../infra/logging/logger.js";
import type { ProviderWebhookSink } from "./provider-webhook-prisma.repository.js";

const logger = createLogger();
const resourceIdPattern = /^(?:cs|pi|ch)_[A-Za-z0-9_-]+$/;

export type ProviderWebhookFinancialDeps = {
  /** Dispara a reconciliação do recibo. Default: a fila de tarefas padrão (`billing.reconcile-webhook`). */
  readonly enqueueReconcile?: (input: { provider: string; externalEventId: string }) => Promise<void>;
  readonly now?: () => Date;
};

async function enqueueDefaultReconcile(input: { provider: string; externalEventId: string }): Promise<void> {
  const { getDefaultJobQueue } = await import("../../infra/jobs/job.queue.js");
  await getDefaultJobQueue().enqueue("billing.reconcile-webhook", input);
}

export function createProviderWebhookFinancialConsumer(deps: ProviderWebhookFinancialDeps = {}): ProviderWebhookSink {
  const enqueue = deps.enqueueReconcile ?? enqueueDefaultReconcile;
  return {
    async deliver(event, tx: Prisma.TransactionClient) {
      // O vínculo é REVALIDADO na transação: o consumidor nunca confia apenas no casamento do envelope.
      const [intent, ref] = await Promise.all([
        tx.impoundPaymentIntent.findFirst({
          where: {
            tenant_id: event.tenantId, id: event.intentId,
            provider: "stripe", payment_connection_id: event.connectionId,
          },
          select: { id: true, external_charge_id: true },
        }),
        tx.impoundPaymentRef.findUnique({
          where: { intent_id: event.intentId },
          select: { tenant_id: true, provider: true, payment_connection_id: true, external_charge_id: true },
        }),
      ]);
      if (!intent || !ref || ref.tenant_id !== event.tenantId ||
          ref.provider !== "stripe" || ref.payment_connection_id !== event.connectionId) {
        throw new Error("provider_webhook_financial_binding_conflict");
      }
      // O recurso reconsultável vem do vínculo persistido (mesma precedência da reconsulta M03-06),
      // nunca do corpo do aviso. Sem recurso ainda: o envelope fica gravado e a agenda de
      // recuperação/reconsulta retoma — nenhum efeito financeiro (fail-closed).
      const resourceId = [intent.external_charge_id, ref.external_charge_id]
        .find((id): id is string => typeof id === "string" && resourceIdPattern.test(id));
      if (!resourceId) return;

      const digest = createHash("sha256")
        .update(JSON.stringify([event.connectionId, event.providerEventId, event.intentId, resourceId]))
        .digest("hex");
      const inserted = await tx.billingWebhookEvent.createMany({
        data: [{
          provider: "stripe",
          external_event_id: event.providerEventId,
          received_at: deps.now?.() ?? new Date(),
          body_digest: digest, // o corpo NUNCA é guardado — só o digest
          provenance: "webhook",
          signature_ok: true, // verificado contra o segredo da conexão antes do envelope
          external_resource_id: resourceId,
          external_reference: `patio:${event.intentId}`,
        }],
        skipDuplicates: true,
      });
      if (inserted.count !== 1) return; // recibo já existe (rota global ou replay): a baixa única é garantida por ele.
      try {
        await enqueue({ provider: "stripe", externalEventId: event.providerEventId });
      } catch {
        // O recibo é durável e retomável (`listStale`/poll-pending): perder o disparo da fila NÃO
        // desfaz o evento financeiro nem derruba o aviso aceito.
        logger.warn("provider_webhook_reconcile_enqueue_failed");
      }
    },
  };
}
