// B-LEG-M05-11 · F1 — a PORTA IRMÃ do split (plano §5 + EMENDA R2.3). É irmã de `PaymentProviderPort`, NÃO a
// estende: a porta existente é implementada por `asaas.adapter.ts` e por 5 testes `ass-08*` que quebrariam com
// qualquer membro obrigatório novo. O adaptador homologado (F2) passa a implementar as DUAS. Nada aqui toca a rede.
//
// Dinheiro só em centavos inteiros (`payment-money.ts`); o contrato TRANSPORTA os destinos de TERCEIROS (YARD/MANAGER)
// já calculados pelo 01/02, sem re-arredondar. A MARGEM (destino PLATFORM_MARGIN) é RECALCULADA pela regra executável
// (§1 da EMENDA EM-M0511-MARGEM-BASE) para VALIDAR fail-closed antes da rede. Referências de conta do provedor
// (`recipientRef`) são OPACAS e nunca saem em resposta pública ou auditoria (§10). `tenantId` é interno
// (claims/contexto de job), nunca vindo do corpo do cliente.
//
// DOIS CARREGADORES DISTINTOS (EM-PR894-A1A2, conserto de A1 — revoga a leitura única E-3): a TARIFA real do provedor e
// a MARGEM da plataforma nunca compartilham campo.
//   - TARIFA do provedor → `providerFeeCents` (inteiro ≥ 0): o corte efetivo por transação devolvido/cobrado pelo
//     provedor (plano §2); transportado, nunca recalculado. NÃO é recebedor — não vira parte de split.
//   - MARGEM da plataforma → destino `PLATFORM_MARGIN` em `destinations`, com `recipientRef` da conta de split PRÓPRIA
//     da plataforma (não do tenant). Base = VALOR DEVIDO (YARD + MANAGER); `roundHalfUp(devido × percentual/100)`, com
//     percentual em string decimal 0–100 (≤ 6 casas). Vazio/nulo/0 → margem 0. Só o pagador soma a margem; terceiros
//     ficam intactos (EM-M0511-MARGEM-BASE §1).
// Invariante de soma (DECLARADO, cenário do dono Sr. João — pátio 73,60 + gestora 25,40 + tarifa 1,00 + plataforma 0,00
// = 100,00): `Σ(destinos, inclusive PLATFORM_MARGIN).amountCents + providerFeeCents === amountCents`.
// ROTEAMENTO/TITULARIDADE (E-1): a conta de margem é da PLATAFORMA, logo `assertDestinationsOwnedByTenant` ISENTA o
// destino PLATFORM_MARGIN da checagem de propriedade do tenant (senão a margem legítima cairia em cross-tenant). A
// titularidade da conta de margem e a resolução/dedup de `recipientRef` são do servidor (F3); no transporte (F1) os
// `recipientRef` chegam opacos e NÃO são deduplicados aqui.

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

/** Papéis aceitos numa ENTRADA de `destinations` (EM-PR894-A1A2: a margem é destino PLATFORM_MARGIN próprio, não tarifa). */
export const SPLIT_INPUT_ROLES = ["YARD", "MANAGER", "PLATFORM_MARGIN"] as const;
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
    /** Recebedores de terceiros (YARD, MANAGER) E o destino PLATFORM_MARGIN da plataforma (EM-PR894-A1A2). */
    destinations: readonly SplitDestination[];
    /** TARIFA real do provedor (o corte dele). Inteiro ≥ 0; vem pronta do provedor — não recalcular nem arredondar. */
    providerFeeCents: number;
    /** VALOR DEVIDO (YARD + MANAGER) em centavos inteiros ≥ 0. BASE da margem — nunca o valor pago nem a tarifa. */
    serviceDueCents: number;
    /**
     * Percentual da margem da plataforma como string decimal canônica de 0 a 100, no máximo 6 casas
     * (compatível com Decimal(9,6)). Vazio/nulo → sem margem. NUNCA `number` fracionário.
     */
    platformMarginPercentage: string | null;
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

/** Denominador da taxa em milionésimos de ponto percentual (10^8): percentual com até 6 casas → ×10^6; metade = 0,5 centavo. */
const RATE_DENOMINATOR = 100_000_000n;
/** Metade do denominador: o half-up acrescenta 0,5 centavo antes da divisão inteira (exatamente 0,5 sobe; abaixo desce). */
const HALF_UP = 50_000_000n;
/** Forma canônica do percentual: 1–3 dígitos inteiros e, opcionalmente, 1–6 casas decimais. */
const PLATFORM_MARGIN_PERCENTAGE_PATTERN = /^(\d{1,3})(?:\.(\d{1,6}))?$/;

/**
 * Margem da plataforma pela regra executável EM-M0511-MARGEM-BASE §1, EXATA e sem float: converte o percentual
 * (string decimal canônica) para milionésimos de ponto percentual (`rateMicros`) e aplica half-up em BigInt sobre o
 * VALOR DEVIDO (`serviceDueCents`). Nunca sobre o valor pago nem sobre a tarifa. Vazio/nulo → 0 (sem percentual
 * padrão). Percentual > 100, precisão > 6 ou base inválida → fail-closed (`SplitDestinationInvalidError`). O resultado
 * tem de caber em `Number.isSafeInteger`; margem acima disso recusa.
 */
export function calculatePlatformMarginCents(
  serviceDueCents: number,
  platformMarginPercentage: string | null | undefined,
): number {
  if (!Number.isSafeInteger(serviceDueCents) || serviceDueCents < 0) {
    throw new SplitDestinationInvalidError("serviceDueCents must be a non-negative safe integer");
  }
  if (platformMarginPercentage === null || platformMarginPercentage === undefined || platformMarginPercentage === "") {
    return 0;
  }
  if (typeof platformMarginPercentage !== "string") {
    throw new SplitDestinationInvalidError("platformMarginPercentage must be a canonical decimal string");
  }
  const match = PLATFORM_MARGIN_PERCENTAGE_PATTERN.exec(platformMarginPercentage);
  if (match === null) {
    throw new SplitDestinationInvalidError(
      "platformMarginPercentage must be a decimal between 0 and 100 with at most 6 decimal places",
    );
  }
  const whole = match[1];
  const fractional = match[2] ?? "";
  const rateMicros = BigInt(whole) * 1_000_000n + BigInt(fractional.padEnd(6, "0"));
  if (rateMicros > 100_000_000n) {
    throw new SplitDestinationInvalidError("platformMarginPercentage must not exceed 100");
  }
  const margin = (BigInt(serviceDueCents) * rateMicros + HALF_UP) / RATE_DENOMINATOR;
  if (margin > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new SplitDestinationInvalidError("platform margin exceeds Number.MAX_SAFE_INTEGER");
  }
  return Number(margin);
}

/**
 * Valida o pedido de split ANTES da rede: inteiros seguros não-negativos; papel de entrada válido (YARD/MANAGER/
 * PLATFORM_MARGIN); `recipientRef` não vazia; e as duas igualdades monetárias da regra executável (EM-M0511-MARGEM-
 * BASE §1): `YARD+MANAGER === serviceDueCents` (a margem nunca sai de terceiros) e `PLATFORM_MARGIN === margem
 * calculada` (ausente/zero somente quando a margem calculada for zero). Fecha com `Σ(destinos, inclusive
 * PLATFORM_MARGIN) + providerFeeCents === amountCents`. Fail-closed por erro tipado. A margem (destino PLATFORM_MARGIN)
 * e a tarifa do provedor (`providerFeeCents`) são campos distintos — nunca se confundem (EM-PR894-A1A2, conserto de A1).
 */
export function assertValidSplitChargeInput(input: CreateSplitChargeInput): void {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new SplitAmountMismatchError();
  }
  if (!isNonNegativeSafeInt(input.providerFeeCents)) {
    throw new SplitDestinationInvalidError("providerFeeCents must be a non-negative safe integer");
  }
  if (input.destinations.length === 0) {
    throw new SplitDestinationInvalidError("at least one recipient destination is required");
  }

  // MARGEM esperada pela regra §1 (recalculada para VALIDAR); também valida `serviceDueCents` e o percentual.
  const expectedMarginCents = calculatePlatformMarginCents(input.serviceDueCents, input.platformMarginPercentage);

  let thirdPartyCents = 0;
  let sum = 0;
  let marginCents = 0;
  let hasMarginDestination = false;
  for (const destination of input.destinations) {
    if (!isValidInputRole(destination.role)) {
      throw new SplitDestinationInvalidError(`role ${destination.role} is not a valid split input role`);
    }
    if (typeof destination.recipientRef !== "string" || destination.recipientRef.length === 0) {
      throw new SplitDestinationInvalidError("recipientRef must be a non-empty opaque reference");
    }
    if (!isNonNegativeSafeInt(destination.amountCents)) {
      throw new SplitDestinationInvalidError("destination amountCents must be a non-negative safe integer");
    }
    sum += destination.amountCents;
    if (destination.role === "YARD" || destination.role === "MANAGER") {
      thirdPartyCents += destination.amountCents;
    } else if (destination.role === "PLATFORM_MARGIN") {
      if (hasMarginDestination) {
        throw new SplitDestinationInvalidError("PLATFORM_MARGIN may only appear once");
      }
      hasMarginDestination = true;
      marginCents = destination.amountCents;
    }
  }

  // YARD + MANAGER = serviceDueCents: a margem nunca reduz nem aumenta as partes de pátio/gestora.
  if (thirdPartyCents !== input.serviceDueCents) {
    throw new SplitAmountMismatchError();
  }
  // PLATFORM_MARGIN = margem calculada; ausente/zero somente quando a margem calculada for zero.
  if (marginCents !== expectedMarginCents) {
    throw new SplitAmountMismatchError();
  }
  // Transporte: Σ de TODOS os destinos (margem inclusa) + a tarifa real do provedor fecha o bruto cobrado.
  if (sum + input.providerFeeCents !== input.amountCents) {
    throw new SplitAmountMismatchError();
  }
}

/**
 * Checa, ANTES da rede, que todas as `recipientRef` dos destinos de TERCEIROS pertencem à organização autenticada.
 * Fail-closed: referência de outra organização → `SplitCrossTenantError`, sem nenhuma chamada ao provedor (CT-11-I2).
 *
 * E-1 (EM-PR894-A1A2): o destino PLATFORM_MARGIN é da PLATAFORMA, não do tenant — por isso é ISENTO desta checagem
 * (senão uma margem legítima cairia em falso cross-tenant). A titularidade da conta de margem é garantida pelo
 * servidor (F3), que resolve/valida o `recipientRef` da plataforma fora do conjunto do tenant.
 */
export function assertDestinationsOwnedByTenant(
  destinations: readonly SplitDestination[],
  ownedRecipientRefs: ReadonlySet<string>,
): void {
  for (const destination of destinations) {
    if (destination.role === "PLATFORM_MARGIN") continue; // conta da plataforma, não do tenant (E-1)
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
 * Guarda de distribuição fail-closed (EM-PR894-A1A2, conserto de A2): o split só distribui na QUITAÇÃO (`paid`) E com
 * `paidCents` CONHECIDO e EXATAMENTE igual ao esperado. `paid` global sozinho nunca basta. Fail-closed por construção:
 *   - status ≠ `paid` → false (parcial/pendente não distribui — D12);
 *   - `expectedAmountCents` não-inteiro/≤ 0 → false;
 *   - `paidCents` ausente/nulo/não-inteiro/negativo → false (`resolvePaidCents` devolve `undefined`);
 *   - pago divergente do esperado (parcial X-1 OU sobra X+1) → false; só a quitação exata distribui.
 * Sobra de pagamento nunca é auto-distribuída: a divergência fica para conferência do 03, nunca absorvida.
 */
export function shouldDistributeSplit(
  status: ChargeStatus,
  paidCents: number | undefined,
  expectedAmountCents: number,
): boolean {
  if (status !== "paid") return false;
  if (!Number.isSafeInteger(expectedAmountCents) || expectedAmountCents <= 0) return false;
  const resolved = resolvePaidCents(paidCents);
  if (resolved === undefined) return false;
  return resolved === expectedAmountCents;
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
