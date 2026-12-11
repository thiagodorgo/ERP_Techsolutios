import { randomUUID } from "node:crypto";

import type {
  PayoutRecipient,
  PayoutRule,
  PayoutRuleScope,
  PayoutScope,
} from "./payout.types.js";

export type CreatePayoutRecipientRecord = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly displayName: string;
  readonly paymentAccountRef?: string;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type CreatePayoutDraftRecord = PayoutScope & {
  readonly recipientId: string;
  readonly percentage: string;
  readonly reason: string;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type ActivatePayoutDraftRecord = {
  readonly tenantId: string;
  readonly draftRuleId: string;
  readonly reason: string;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export interface PayoutRepository {
  createRecipient(input: CreatePayoutRecipientRecord): Promise<PayoutRecipient>;
  confirmRecipientAccount(
    tenantId: string,
    recipientId: string,
    paymentAccountRef: string | undefined,
    actorId: string,
    occurredAt: Date,
  ): Promise<PayoutRecipient | undefined>;
  findRecipient(tenantId: string, recipientId: string): Promise<PayoutRecipient | undefined>;
  createDraftRule(input: CreatePayoutDraftRecord): Promise<PayoutRule>;
  findRule(tenantId: string, ruleId: string): Promise<PayoutRule | undefined>;
  getActiveRule(scope: PayoutScope): Promise<PayoutRule | undefined>;
  activateDraftRule(input: ActivatePayoutDraftRecord): Promise<PayoutRule | undefined>;
}

const scopeKey = (scope: PayoutScope): string =>
  [scope.tenantId, scope.yardId, scope.scope, scope.yardPriceSheetId ?? "", scope.priceSheetItemId ?? ""].join(":");

export class InMemoryPayoutRepository implements PayoutRepository {
  private readonly recipients = new Map<string, PayoutRecipient>();
  private readonly rules = new Map<string, PayoutRule>();

  async createRecipient(input: CreatePayoutRecipientRecord): Promise<PayoutRecipient> {
    const row: PayoutRecipient = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardId: input.yardId,
      displayName: input.displayName,
      status: "PENDING_ACCOUNT",
      paymentAccountRef: input.paymentAccountRef,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: input.occurredAt,
      updatedAt: input.occurredAt,
    };
    this.recipients.set(row.id, row);
    return row;
  }

  async confirmRecipientAccount(
    tenantId: string,
    recipientId: string,
    paymentAccountRef: string | undefined,
    actorId: string,
    occurredAt: Date,
  ): Promise<PayoutRecipient | undefined> {
    const current = this.recipients.get(recipientId);
    if (!current || current.tenantId !== tenantId) return undefined;
    const confirmed: PayoutRecipient = {
      ...current,
      status: "ACTIVE",
      paymentAccountRef: paymentAccountRef ?? current.paymentAccountRef,
      accountConfirmedAt: occurredAt,
      updatedBy: actorId,
      updatedAt: occurredAt,
    };
    this.recipients.set(recipientId, confirmed);
    return confirmed;
  }

  async findRecipient(tenantId: string, recipientId: string): Promise<PayoutRecipient | undefined> {
    const recipient = this.recipients.get(recipientId);
    return recipient?.tenantId === tenantId ? recipient : undefined;
  }

  async createDraftRule(input: CreatePayoutDraftRecord): Promise<PayoutRule> {
    const row: PayoutRule = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardId: input.yardId,
      scope: input.scope,
      yardPriceSheetId: input.yardPriceSheetId,
      priceSheetItemId: input.priceSheetItemId,
      recipientId: input.recipientId,
      percentage: input.percentage,
      status: "DRAFT",
      version: 0,
      reason: input.reason,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: input.occurredAt,
      updatedAt: input.occurredAt,
    };
    this.rules.set(row.id, row);
    return row;
  }

  async findRule(tenantId: string, ruleId: string): Promise<PayoutRule | undefined> {
    const rule = this.rules.get(ruleId);
    return rule?.tenantId === tenantId ? rule : undefined;
  }

  async getActiveRule(scope: PayoutScope): Promise<PayoutRule | undefined> {
    const key = scopeKey(scope);
    return [...this.rules.values()].find((rule) => rule.status === "ACTIVE" && scopeKey(rule) === key);
  }

  async activateDraftRule(input: ActivatePayoutDraftRecord): Promise<PayoutRule | undefined> {
    const draft = await this.findRule(input.tenantId, input.draftRuleId);
    if (!draft) return undefined;
    const active = await this.getActiveRule(draft);
    const archivedAt = input.occurredAt;
    if (active) {
      this.rules.set(active.id, {
        ...active,
        status: "ARCHIVED",
        effectiveTo: archivedAt,
        updatedBy: input.actorId,
        updatedAt: archivedAt,
      });
    }
    this.rules.set(draft.id, {
      ...draft,
      status: "ARCHIVED",
      updatedBy: input.actorId,
      updatedAt: archivedAt,
    });
    const activated: PayoutRule = {
      ...draft,
      id: randomUUID(),
      status: "ACTIVE",
      version: (active?.version ?? 0) + 1,
      supersedesRuleId: active?.id,
      reason: input.reason,
      confirmedBy: input.actorId,
      confirmedAt: input.occurredAt,
      effectiveFrom: input.occurredAt,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: input.occurredAt,
      updatedAt: input.occurredAt,
    };
    this.rules.set(activated.id, activated);
    return activated;
  }

  listRules(tenantId: string): readonly PayoutRule[] {
    return [...this.rules.values()].filter((rule) => rule.tenantId === tenantId);
  }

  findActiveByParts(
    tenantId: string,
    yardId: string,
    scope: PayoutRuleScope,
    priceSheetItemId?: string,
  ): PayoutRule | undefined {
    return [...this.rules.values()].find(
      (rule) =>
        rule.tenantId === tenantId &&
        rule.yardId === yardId &&
        rule.scope === scope &&
        rule.priceSheetItemId === priceSheetItemId &&
        rule.status === "ACTIVE",
    );
  }
}
