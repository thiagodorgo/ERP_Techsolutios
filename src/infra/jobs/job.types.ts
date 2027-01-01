export const JOB_NAMES = [
  "vehicle-positions.cleanup",
  "aws-cur.import-cost-file",
  "cloud-cost-allocation.run",
  "checklist-attachment-postprocess",
  "cloud-usage.aggregate-daily",
  // B-ASS-03 — medição diária da franquia por organização (usuários ativos, espaço, veículos rastreados).
  "subscription.measure-daily",
  // B-ASS-04 — fechamento mensal do demonstrativo (mês anterior, 02:00 SP e a cada 6 h; idempotente).
  "subscription.close-statements",
  // B-ASS-08b — canal de cobrança (plano §3.8). SÓ rodam com BILLING_PROVIDERS_ENABLED=true; desligado = nada sai.
  // dispatch-outbox: claim–chamada–registro, auto-reenfileirante 1 min, só provedores LIGADOS.
  "billing.dispatch-outbox",
  // reconcile-webhook: 1 por evento aceito; RECONSULTA o provedor (o corpo nunca decide); organização pelo nosso id.
  "billing.reconcile-webhook",
  // poll-pending: 15 min; evento `received` órfão (> 30 min) e cobrança `pending` sem evento (> 30 min).
  "billing.poll-pending",
  // poll-settled: diário 03:00 SP; reconsulta `confirmed` dos últimos 120 dias (chargeback/estorno tardio).
  "billing.poll-settled",
  "auth.email-change-notice",
  "notification-dispatch",
  // Ω4C PR-04 — varredura recorrente auto-reenfileirante do motor de notificações agendáveis (reuso do
  // job.worker.ts; SEM node-cron). Só executa com o worker ligado (flag JOBS_WORKER_ENABLED, default OFF).
  "notifications.scan-due",
  "audit-log-fanout",
  "field-ops-event-fanout",
  // Ω5P PR-06 (D-Ω5P-REC-03 / D-Ω5P-RECON-B) — SWEEP de reconciliação OS→custódia (durabilidade): varre as OS de
  // remoção CONCLUÍDAS (service_catalog.custody_profile_id set) sem ImpoundProcess e ABRE a custódia em RECEPÇÃO.
  // Auto-reenfileirante, gated por JOBS_WORKER_ENABLED, catch-up (espelha notifications.scan-due). Ator = SISTEMA.
  "impound.reconcile-removals",
  // Ω5P PR-07 (D-Ω5P-CHG) — SWEEP do MOTOR DE DIÁRIAS (I4): varre os processos com t0 e AINDA acumulando
  // (frozen_at NULL) e cria as ProcessCharge DAILY faltantes + CustodyEvent CHARGE_ACCRUAL (I2). Idempotente
  // (period_seq)/DST-safe/catch-up. Auto-reenfileirante 1h, gated por JOBS_WORKER_ENABLED. Ator = SISTEMA.
  "charging.accrue-daily",
  // Ω5P PR-09 (D-Ω5P-NOTIF-02) — SWEEP da TRILHA DE NOTIFICAÇÕES LEGAIS (I6): varre os processos PÚBLICOS com t0,
  // AINDA correndo o rito (frozen_at NULL, status != JUDICIAL_HOLD) e MARCA como DEVIDAS (status=DUE) as
  // notificações vencidas (t0 + prazo do perfil) + CustodyEvent NOTIFICATION (I2). Idempotente ((tenant,process,
  // kind))/DST-imune/catch-up/fail-closed. Auto-reenfileirante 1h, gated por JOBS_WORKER_ENABLED. Ator = SISTEMA.
  "impound.notify-due",
  "auction.lot-dispatch.prepare",
  "auction.lot-dispatch.send",
  "auction.lot-dispatch.consume-outbox",
  // B-COMISSAO-MOTOR (F3, §3.4) — varredura recorrente auto-reenfileirante 60 s do motor de comissão,
  // gated por JOBS_WORKER_ENABLED + CORE_SAAS_PERSISTENCE=prisma.
  "commissions.reconcile",
  "fiscal.nfse-refresh",
  "fiscal.nfse-dispatch",
  "fiscal.nfse-cancel",
] as const;

export type JobName = (typeof JOB_NAMES)[number];

export type JobPayload = Record<string, unknown>;

export type JobStatus = "queued" | "processing" | "retrying" | "completed" | "failed";

export type JobEnvelope<TPayload extends JobPayload = JobPayload> = {
  readonly id: string;
  readonly name: JobName;
  readonly payload: TPayload;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly backoffMs: number;
  readonly tenantId?: string;
  readonly userId?: string;
  readonly correlationId: string;
  readonly runAfter: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastError?: string;
};

export type EnqueueJobOptions = {
  readonly id?: string;
  readonly tenantId?: string;
  readonly userId?: string;
  readonly correlationId?: string;
  readonly delayMs?: number;
  readonly maxAttempts?: number;
  readonly backoffMs?: number;
};
