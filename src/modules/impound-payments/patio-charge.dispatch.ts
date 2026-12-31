import { CutoverInProgress, runCutoverWork, type CutoverAdmission } from "../legacy-import/cutover-work.js";
import type { CreateChargeInput, PaymentProviderPort } from "../subscription-billing/providers/payment/payment-provider.port.js";
import {
  IDEMPOTENCY_FENCE_MS,
  PATIO_CHARGE_LEASE_MS,
  PATIO_CHARGE_MAX_ATTEMPTS,
  PatioChargeIntentExpiredError,
  leaseOf,
  patioBackoffMsForAttempt,
  type PatioChargeContext,
  type PatioChargeLease,
  type PatioChargeOutboxRow,
  type PatioChargeRepository,
} from "./patio-charge.repository.js";

export const PATIO_CHARGE_PROVIDER = "stripe";
// Repetir não muda o resultado: a linha para já na primeira falha.
const FINAL_CREATE_ERRORS = new Set(["ambiguous_charge_reference", "checkout_window_too_short"]);

export type PatioChargeDispatchOutcome = "sent" | "retry" | "rate_limited" | "failed" | "lease_lost" | "provider_missing";

export type PatioChargeDispatchDeps = {
  readonly repo: PatioChargeRepository;
  /** Um adaptador por provedor LIGADO. Provedor fora deste mapa nunca é alcançado (fail-closed). */
  readonly ports: Readonly<Record<string, PaymentProviderPort>>;
  readonly resolvePort?: (payment: { tenantId: string; intentId: string }, provider: string) => Promise<PaymentProviderPort | undefined>;
  readonly now?: () => Date;
  readonly leaseMs?: number;
  readonly admission?: CutoverAdmission;
};

export type PatioChargeDispatchRunResult = {
  readonly processed: number;
  readonly outcomes: Readonly<Record<PatioChargeDispatchOutcome, number>>;
};

// B-LEG-M03-05 05b2 — o CONSUMIDOR da fila `patio_charge_create` (hoje `impound-payment.service` só enfileira).
// Padrão claim–chamada–registro (o mesmo do B-ASS-08): o claim adquire a POSSE numa transação curta e a chance de
// `confirmLease` imediatamente antes da chamada remota elimina duas instâncias cobrando a mesma linha; o `lease_until` cobre
// o crash no meio (a linha volta a ser elegível depois da posse expirar). A chamada ao provedor corre FORA de transação
// (R-OBX-1 do B-ASS-08) — o `createCharge` nunca roda dentro de `withTenantRls`. Sem split nativo: o `CreateChargeInput` da
// porta comum não tem campo Connect/`destination`/`transfer_data`, e este arquivo não importa nem chama a porta irmã `split`.
// Backoff 1/5/15/60 min; a 8ª falha vira FAILED (R-OBX-2). Nada aqui toca a rede diretamente: só métodos da porta injetada.

export function buildPatioChargeInput(context: PatioChargeContext, customerId: string): CreateChargeInput {
  return {
    customerId,
    amountCents: context.amountCents,
    dueDate: context.dueDate,
    externalReference: context.externalReference,
    ...(context.provider === PATIO_CHARGE_PROVIDER ? { reconciliationReference: `patio:${context.intentId}` } : {}),
    method: context.method,
    // Idempotency key ESTÁVEL = referência persistida do ledger (a porta Stable ia para o provedor): replay do claim (crash
    // entre o createCharge e o registro) nunca cria uma 2ª cobrança no provedor — o provedor devolve a mesma.
    idempotencyKey: context.externalReference,
    ...(context.expiresAt ? { expiresAt: context.expiresAt } : {}),
  };
}

function rateLimitRetryMs(error: unknown): number | null {
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; retryAfterMs?: unknown };
    if (candidate.code === "provider_rate_limited") {
      return typeof candidate.retryAfterMs === "number" && candidate.retryAfterMs > 0 ? candidate.retryAfterMs : 60_000;
    }
  }
  return null;
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; name?: unknown };
    if (typeof candidate.code === "string" && candidate.code) return candidate.code;
    if (typeof candidate.name === "string" && candidate.name) return candidate.name;
  }
  return "unknown_error";
}

/** Despacha as linhas elegíveis até esgotar (cada linha reclamada consome exatamente uma tentativa nesta rodada). */
export async function runPatioChargeDispatch(deps: PatioChargeDispatchDeps): Promise<PatioChargeDispatchRunResult> {
  const clock = deps.now ?? (() => new Date());
  const leaseMs = deps.leaseMs ?? PATIO_CHARGE_LEASE_MS;
  const outcomes: Record<PatioChargeDispatchOutcome, number> = {
    sent: 0,
    retry: 0,
    rate_limited: 0,
    failed: 0,
    lease_lost: 0,
    provider_missing: 0,
  };
  // Canal desligado: nem a posse nem o contador de tentativas podem mudar.
  if (!deps.resolvePort && !deps.ports.stripe) return { processed: 0, outcomes };
  let processed = 0;
  for (let guard = 0; guard < 10_000; guard += 1) {
    const row = await deps.repo.claimNext(clock(), leaseMs);
    if (!row) break;
    processed += 1;
    outcomes[await dispatchAdmitted(deps, row, clock)] += 1;
  }
  return { processed, outcomes };
}

/** O recibo da virada só sai quando o resultado no provedor é conhecido; congelada, a linha fica para depois. */
async function dispatchAdmitted(deps: PatioChargeDispatchDeps, row: PatioChargeOutboxRow, clock: () => Date): Promise<PatioChargeDispatchOutcome> {
  try {
    return await runCutoverWork(row.tenantId, "dispatch", () => dispatchOne(deps, row, clock),
      (outcome) => outcome !== "retry" && outcome !== "lease_lost", deps.admission);
  } catch (error) {
    if (error instanceof CutoverInProgress) return "lease_lost";
    throw error;
  }
}

async function dispatchOne(deps: PatioChargeDispatchDeps, row: PatioChargeOutboxRow, clock: () => Date): Promise<PatioChargeDispatchOutcome> {
  const lease = leaseOf(row);

  let context: PatioChargeContext;
  let port: PaymentProviderPort | undefined;
  try {
    const now = clock();
    context = await deps.repo.loadContext(row, now);
    if (context.externalChargeId) {
      return await deps.repo.markAlreadyCharged(row, lease) ? "sent" : "lease_lost";
    }
    // Sem a memória do provedor, repetir a criação pode cobrar duas vezes. A linha para e espera revisão.
    if (context.firstAttemptAt && now.getTime() - context.firstAttemptAt.getTime() >= IDEMPOTENCY_FENCE_MS) {
      return await deps.repo.markFailed(row, lease, "idempotency_window_expired") ? "failed" : "lease_lost";
    }
    if (context.hasExternalPlatformMargin) {
      return await deps.repo.markFailed(row, lease, "platform_margin_external_destination") ? "failed" : "lease_lost";
    }
    // O valor congelado do livro tambem rege a conciliacao e a chave de idempotencia.
    // Uma guia antiga com margem precisa da porta de divisao para cobrar esse valor.
    if (context.platformMarginCents > 0) {
      return await deps.repo.markFailed(row, lease, "platform_margin_requires_split") ? "failed" : "lease_lost";
    }
    port = deps.resolvePort
      ? await deps.resolvePort({ tenantId: row.tenantId, intentId: context.intentId }, context.provider)
      : deps.ports[context.provider];
  } catch (error) {
    return registerFailure(deps, row, lease, error, clock);
  }

  if (!port) {
    // Provedor ausente/desligado (fail-closed, sem rede): a linha não pode nascer cobrança. FAILED definitiva, sem gastar
    // as 8 tentativas de verdade com uma falha de configuração.
    if (!(await deps.repo.markFailed(row, lease, "provider_not_configured"))) return "lease_lost";
    return "provider_missing";
  }

  if (context.provider === PATIO_CHARGE_PROVIDER && context.method === "debit_card") {
    return await deps.repo.markFailed(row, lease, "provider_validation") ? "failed" : "lease_lost";
  }
  // A posse é confirmada numa transação curta que termina ANTES da chamada remota (narrow race com outra instância).
  if (!(await deps.repo.confirmLease(row, lease))) return "lease_lost";

  try {
    // O cliente no provedor vem do pagador da intenção (nome + documento), resolvido pelo `ensureCustomer` do próprio
    // provedor — fora de transação (pode fazer rede na impl real; no dublê de teste não há rede).
    const { customerId } = await port.ensureCustomer({
      name: context.payerName,
      document: context.payerDocument,
      ...(context.provider === PATIO_CHARGE_PROVIDER ? { idempotencyKey: context.externalReference } : {}),
    });
    // Resolver o pagador pode levar a cobrança além da validade ou da posse inicial.
    await deps.repo.loadContext(row, clock());
    if (!(await deps.repo.confirmLease(row, lease))) return "lease_lost";
    const result = await port.createCharge({
      ...buildPatioChargeInput(context, customerId),
      ...(context.provider === PATIO_CHARGE_PROVIDER && row.attempts > 1 ? { recoverFromReference: true } : {}),
    });
    if (context.provider === PATIO_CHARGE_PROVIDER && result.chargeId.startsWith("cs_") && result.status === "cancelled") {
      return await deps.repo.markExpired(row, lease, context, result.chargeId) ? "failed" : "lease_lost";
    }
    if (!(await deps.repo.markDone(row, lease, { providerChargeId: result.chargeId, payUrl: result.payUrl, pixCopyPaste: result.pixCopyPaste, boletoLine: result.boletoLine, boletoUrl: result.boletoUrl }))) {
      return "lease_lost";
    }
    return "sent";
  } catch (error) {
    return registerFailure(deps, row, lease, error, clock);
  }
}

/** Falha da chamada: 429 → próxima janela do provedor; transitória → backoff 1/5/15/60 min; 8ª → FAILED (R-OBX-2). */
async function registerFailure(
  deps: PatioChargeDispatchDeps,
  row: PatioChargeOutboxRow,
  lease: PatioChargeLease,
  error: unknown,
  clock: () => Date,
): Promise<PatioChargeDispatchOutcome> {
  if (error instanceof PatioChargeIntentExpiredError || FINAL_CREATE_ERRORS.has(errorCode(error))) {
    return await deps.repo.markFailed(row, lease, errorCode(error)) ? "failed" : "lease_lost";
  }
  const retryMs = rateLimitRetryMs(error);
  if (retryMs !== null && row.attempts < PATIO_CHARGE_MAX_ATTEMPTS) {
    if (!(await deps.repo.reschedule(row, lease, new Date(clock().getTime() + retryMs), "rate_limited"))) return "lease_lost";
    return "rate_limited";
  }
  const code = errorCode(error);
  if (row.attempts >= PATIO_CHARGE_MAX_ATTEMPTS) {
    if (!(await deps.repo.markFailed(row, lease, code))) return "lease_lost";
    return "failed";
  }
  if (!(await deps.repo.reschedule(row, lease, new Date(clock().getTime() + patioBackoffMsForAttempt(row.attempts)), code))) return "lease_lost";
  return "retry";
}