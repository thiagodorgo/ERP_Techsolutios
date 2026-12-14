// B-LEG-M05-11 · F1 — a PORTA IRMÃ do split (plano §5 + EMENDA R2.3). É irmã de `PaymentProviderPort`, NÃO a
// estende: a porta existente é implementada por `asaas.adapter.ts` e por 5 testes `ass-08*` que quebrariam com
// qualquer membro obrigatório novo. O adaptador homologado (F2) passa a implementar as DUAS. Nada aqui toca a rede.
//
// Dinheiro só em centavos inteiros (`payment-money.ts`); o contrato TRANSPORTA destinos já calculados pelo 01/02 e
// NUNCA recalcula/arredonda. Referências de conta do provedor (`recipientRef`) são OPACAS e nunca saem em resposta
// pública ou auditoria (§10). `tenantId` é interno (claims/contexto de job), nunca vindo do corpo do cliente.
//
// LEITURA ÚNICA DA MARGEM (errata E-3 da crítica, registrada no diário do dev): na ENTRADA, a margem da plataforma
// viaja em `feeCents`; `destinations` de entrada carrega SÓ recebedores de terceiros (YARD, MANAGER), nunca uma
// entrada `PLATFORM_MARGIN`. O papel `PLATFORM_MARGIN` aparece só nas partes de RESULTADO e em transferências. Assim
// a pré-condição `sum(destinations.amountCents) + feeCents === amountCents` conta a margem uma única vez.

import type {
  ChargeStatus,
  CreateChargeInput,
  VerifyWebhookInput,
  VerifyWebhookResult,
} from "./payment-provider.port.js";
import {
  RecipientNotEligibleError,
  SplitAmountMismatchError,
  SplitCrossTenantError,
  SplitDestinationInvalidError,
} from "./payment-errors.js";

export type SplitRole = "YARD" | "MANAGER" | "PLATFORM_MARGIN";

/** Papéis aceitos numa ENTRADA de `destinations` (E-3: `PLATFORM_MARGIN` nunca é destino de entrada). */
export const SPLIT_INPUT_ROLES = ["YARD", "MANAGER"] as const;
export type SplitInputRole = (typeof SPLIT_INPUT_ROLES)[number];

export type SplitDestination = Readonly<{
  role: SplitRole;
  /** Referência OPACA da conta do destino no provedor. Nunca exposta em resposta pública/auditoria. */
  recipientRef: string;
  amountCents: number;
}>;

export type CreateSplitChargeInput = Omit<CreateChargeInput, "idempotencyKey"> &
  Readonly<{
    /** Obrigatório e ESTÁVEL no reenvio (na porta antiga é opcional). */
    idempotencyKey: string;
    /** Interno, das claims/contexto de job; nunca do corpo do cliente. */
    tenantId: string;
    intentId: string;
    /** Só recebedores de terceiros (YARD, MANAGER); a margem viaja em `feeCents` (E-3). */
    destinations: readonly SplitDestination[];
    /** Inteiro ≥ 0; margem/tarifa já calculada no 01/02 — não recalcular nem arredondar aqui. */
    feeCents: number;
  }>;

export type SplitPartStatus = "PENDING" | "CREDITED" | "FAILED";

export type SplitPart = Readonly<{
  role: SplitRole;
  recipientRef: string;
  allocationRef: string;
  amountCents: number;
  status: SplitPartStatus;
  creditedCents?: number;
  providerRef?: string;
}>;

export type SplitChargeResult = Readonly<{
  chargeId: string;
  status: ChargeStatus;
  parts: readonly SplitPart[];
}>;

export type TransferStatus = "PENDING" | "CONFIRMED" | "FAILED";

export type TransferResult = Readonly<{
  transferRef: string;
  status: TransferStatus;
  confirmedCents?: number;
}>;

export type RecoveryStatus = "PENDING" | "RECOVERED" | "FAILED";

export type RecoveryPart = Readonly<{
  role: SplitRole;
  recipientRef: string;
  amountCents: number;
  status: RecoveryStatus;
  recoveredCents?: number;
  recoveryRef?: string;
  /** Dado para a transação LOCAL do MESMO evento (03 liga ao model de hold); não é baixa por si. */
  holdReductionCents: number;
}>;

export type TransferBetweenRecipientsInput = Readonly<{
  tenantId: string;
  fromRecipientRef: string;
  toRecipientRef: string;
  amountCents: number;
  idempotencyKey: string;
}>;

export type RefundSplitInput = Readonly<{
  tenantId: string;
  chargeId: string;
  refundCents: number;
  idempotencyKey: string;
}>;

/** O que a homologação F0 comprovou por documentação oficial + sandbox; `describeSplitCapabilities()` o reflete. */
export type SplitCapabilities = Readonly<{
  provider: string;
  split: boolean;
  perRecipientConfirmation: boolean;
  transferBetweenRecipients: boolean;
  proportionalRefund: boolean;
  /** O que só credencial real de sandbox provaria; enquanto não provado, fica pendente (fail-closed). */
  pendingHomologation: readonly string[];
}>;

/**
 * Contrato irmão do split. O adaptador homologado (F2) o implementa ao lado de `PaymentProviderPort`. `CONFIRMED`
 * exige reconsulta e referência; `RECOVERED` exige referência da conta do próprio recebedor; `paid` global nunca vira
 * `CREDITED`.
 */
export interface SplitPaymentProviderPort {
  createSplitCharge(input: CreateSplitChargeInput): Promise<SplitChargeResult>;
  getSplitStatus(chargeId: string): Promise<SplitChargeResult>;
  transferBetweenRecipients(input: TransferBetweenRecipientsInput): Promise<TransferResult>;
  getTransferStatus(transferRef: string): Promise<TransferResult>;
  refundSplit(input: RefundSplitInput): Promise<readonly RecoveryPart[]>;
  getRefundStatus(chargeId: string, idempotencyKey: string): Promise<readonly RecoveryPart[]>;
  verifyWebhook(input: VerifyWebhookInput): Promise<VerifyWebhookResult>;
  describeSplitCapabilities(): SplitCapabilities;
}

// ─── Pré-condições executáveis (plano §5/§8 + R2.3) — puras, reusadas pelo adaptador (F2) e pelo serviço (F3) ──────

function isNonNegativeSafeInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isValidInputRole(role: SplitRole): role is SplitInputRole {
  return (SPLIT_INPUT_ROLES as readonly string[]).includes(role);
}

/**
 * Valida o pedido de split ANTES da rede: inteiros seguros não-negativos; nenhuma entrada `PLATFORM_MARGIN` (E-3);
 * `recipientRef` não vazia; e `Σ destinos + feeCents === amountCents` ao centavo, sem recálculo. Fail-closed por erro
 * tipado. Não decide dinheiro: só recusa um pedido que já nasce incoerente.
 */
export function assertValidSplitChargeInput(input: CreateSplitChargeInput): void {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new SplitAmountMismatchError();
  }
  if (!isNonNegativeSafeInt(input.feeCents)) {
    throw new SplitDestinationInvalidError("feeCents must be a non-negative safe integer");
  }
  if (input.destinations.length === 0) {
    throw new SplitDestinationInvalidError("at least one recipient destination is required");
  }
  let sum = 0;
  for (const destination of input.destinations) {
    if (!isValidInputRole(destination.role)) {
      // E-3: PLATFORM_MARGIN (ou qualquer papel não-terceiro) nunca é destino de entrada.
      throw new SplitDestinationInvalidError(`role ${destination.role} is not valid on input (margin travels in feeCents)`);
    }
    if (typeof destination.recipientRef !== "string" || destination.recipientRef.length === 0) {
      throw new SplitDestinationInvalidError("recipientRef must be a non-empty opaque reference");
    }
    if (!isNonNegativeSafeInt(destination.amountCents)) {
      throw new SplitDestinationInvalidError("destination amountCents must be a non-negative safe integer");
    }
    sum += destination.amountCents;
  }
  // Transporte sem recálculo: a soma transportada tem de fechar exatamente o valor cobrado (margem dentro de feeCents).
  if (sum + input.feeCents !== input.amountCents) {
    throw new SplitAmountMismatchError();
  }
}

/**
 * Checa, ANTES da rede, que todas as `recipientRef` dos destinos pertencem à organização autenticada. Fail-closed:
 * referência de outra organização → `SplitCrossTenantError`, sem nenhuma chamada ao provedor (CT-11-I2).
 */
export function assertDestinationsOwnedByTenant(
  destinations: readonly SplitDestination[],
  ownedRecipientRefs: ReadonlySet<string>,
): void {
  for (const destination of destinations) {
    if (!ownedRecipientRefs.has(destination.recipientRef)) {
      throw new SplitCrossTenantError();
    }
  }
}

/**
 * Checa, ANTES da rede, que a conta do recebedor está apta (ACTIVE/conta de split). Fail-closed:
 * `RecipientNotEligibleError`, sem chamada ao provedor (CT-11-03, cenário 4 de F0).
 */
export function assertRecipientEligible(recipientRef: string, eligibleRecipientRefs: ReadonlySet<string>): void {
  if (!eligibleRecipientRefs.has(recipientRef)) {
    throw new RecipientNotEligibleError();
  }
}

/**
 * Guarda de tenant para webhook/reconsulta: o tenant do recurso tem de ser o do ator autenticado. Fail-closed:
 * `SplitCrossTenantError`, nenhuma baixa (CT-11-I3). O tenant vem sempre do ator, nunca do corpo do evento.
 */
export function assertSameTenant(expectedTenantId: string, resourceTenantId: string | undefined): void {
  if (resourceTenantId === undefined || resourceTenantId !== expectedTenantId) {
    throw new SplitCrossTenantError();
  }
}

/**
 * `paid` GLOBAL nunca distribui sozinho: o split só é criado/confirmado na QUITAÇÃO (status `paid`). Parcial não
 * distribui (D12). Não converte ausência de `paidCents` em 0 (ver `resolvePaidCents`).
 */
export function shouldDistributeSplit(status: ChargeStatus): boolean {
  return status === "paid";
}

/**
 * `paidCents` ausente é DESCONHECIDO, nunca 0 nem o bruto (M39/CT-11-B1). Devolve `undefined` quando o provedor não
 * informou, para que o chamador trate como não-liquidado em vez de dividir com um zero inventado.
 */
export function resolvePaidCents(paidCents: number | undefined): number | undefined {
  if (paidCents === undefined) return undefined;
  if (!Number.isSafeInteger(paidCents) || paidCents < 0) return undefined;
  return paidCents;
}

// ─── Redação para resposta pública/auditoria (§10 + CT-11-I1) ─────────────────────────────────────────────────────

export type PublicSplitPart = Readonly<{
  role: SplitRole;
  amountCents: number;
  status: SplitPartStatus;
  creditedCents?: number;
}>;

export type PublicSplitView = Readonly<{
  chargeId: string;
  status: ChargeStatus;
  parts: readonly PublicSplitPart[];
}>;

/**
 * Vista pública do resultado: sem `recipientRef` (referência de conta do provedor), sem `allocationRef`/`providerRef`
 * opacos e sem `tenantId`. Só papel, valor e estado (CT-11-I1). É o que o DTO do 03 expõe e a auditoria registra.
 */
export function toPublicSplitView(result: SplitChargeResult): PublicSplitView {
  return {
    chargeId: result.chargeId,
    status: result.status,
    parts: result.parts.map((part) => {
      const base: { role: SplitRole; amountCents: number; status: SplitPartStatus; creditedCents?: number } = {
        role: part.role,
        amountCents: part.amountCents,
        status: part.status,
      };
      if (part.creditedCents !== undefined) base.creditedCents = part.creditedCents;
      return base;
    }),
  };
}

/**
 * Metadados de auditoria do split: allowlist fixa, nunca `recipientRef`/`tenantId`/token/corpo do provedor (§10,
 * padrão `dispatch-audit`). Só contagem e totais agregados, para a trilha append-only.
 */
export function toSplitAuditMetadata(result: SplitChargeResult): Readonly<Record<string, number | string>> {
  const creditedCents = result.parts.reduce((acc, part) => acc + (part.creditedCents ?? 0), 0);
  return {
    chargeId: result.chargeId,
    chargeStatus: result.status,
    partCount: result.parts.length,
    creditedCents,
  };
}
