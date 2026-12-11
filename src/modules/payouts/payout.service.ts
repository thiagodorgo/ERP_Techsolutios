import type { PayoutRepository } from "./payout.repository.js";
import {
  PayoutError,
  type PayoutActor,
  type PayoutRecipient,
  type PayoutRule,
  type PayoutRuleScope,
} from "./payout.types.js";

type RecipientInput = {
  readonly yardId: string;
  readonly displayName: string;
  readonly paymentAccountRef?: string;
};

type DraftRuleInput = {
  readonly yardId: string;
  readonly scope: PayoutRuleScope;
  readonly yardPriceSheetId?: string;
  readonly priceSheetItemId?: string;
  readonly recipientId: string;
  readonly percentage: string;
  readonly reason: string;
};

type ActiveRuleQuery = {
  readonly yardId: string;
  readonly scope: PayoutRuleScope;
  readonly yardPriceSheetId?: string;
  readonly priceSheetItemId?: string;
};

export class PayoutService {
  constructor(
    private readonly repository: PayoutRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async createRecipient(actor: PayoutActor, input: RecipientInput): Promise<PayoutRecipient> {
    const yardId = requiredUuid(input.yardId, "yardId");
    const displayName = requiredText(input.displayName, "displayName", 160);
    const paymentAccountRef = optionalOpaqueRef(input.paymentAccountRef);
    return this.repository.createRecipient({
      tenantId: actor.tenantId,
      yardId,
      displayName,
      paymentAccountRef,
      actorId: actor.userId,
      occurredAt: this.clock(),
    });
  }

  async confirmRecipientAccount(
    actor: PayoutActor,
    recipientId: string,
    paymentAccountRef?: string,
  ): Promise<PayoutRecipient> {
    const id = requiredUuid(recipientId, "recipientId");
    const current = await this.repository.findRecipient(actor.tenantId, id);
    if (!current) throw notFound("recipient_not_found");
    const accountRef = optionalOpaqueRef(paymentAccountRef) ?? current.paymentAccountRef;
    if (!accountRef) {
      throw new PayoutError(422, "payment_account_required", "A payment account is required before activation.");
    }
    const confirmed = await this.repository.confirmRecipientAccount(
      actor.tenantId,
      id,
      accountRef,
      actor.userId,
      this.clock(),
    );
    if (!confirmed) throw notFound("recipient_not_found");
    return confirmed;
  }

  async createDraftRule(actor: PayoutActor, input: DraftRuleInput): Promise<PayoutRule> {
    const yardId = requiredUuid(input.yardId, "yardId");
    const recipientId = requiredUuid(input.recipientId, "recipientId");
    const scope = parseScope(input.scope);
    const yardPriceSheetId = optionalUuid(input.yardPriceSheetId, "yardPriceSheetId");
    const priceSheetItemId = optionalUuid(input.priceSheetItemId, "priceSheetItemId");
    assertScopeReferences(scope, yardPriceSheetId, priceSheetItemId);
    const recipient = await this.repository.findRecipient(actor.tenantId, recipientId);
    if (!recipient || recipient.yardId !== yardId) throw notFound("recipient_not_found");
    return this.repository.createDraftRule({
      tenantId: actor.tenantId,
      yardId,
      scope,
      yardPriceSheetId,
      priceSheetItemId,
      recipientId,
      percentage: normalizePercentage(input.percentage),
      reason: requiredText(input.reason, "reason", 500),
      actorId: actor.userId,
      occurredAt: this.clock(),
    });
  }

  async activateDraftRule(
    actor: PayoutActor,
    draftRuleId: string,
    input: { readonly reason: string },
  ): Promise<PayoutRule> {
    const id = requiredUuid(draftRuleId, "draftRuleId");
    const draft = await this.repository.findRule(actor.tenantId, id);
    if (!draft || draft.status !== "DRAFT") throw notFound("draft_rule_not_found");
    const recipient = await this.repository.findRecipient(actor.tenantId, draft.recipientId);
    if (
      !recipient ||
      recipient.yardId !== draft.yardId ||
      recipient.status !== "ACTIVE" ||
      !recipient.paymentAccountRef ||
      !recipient.accountConfirmedAt
    ) {
      throw new PayoutError(422, "recipient_not_eligible", "The recipient must have a confirmed active account.");
    }
    const active = await this.repository.activateDraftRule({
      tenantId: actor.tenantId,
      draftRuleId: id,
      reason: requiredText(input.reason, "reason", 500),
      actorId: actor.userId,
      occurredAt: this.clock(),
    });
    if (!active) throw notFound("draft_rule_not_found");
    return active;
  }

  async getActiveRule(actor: Pick<PayoutActor, "tenantId">, query: ActiveRuleQuery): Promise<PayoutRule | null> {
    const scope = parseScope(query.scope);
    const yardPriceSheetId = optionalUuid(query.yardPriceSheetId, "yardPriceSheetId");
    const priceSheetItemId = optionalUuid(query.priceSheetItemId, "priceSheetItemId");
    assertScopeReferences(scope, yardPriceSheetId, priceSheetItemId);
    return (
      (await this.repository.getActiveRule({
        tenantId: actor.tenantId,
        yardId: requiredUuid(query.yardId, "yardId"),
        scope,
        yardPriceSheetId,
        priceSheetItemId,
      })) ?? null
    );
  }
}

export function normalizePercentage(value: string): string {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/.test(value)) {
    throw new PayoutError(422, "invalid_percentage", "Percentage must be an exact decimal from 0 to 100.");
  }
  const [whole, fraction = ""] = value.split(".");
  if (BigInt(whole) > 100n || (whole === "100" && /[1-9]/.test(fraction))) {
    throw new PayoutError(422, "invalid_percentage", "Percentage must be an exact decimal from 0 to 100.");
  }
  return `${whole}.${fraction.padEnd(6, "0")}`;
}

function parseScope(value: string): PayoutRuleScope {
  if (value !== "YARD" && value !== "YARD_ITEM") {
    throw new PayoutError(422, "invalid_scope", "Payout scope is invalid.");
  }
  return value;
}

function assertScopeReferences(
  scope: PayoutRuleScope,
  yardPriceSheetId: string | undefined,
  priceSheetItemId: string | undefined,
): void {
  const itemScopeIsComplete = yardPriceSheetId !== undefined && priceSheetItemId !== undefined;
  if ((scope === "YARD" && (yardPriceSheetId || priceSheetItemId)) || (scope === "YARD_ITEM" && !itemScopeIsComplete)) {
    throw new PayoutError(422, "invalid_scope_reference", "Payout scope references are inconsistent.");
  }
}

function requiredUuid(value: string, field: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new PayoutError(422, `invalid_${field}`, `${field} must be a UUID.`);
  }
  return value.toLowerCase();
}

function optionalUuid(value: string | undefined, field: string): string | undefined {
  return value === undefined ? undefined : requiredUuid(value, field);
}

function requiredText(value: string, field: string, maxLength: number): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized || normalized.length > maxLength) {
    throw new PayoutError(422, `invalid_${field}`, `${field} is required and must have at most ${maxLength} characters.`);
  }
  return normalized;
}

function optionalOpaqueRef(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > 255) {
    throw new PayoutError(422, "invalid_payment_account", "Payment account reference is invalid.");
  }
  return normalized;
}

function notFound(reason: string): PayoutError {
  return new PayoutError(404, reason, "Payout resource was not found.");
}
