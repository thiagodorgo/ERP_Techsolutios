import type { Permission } from "../core-saas/permissions/catalog.js";

// B-LEG-M03-01 — contrato versionado das portas do M03. Os blocos seguintes implementam
// os fluxos ainda planejados; este arquivo impede que erro, idempotência ou gate mudem em silêncio.
export const M03_CONTRACT_VERSION = "m03_access@2026-12-16.b-leg-m03-06a" as const;

export const M03_SCREEN_PERMISSIONS = {
  billingCatalog: "screen:billing_catalog",
  charges: "screen:impound_charges",
  settlement: "screen:impound_settlement",
  onlinePayment: "screen:impound_online_payment",
  financialReceipt: "screen:financial_receipt_detail",
  ownerPortalPayment: "screen:owner_portal_payment",
} as const satisfies Record<string, Permission>;

export const M03_POWER_PERMISSIONS = {
  project: "charging:project",
  reverseSettlement: "charging:reverse_settlement",
  cancelPayment: "impound_payments:cancel",
  readPayment: "impound_payments:read",
  requeryPayment: "impound_payments:requery",
  readFinancialArchive: "legacy_archive:read_financial",
} as const satisfies Record<string, Permission>;

type M03FlowContract = {
  readonly implementation: "active" | "planned";
  readonly errorCodes: readonly string[];
  readonly idempotency: "resource_state" | "tenant_actor_client_action" | "provider_event";
};

export const M03_FLOW_CONTRACTS = {
  // B-LEG-M09-03b — acionamento de remoção com preço da tarifa e idempotência tenant+client_action_id.
  "007": {
    implementation: "active",
    errorCodes: [
      "client_action_id_reused",
      "process_not_found",
      "removal_already_charged",
      "removal_manual_closed",
      "removal_service_catalog_unresolved",
      "tariff_not_found_for_service",
    ],
    idempotency: "resource_state",
  },
  // B-LEG-M03-03b — memória de cálculo com pago/saldo do servidor e a simulação por data (R-8, R-9).
  "012": {
    implementation: "active",
    errorCodes: ["process_not_found", "as_of_in_past"],
    idempotency: "resource_state",
  },
  "013": {
    implementation: "planned",
    errorCodes: ["active_restriction", "release_not_allowed"],
    idempotency: "resource_state",
  },
  // B-LEG-M03-04a — a quitação vira ATO de dinheiro com corpo obrigatório (conta/meio/valor/confirmação +
  // client_action_id): idempotência passa a tenant_actor_client_action (replay devolve o recibo original;
  // mesma chave com corpo diverso → duplicate_action) e o catálogo de erros cresce com os códigos do ato.
  "015": {
    implementation: "active",
    errorCodes: [
      "account_inactive",
      "amount_mismatch",
      // B-J4 — quitar em dinheiro no balcão exige o caixa do pátio aberto.
      "cash_session_required",
      "cheque_required",
      "currency_mismatch",
      "duplicate_action",
      "invalid_account_reference",
      "invalid_charge_selection",
      "ledger_conflict_retry",
      "no_pending_charges",
      "period_closed",
      "process_not_found",
      "settlement_reversed", // B-LEG-M03-08a — repetição de uma quitação já estornada
      // B-LEG-M03-09a — a fronteira de pagamento da quitação manual (financeiro-031 só histórico; cartão hospedado).
      "grouped_multimeans_historical_only",
      "hosted_checkout_required", // M03-09 manual boundary contract
      // B-FECHA-BALCAO-QUITACAO-TELA — a data do pagamento e as recusas que a prévia repete do ato.
      "settlement_date_in_future",
      "settlement_date_before_freeze",
      "settlement_cash_date_not_today", // C1c — dinheiro só com a data de hoje
      "settle_after_auction_list",
      "legacy_billed_period_unconfirmed",
    ],
    idempotency: "tenant_actor_client_action",
  },
  "017": {
    implementation: "active",
    // B-LEG-M03-05a — a criação da intenção de cobrança on-line está ATIVA: a mesma chave devolve a intenção
    // original (replay) e a reutilização em outro processo é recusada (client_action_id_reused).
    // B-LEG-M03-09a — a mesma fronteira (checkout hospedado; sem baixa agrupada multimeio).
    errorCodes: [
      "channel_disabled",
      "payment_mode_unset",
      "grouped_multimeans_historical_only",
      "hosted_checkout_required",
      "client_action_id_reused",
    ],
    idempotency: "tenant_actor_client_action",
  },
  "018": {
    // B-LEG-M03-06a — ingresso durável do evento do provedor (taxa de pátio): ativo para o recebimento e a entrega na fila
    // durável; a quitação financeira ainda é da 05b (não é parte deste fluxo).
    implementation: "active",
    errorCodes: ["invalid_provider_signature", "provider_event_out_of_order"],
    idempotency: "provider_event",
  },
  "019": {
    implementation: "planned",
    errorCodes: ["payment_not_found", "provider_unavailable"],
    idempotency: "tenant_actor_client_action",
  },
  "020": {
    implementation: "planned",
    errorCodes: ["payment_already_open", "previous_payment_not_closed"],
    idempotency: "tenant_actor_client_action",
  },
  "021": {
    implementation: "planned",
    errorCodes: ["invalid_provider_signature", "provider_event_out_of_order"],
    idempotency: "provider_event",
  },
  "022": {
    implementation: "planned",
    errorCodes: ["payment_method_unavailable"],
    idempotency: "tenant_actor_client_action",
  },
  "023": {
    // B-LEG-M03-08a — estorno da quitação com o veículo no pátio (a saída já registrada é a fatia 08b).
    implementation: "active",
    errorCodes: [
      "duplicate_action",
      "entry_reconciled",
      "fiscal_rito_required",
      "period_closed",
      "reversal_needs_daily_review",
      "reversal_not_allowed",
      "settlement_already_reversed",
      "settlement_not_found",
      "settlement_state_changed",
      "settlement_title_changed",
    ],
    idempotency: "tenant_actor_client_action",
  },
  "025": {
    implementation: "active",
    errorCodes: ["charges_not_settled", "release_not_allowed"],
    idempotency: "resource_state",
  },
  "034": {
    implementation: "planned",
    errorCodes: ["invalid_adjustment", "process_not_found"],
    idempotency: "resource_state",
  },
  // B-LEG-M03-03c — composição de entrada com recibo e trava de custódia (R-4, R-5 e R-7).
  "006": {
    implementation: "active",
    errorCodes: [
      "no_charge_items", "exemption_with_items", "zero_quantity", "quantity_below_allowance",
      "invalid_unit_amount", "invalid_quantity", "daily_item_is_engine_only", "no_current_tariff",
      "billing_mode_unset", "removal_already_charged", "idempotency_key_reused",
      "entry_composition_already_registered", "entry_composition_missing", "process_not_found",
    ],
    idempotency: "tenant_actor_client_action",
  },
} as const satisfies Record<string, M03FlowContract>;

export const M03_INTERNAL_ERROR_RESPONSE = {
  status: 403,
  code: "FORBIDDEN",
  reason: "permission_required",
} as const;
