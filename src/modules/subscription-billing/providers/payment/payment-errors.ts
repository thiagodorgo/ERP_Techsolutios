// B-ASS-08c1a (Emenda 2.1, D-2′) — erros da porta de pagamento que não são da camada HTTP.
//
//  - `provider_list_incomplete`: a listagem por referência não PROVOU que está completa (`hasMore === false`,
//    `totalCount` inteiro e igual ao tamanho da página). Fail-closed: sem essa prova a lista não vale, e o despacho
//    nunca cria cobrança a partir dela (reagenda a linha nova; a órfã volta depois de `OUTBOX_ORPHAN_MS` (10 min)).
//
// Fica fora de `providers/http/billing-errors.ts` de propósito: a união `BillingHttpErrorCode` é da camada HTTP e não
// muda neste bloco. O despacho lê o `.code` (o `errorCode` de `outbox.dispatcher.ts`), como de qualquer erro.

export class ProviderListIncompleteError extends Error {
  readonly code = "provider_list_incomplete" as const;

  constructor() {
    super("The provider list did not prove it is complete.");
    this.name = "ProviderListIncompleteError";
  }
}

/** Mais de uma cobrança do provedor com a mesma referência. O sistema não escolhe: a linha para e espera revisão. */
export class AmbiguousChargeReferenceError extends Error {
  readonly code = "ambiguous_charge_reference" as const;

  constructor() {
    super("More than one provider charge has the same reference.");
    this.name = "AmbiguousChargeReferenceError";
  }
}

/** Falta menos que a validade mínima do provedor. Repetir não resolve: a cobrança precisa ser emitida de novo. */
export class CheckoutWindowTooShortError extends Error {
  readonly code = "checkout_window_too_short" as const;

  constructor() {
    super("The charge expires too soon to open a Checkout.");
    this.name = "CheckoutWindowTooShortError";
  }
}

// B-LEG-M05-11 · F1 — erros fail-closed do contrato de split (plano §5; nomes finais declarados no diário do dev).
// Nenhum deles carrega corpo, token ou qualquer referência opaca do provedor na mensagem pública: só o bastante
// para o despacho/handler ler o `.code` e decidir, como em qualquer erro da porta.

/**
 * O provedor homologado NÃO comprovou uma capacidade obrigatória do split (criar split, confirmar crédito por
 * recebedor, transferir entre recebedores ou estornar proporcionalmente). Fail-closed: sem a prova a operação não sai
 * (D2 — split no provedor; a plataforma não guarda dinheiro de terceiros nem cai para repasse posterior).
 */
export class SplitCapabilityError extends Error {
  readonly code = "split_capability_unavailable" as const;

  constructor(capability: string) {
    super(`The provider did not prove the required split capability: ${capability}.`);
    this.name = "SplitCapabilityError";
  }
}

/**
 * Conta de recebedor não apta para a operação (não ACTIVE / sem conta de split no provedor). A checagem é ANTES da
 * rede: nenhuma chamada ao provedor é feita quando o recebedor não é elegível (Q5M05-04, cenário 4 de F0).
 */
export class RecipientNotEligibleError extends Error {
  readonly code = "recipient_not_eligible" as const;

  constructor() {
    super("The recipient account is not eligible for this split operation.");
    this.name = "RecipientNotEligibleError";
  }
}

/**
 * Reversão/estorno concluiu no global mas NÃO recuperou com referência por recebedor. Fail-closed (Q5M05-05): sucesso
 * global sem recuperação por destino é falha; a dívida fica aberta, nunca "marcada paga".
 */
export class RecoveryIncompleteError extends Error {
  readonly code = "recovery_incomplete" as const;

  constructor() {
    super("The split reversal did not recover every recipient with a provider reference.");
    this.name = "RecoveryIncompleteError";
  }
}

/**
 * A soma de TODOS os destinos (margem inclusa) + a tarifa real do provedor (`providerFeeCents`) não fecha o valor
 * cobrado, ou há inteiro inseguro. Validação ANTES da rede: o transporte nunca recalcula nem arredonda (o centavo
 * half-up vem pronto do 01/02).
 */
export class SplitAmountMismatchError extends Error {
  readonly code = "split_amount_mismatch" as const;

  constructor() {
    super("The split destinations plus fee do not add up to the charged amount.");
    this.name = "SplitAmountMismatchError";
  }
}

/**
 * Destino de split inválido: valor negativo, inteiro inseguro, `recipientRef` vazia, papel fora de
 * YARD/MANAGER/PLATFORM_MARGIN, ou `providerFeeCents` inválido (EM-PR894-A1A2: a margem é destino PLATFORM_MARGIN
 * próprio e a tarifa real do provedor viaja em `providerFeeCents` — campos distintos, nunca confundidos).
 */
export class SplitDestinationInvalidError extends Error {
  readonly code = "split_destination_invalid" as const;

  constructor(reason: string) {
    super(`Invalid split destination: ${reason}.`);
    this.name = "SplitDestinationInvalidError";
  }
}

/**
 * Recebedor/cobrança de OUTRA organização alcançado antes da rede, ou evento de webhook de outro tenant. Fail-closed:
 * nenhuma baixa, nenhuma chamada ao provedor (CT-11-I2/I3). O tenant vem sempre do ator autenticado, nunca do corpo.
 */
export class SplitCrossTenantError extends Error {
  readonly code = "split_cross_tenant" as const;

  constructor() {
    super("The split resource belongs to a different organization.");
    this.name = "SplitCrossTenantError";
  }
}
