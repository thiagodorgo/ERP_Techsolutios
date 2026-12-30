import { randomUUID } from "node:crypto";

import { activatedRuleId, assertActivationVigency, assertExpectedActiveRule, assertHistoricalDraftMayActivate, isHistoricalDraft } from "./payout-activation.js";
import { carryProfileEntries, payoutRuleShares } from "./payout-shares.js";
import { PayoutError } from "./payout.types.js";
import type {
  PayoutRecipient,
  PayoutRule,
  PayoutRuleScope,
  PayoutScope,
  PayoutRuleView,
  YardPayoutProfile,
  YardPayoutReceiptMode,
} from "./payout.types.js";

export type CreatePayoutRecipientRecord = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly displayName: string;
  readonly effectiveFrom?: Date;
  readonly paymentAccountRef?: string;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type CreatePayoutDraftRecord = PayoutScope & {
  readonly recipientId: string;
  readonly percentage: string;
  readonly reason: string;
  readonly effectiveFrom?: Date;
  readonly actorId: string;
  readonly occurredAt: Date;
};

// B-LEG-M05-05 F2 — publicação é a única porta de gravação do perfil; as shares chegam cruas e o
// repositório herda data de entrada/ordem de registro via carryProfileEntries dentro da mesma transação.
export type PublishYardPayoutProfileRecord = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly receiptMode: YardPayoutReceiptMode;
  readonly shares: readonly { readonly recipientId: string; readonly percentage: string }[];
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type CreateDraftRuleFromProfileRecord = PayoutScope & {
  readonly profileId: string;
  readonly reason: string;
  readonly effectiveFrom?: Date;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type PayoutRecipientWriteOptions = {
  readonly requireUniqueActiveName?: boolean;
  readonly effectiveFrom?: Date;
};

export type ActivatePayoutDraftRecord = {
  readonly yardPercentage?: string;
  readonly tenantId: string;
  readonly draftRuleId: string;
  readonly reason: string;
  readonly actorId: string;
  /** Regra vigente que a pessoa viu (`null` = nenhuma). Outra em vigor na hora da troca = 409, sem escrita. */
  readonly expectedActiveRuleId?: string | null;
  /**
   * Relogio da troca. O repositorio le o instante DEPOIS de pegar a trava de escopo e a versao vigente,
   * dentro da transacao: lido antes, quem entra em segundo na trava pode arquivar a versao vigente com um
   * `effective_to` anterior ao `effective_from` dela (vigencia invertida e sobreposta, A-01).
   */
  readonly now: () => Date;
};

export interface PayoutRepository {
  listDuplicateRecipients(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]>;
  listRecipientsMissingVigency(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]>;
  recipientNameExists(tenantId: string, yardId: string, name: string, exceptId?: string): Promise<boolean>;
  updateRecipientVigency(tenantId: string, recipientId: string, effectiveFrom: Date, actorId: string, occurredAt: Date): Promise<PayoutRecipient | undefined>;
  createRecipient(input: CreatePayoutRecipientRecord, options?: PayoutRecipientWriteOptions): Promise<PayoutRecipient>;
  confirmRecipientAccount(
    tenantId: string,
    recipientId: string,
    paymentAccountRef: string | undefined,
    actorId: string,
    occurredAt: Date,
    expectedYardId?: string,
    options?: PayoutRecipientWriteOptions,
  ): Promise<PayoutRecipient | undefined>;
  findRecipient(tenantId: string, recipientId: string): Promise<PayoutRecipient | undefined>;
  listRecipientsForYard(tenantId: string, yardId: string): Promise<PayoutRecipient[]>;
  createDraftRule(input: CreatePayoutDraftRecord): Promise<PayoutRule>;
  findRule(tenantId: string, ruleId: string): Promise<PayoutRule | undefined>;
  listDraftRulesMissingVigency(tenantId: string, yardId: string): Promise<PayoutRule[]>;
  getActiveRule(scope: PayoutScope): Promise<PayoutRule | undefined>;
  /** Versões que valeram ou valem no pátio, da mais nova para a mais antiga. Rascunho arquivado nunca valeu e não entra. */
  listRuleHistory(tenantId: string, yardId: string): Promise<PayoutRule[]>;
  /** Completa regras já recortadas pelo serviço com as partes, o item e quem confirmou, na ordem recebida. */
  describeRules(tenantId: string, rules: readonly PayoutRule[]): Promise<PayoutRuleView[]>;
  activateDraftRule(input: ActivatePayoutDraftRecord): Promise<PayoutRule | undefined>;
  // B-LEG-M05-05 F2 — perfil de repasse do pátio e regra pendurada nele.
  findActiveYardPayoutProfile(tenantId: string, yardId: string): Promise<YardPayoutProfile | null>;
  publishYardPayoutProfile(input: PublishYardPayoutProfileRecord): Promise<YardPayoutProfile>;
  createDraftRuleFromProfile(input: CreateDraftRuleFromProfileRecord): Promise<PayoutRule>;
}

const scopeKey = (scope: PayoutScope): string =>
  [scope.tenantId, scope.yardId, scope.scope, scope.yardPriceSheetId ?? "", scope.priceSheetItemId ?? ""].join(":");

export class InMemoryPayoutRepository implements PayoutRepository {
  private readonly recipients = new Map<string, PayoutRecipient>();
  async listDuplicateRecipients(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]> {
    const visible = [...this.recipients.values()].filter((row) => row.tenantId === tenantId && row.status !== "INACTIVE" && (!allowedYardIds || allowedYardIds.includes(row.yardId)));
    const key = (row: PayoutRecipient) => JSON.stringify([row.yardId, row.displayName]);
    const counts = new Map<string, number>();
    for (const row of visible) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
    return visible.filter((row) => (counts.get(key(row)) ?? 0) > 1);
  }
  async listRecipientsMissingVigency(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]> {
    return [...this.recipients.values()].filter((recipient) => recipient.tenantId === tenantId && !recipient.effectiveFrom && (!allowedYardIds || allowedYardIds.includes(recipient.yardId)));
  }
  async recipientNameExists(tenantId: string, yardId: string, name: string, exceptId?: string): Promise<boolean> {
    return this.hasRecipientName(tenantId, yardId, name, exceptId);
  }

  private hasRecipientName(tenantId: string, yardId: string, name: string, exceptId?: string): boolean {
    return [...this.recipients.values()].some((recipient) => recipient.tenantId === tenantId && recipient.yardId === yardId && recipient.displayName === name && recipient.status !== "INACTIVE" && recipient.id !== exceptId);
  }
  async updateRecipientVigency(tenantId: string, recipientId: string, effectiveFrom: Date, actorId: string, occurredAt: Date): Promise<PayoutRecipient | undefined> {
    const current = this.recipients.get(recipientId);
    if (!current || current.tenantId !== tenantId || current.effectiveFrom) return undefined;
    const updated = { ...current, effectiveFrom, updatedBy: actorId, updatedAt: occurredAt };
    this.recipients.set(recipientId, updated);
    return updated;
  }
  private readonly rules = new Map<string, PayoutRule>();
  private readonly profiles = new Map<string, YardPayoutProfile>();

  async createRecipient(input: CreatePayoutRecipientRecord, options?: PayoutRecipientWriteOptions): Promise<PayoutRecipient> {
    if (options?.requireUniqueActiveName && this.hasRecipientName(input.tenantId, input.yardId, input.displayName)) {
      throw new PayoutError(409, "payout_recipient_name_exists", "Já existe um recebedor com este nome no pátio.");
    }
    const row: PayoutRecipient = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardId: input.yardId,
      displayName: input.displayName,
      effectiveFrom: input.effectiveFrom,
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
    expectedYardId?: string,
    options?: PayoutRecipientWriteOptions,
  ): Promise<PayoutRecipient | undefined> {
    const current = this.recipients.get(recipientId);
    if (!current || current.tenantId !== tenantId || (expectedYardId !== undefined && current.yardId !== expectedYardId)) return undefined;
    if (options?.requireUniqueActiveName && this.hasRecipientName(tenantId, current.yardId, current.displayName, recipientId)) {
      throw new PayoutError(409, "payout_recipient_name_exists", "Já existe um recebedor com este nome no pátio.");
    }
    const confirmed: PayoutRecipient = {
      ...current,
      status: "ACTIVE",
      effectiveFrom: current.effectiveFrom ?? options?.effectiveFrom,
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
      effectiveFrom: input.effectiveFrom,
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

  async listDraftRulesMissingVigency(tenantId: string, yardId: string): Promise<PayoutRule[]> {
    return this.listRules(tenantId)
      .filter((rule) => rule.yardId === yardId && rule.status === "DRAFT" && !rule.effectiveFrom)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  }

  async getActiveRule(scope: PayoutScope): Promise<PayoutRule | undefined> {
    return this.activeRuleOf(scope);
  }

  async listRuleHistory(tenantId: string, yardId: string): Promise<PayoutRule[]> {
    return this.listRules(tenantId)
      .filter((rule) => rule.yardId === yardId && rule.status !== "DRAFT" && rule.version > 0)
      .sort((a, b) => (b.effectiveFrom?.getTime() ?? 0) - (a.effectiveFrom?.getTime() ?? 0) || b.version - a.version || a.id.localeCompare(b.id));
  }

  async describeRules(tenantId: string, rules: readonly PayoutRule[]): Promise<PayoutRuleView[]> {
    const nameOf = (recipientId: string) => {
      const recipient = this.recipients.get(recipientId);
      return recipient?.tenantId === tenantId ? recipient.displayName : undefined;
    };
    return rules.map((rule) => {
      const profile = rule.profileId ? this.profiles.get(rule.profileId) : undefined;
      return { ...rule, shares: payoutRuleShares(rule, profile?.tenantId === tenantId ? profile.shares : [], nameOf) };
    });
  }

  private activeRuleOf(scope: PayoutScope): PayoutRule | undefined {
    const key = scopeKey(scope);
    return [...this.rules.values()].find((rule) => rule.status === "ACTIVE" && scopeKey(rule) === key);
  }

  async activateDraftRule(input: ActivatePayoutDraftRecord): Promise<PayoutRule | undefined> {
    // Sem `await` até o fim: ler a vigente e trocar é um passo só, como sob a trava do banco.
    const draft = this.rules.get(input.draftRuleId);
    if (!draft || draft.tenantId !== input.tenantId || draft.status !== "DRAFT") return undefined;
    const active = this.activeRuleOf(draft);
    assertExpectedActiveRule(input.expectedActiveRuleId, active);
    assertHistoricalDraftMayActivate(isHistoricalDraft(draft), active);
    const occurredAt = input.now();
    assertActivationVigency(occurredAt, active?.effectiveFrom);
    const archivedAt = occurredAt;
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
      id: activatedRuleId(draft.id),
      yardPercentage: input.yardPercentage,
      status: "ACTIVE",
      version: (active?.version ?? 0) + 1,
      supersedesRuleId: active?.id,
      reason: input.reason,
      confirmedBy: input.actorId,
      confirmedAt: occurredAt,
      effectiveFrom: occurredAt,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: occurredAt,
      updatedAt: occurredAt,
    };
    this.rules.set(activated.id, activated);
    return activated;
  }

  async findActiveYardPayoutProfile(tenantId: string, yardId: string): Promise<YardPayoutProfile | null> {
    const activeProfile = [...this.profiles.values()].find((profile) => profile.tenantId === tenantId && profile.yardId === yardId && profile.status === "ACTIVE");
    if (!activeProfile) return null;
    return activeProfile;
  }

  async publishYardPayoutProfile(input: PublishYardPayoutProfileRecord): Promise<YardPayoutProfile> {
    const previous = await this.findActiveYardPayoutProfile(input.tenantId, input.yardId);
    const lastEntrySeq = this.maxYardPayoutProfileEntrySeq(input.tenantId, input.yardId);
    const shares = carryProfileEntries(previous?.shares ?? [], input.shares, input.occurredAt, lastEntrySeq);
    if (previous) {
      this.profiles.set(previous.id, { ...previous, status: "ARCHIVED" });
    }
    const row: YardPayoutProfile = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardId: input.yardId,
      receiptMode: input.receiptMode,
      version: (previous?.version ?? 0) + 1,
      status: "ACTIVE",
      shares,
    };
    this.profiles.set(row.id, row);
    return row;
  }

  async createDraftRuleFromProfile(input: CreateDraftRuleFromProfileRecord): Promise<PayoutRule> {
    const row: PayoutRule = {
      id: randomUUID(),
      tenantId: input.tenantId,
      yardId: input.yardId,
      scope: input.scope,
      yardPriceSheetId: input.yardPriceSheetId,
      priceSheetItemId: input.priceSheetItemId,
      profileId: input.profileId,
      status: "DRAFT",
      version: 0,
      effectiveFrom: input.effectiveFrom,
      reason: input.reason,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: input.occurredAt,
      updatedAt: input.occurredAt,
    };
    this.rules.set(row.id, row);
    return row;
  }

  private maxYardPayoutProfileEntrySeq(tenantId: string, yardId: string): bigint {
    let max = 0n;
    for (const profile of this.profiles.values()) {
      if (profile.tenantId !== tenantId || profile.yardId !== yardId) continue;
      for (const share of profile.shares) {
        if (share.entrySeq > max) max = share.entrySeq;
      }
    }
    return max;
  }

  async listRecipientsForYard(tenantId: string, yardId: string): Promise<PayoutRecipient[]> {
    return this.listRecipients(tenantId)
      .filter((recipient) => recipient.yardId === yardId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  }

  listRecipients(tenantId: string): readonly PayoutRecipient[] {
    return [...this.recipients.values()].filter((recipient) => recipient.tenantId === tenantId);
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
