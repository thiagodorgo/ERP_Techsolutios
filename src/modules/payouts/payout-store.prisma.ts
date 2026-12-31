import type { PayoutRecipient as PrismaPayoutRecipient, Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { activatedRuleId, assertActivationVigency, assertExpectedActiveRule, assertHistoricalDraftMayActivate, isHistoricalDraft } from "./payout-activation.js";
import { carryProfileEntries, payoutRuleShares } from "./payout-shares.js";
import type {
  ActivatePayoutDraftRecord,
  CreateDraftRuleFromProfileRecord,
  CreatePayoutDraftRecord,
  CreatePayoutRecipientRecord,
  PayoutRepository,
  PayoutRecipientWriteOptions,
  PublishYardPayoutProfileRecord,
} from "./payout.repository.js";
import { PayoutError } from "./payout.types.js";
import type {
  PayoutRecipient,
  PayoutRule,
  PayoutRuleView,
  PayoutScope,
  YardPayoutProfile,
} from "./payout.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type PayoutRepositoryFaults = {
  readonly afterArchive?: () => void | Promise<void>;
  readonly beforeActivationScopeLock?: () => void | Promise<void>;
  readonly afterActivationScopeLock?: () => void | Promise<void>;
};

export class PrismaPayoutRepository {
  constructor(
    private readonly client: PrismaExecutor,
    private readonly faults: PayoutRepositoryFaults = {},
  ) {}

  async listDuplicateRecipients(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]> {
    const where = { tenant_id: tenantId, kind: "YARD", status: { not: "INACTIVE" }, ...(allowedYardIds ? { yard_id: { in: [...allowedYardIds] } } : {}) };
    const groups = await this.client.payoutRecipient.groupBy({ by: ["yard_id", "display_name"], where, _count: { id: true }, having: { id: { _count: { gt: 1 } } } });
    if (!groups.length) return [];
    const rows = await this.client.payoutRecipient.findMany({ where: { ...where, OR: groups.map((row) => ({ yard_id: row.yard_id, display_name: row.display_name })) }, orderBy: [{ yard_id: "asc" }, { display_name: "asc" }, { id: "asc" }] });
    return rows.map(mapRecipient);
  }

  async listRecipientsMissingVigency(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]> {
    const rows = await this.client.payoutRecipient.findMany({ where: { tenant_id: tenantId, kind: "YARD", ...{ effective_from: null }, ...(allowedYardIds ? { yard_id: { in: [...allowedYardIds] } } : {}) }, orderBy: [{ yard_id: "asc" }, { display_name: "asc" }, { id: "asc" }] });
    return rows.map(mapRecipient);
  }

  async recipientNameExists(tenantId: string, yardId: string, name: string, exceptId?: string): Promise<boolean> {
    return !!(await this.client.payoutRecipient.findFirst({ where: { tenant_id: tenantId, kind: "YARD", yard_id: yardId, display_name: name, status: { not: "INACTIVE" }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } }));
  }
  async updateRecipientVigency(tenantId: string, recipientId: string, effectiveFrom: Date, actorId: string, occurredAt: Date): Promise<PayoutRecipient | undefined> {
    const updated = await this.client.payoutRecipient.updateMany({ where: { tenant_id: tenantId, kind: "YARD", id: recipientId, ...{ effective_from: null } }, data: { ...{ effective_from: effectiveFrom }, updated_by: actorId, updated_at: occurredAt } });
    return updated.count ? this.findRecipient(tenantId, recipientId) : undefined;
  }

  async createRecipient(
    input: CreatePayoutRecipientRecord,
  ): Promise<PayoutRecipient> {
    const row = await this.client.payoutRecipient.create({
      data: {
        tenant_id: input.tenantId,
        kind: "YARD",
        yard_id: input.yardId,
        display_name: input.displayName,
        ...{ effective_from: input.effectiveFrom },
        status: "PENDING_ACCOUNT",
        payment_account_ref: input.paymentAccountRef ?? null,
        created_by: input.actorId,
        updated_by: input.actorId,
        created_at: input.occurredAt,
        updated_at: input.occurredAt,
      },
    });
    return mapRecipient(row);
  }

  async confirmRecipientAccount(
    tenantId: string,
    recipientId: string,
    paymentAccountRef: string | undefined,
    actorId: string,
    occurredAt: Date,
    expectedYardId?: string,
    effectiveFrom?: Date,
  ): Promise<PayoutRecipient | undefined> {
    if (effectiveFrom) {
      const current = await this.findRecipient(tenantId, recipientId);
      if (!current || (expectedYardId !== undefined && current.yardId !== expectedYardId)) return undefined;
      await this.updateRecipientVigency(tenantId, recipientId, effectiveFrom, actorId, occurredAt);
    }
    const updated = await this.client.payoutRecipient.updateMany({
      where: { tenant_id: tenantId, kind: "YARD", id: recipientId, ...(expectedYardId === undefined ? {} : { yard_id: expectedYardId }) },
      data: {
        status: "ACTIVE",
        ...(paymentAccountRef === undefined
          ? {}
          : { payment_account_ref: paymentAccountRef }),
        account_confirmed_at: occurredAt,
        updated_by: actorId,
        updated_at: occurredAt,
      },
    });
    if (updated.count === 0) return undefined;
    return this.findRecipient(tenantId, recipientId);
  }

  async findRecipient(
    tenantId: string,
    recipientId: string,
  ): Promise<PayoutRecipient | undefined> {
    const row = await this.client.payoutRecipient.findFirst({
      where: { tenant_id: tenantId, kind: "YARD", id: recipientId },
    });
    return row ? mapRecipient(row) : undefined;
  }

  async createDraftRule(input: CreatePayoutDraftRecord): Promise<PayoutRule> {
    await this.lockScope(input);
    const row = await this.client.payoutRule.create({
      data: {
        tenant_id: input.tenantId,
        yard_id: input.yardId,
        scope: input.scope,
        yard_price_sheet_id: input.yardPriceSheetId ?? null,
        price_sheet_item_id: input.priceSheetItemId ?? null,
        recipient_id: input.recipientId,
        percentage: input.percentage,
        status: "DRAFT",
        version: 0,
        effective_from: input.effectiveFrom ?? null,
        reason: input.reason,
        created_by: input.actorId,
        updated_by: input.actorId,
        created_at: input.occurredAt,
        updated_at: input.occurredAt,
      },
    });
    return mapRule(row);
  }

  async findRule(
    tenantId: string,
    ruleId: string,
  ): Promise<PayoutRule | undefined> {
    const row = await this.client.payoutRule.findFirst({
      where: { tenant_id: tenantId, id: ruleId },
    });
    return row ? mapRule(row) : undefined;
  }

  async listDraftRulesMissingVigency(tenantId: string, yardId: string): Promise<PayoutRule[]> {
    const rows = await this.client.payoutRule.findMany({
      where: { tenant_id: tenantId, yard_id: yardId, status: "DRAFT", effective_from: null },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });
    return rows.map(mapRule);
  }

  async getActiveRule(scope: PayoutScope): Promise<PayoutRule | undefined> {
    const row = await this.client.payoutRule.findFirst({
      where: {
        tenant_id: scope.tenantId,
        yard_id: scope.yardId,
        scope: scope.scope,
        yard_price_sheet_id: scope.yardPriceSheetId ?? null,
        price_sheet_item_id: scope.priceSheetItemId ?? null,
        status: "ACTIVE",
      },
    });
    return row ? mapRule(row) : undefined;
  }

  async listRuleHistory(tenantId: string, yardId: string): Promise<PayoutRule[]> {
    const rows = await this.client.payoutRule.findMany({
      where: { tenant_id: tenantId, yard_id: yardId, status: { in: ["ACTIVE", "ARCHIVED"] }, version: { gt: 0 } },
      orderBy: [{ effective_from: "desc" }, { version: "desc" }, { id: "asc" }],
    });
    return rows.map(mapRule);
  }

  async describeRules(tenantId: string, rules: readonly PayoutRule[]): Promise<PayoutRuleView[]> {
    if (rules.length === 0) return [];
    const among = (values: readonly (string | undefined)[]) => ({ in: [...new Set(values.filter((value): value is string => value !== undefined))] });
    const shareRows = await this.client.yardPayoutProfileShare.findMany({
      where: { tenant_id: tenantId, profile_id: among(rules.map((rule) => rule.profileId)) },
      orderBy: [{ profile_id: "asc" }, { entry_seq: "asc" }],
      select: { profile_id: true, recipient_id: true, percentage: true },
    });
    const recipients = await this.client.payoutRecipient.findMany({
      where: { tenant_id: tenantId, id: among([...rules.map((rule) => rule.recipientId), ...shareRows.map((share) => share.recipient_id)]) },
      select: { id: true, display_name: true },
    });
    const items = await this.client.yardPriceSheetItem.findMany({
      where: { tenant_id: tenantId, id: among(rules.map((rule) => rule.priceSheetItemId)) },
      select: { id: true, name: true, yard_price_sheet: { select: { vehicle_category: true } } },
    });
    const people = await this.client.user.findMany({
      where: { tenant_id: tenantId, id: among(rules.map((rule) => rule.confirmedBy)) },
      select: { id: true, name: true },
    });
    const nameById = new Map(recipients.map((row) => [row.id, row.display_name]));
    const itemById = new Map(items.map((row) => [row.id, row]));
    const personById = new Map(people.map((row) => [row.id, row.name]));
    return rules.map((rule) => {
      const item = rule.priceSheetItemId ? itemById.get(rule.priceSheetItemId) : undefined;
      const parts = shareRows.filter((share) => share.profile_id === rule.profileId).map((share) => ({ recipientId: share.recipient_id, percentage: share.percentage.toFixed(6) }));
      return {
        ...rule,
        shares: payoutRuleShares(rule, parts, (id) => nameById.get(id)),
        priceSheetItemName: item?.name,
        vehicleCategory: item?.yard_price_sheet.vehicle_category,
        confirmedByName: rule.confirmedBy ? personById.get(rule.confirmedBy) : undefined,
      };
    });
  }

  async activateDraftRule(
    input: ActivatePayoutDraftRecord,
  ): Promise<PayoutRule | undefined> {
    const draftRows = await this.client.$queryRaw<PayoutRuleRecord[]>`
      SELECT * FROM "payout_rules"
      WHERE "tenant_id" = ${input.tenantId}::uuid
        AND "id" = ${input.draftRuleId}::uuid
        AND "status" = 'DRAFT'
      FOR UPDATE
    `;
    const draft = draftRows[0];
    if (!draft) return undefined;

    await this.faults.beforeActivationScopeLock?.();
    await this.lockScope(mapRule(draft));
    await this.faults.afterActivationScopeLock?.();
    const activeRows = await this.client.$queryRaw<PayoutRuleRecord[]>`
      SELECT * FROM "payout_rules"
      WHERE "tenant_id" = ${input.tenantId}::uuid
        AND "yard_id" = ${draft.yard_id}::uuid
        AND "scope" = ${draft.scope}
        AND "yard_price_sheet_id" IS NOT DISTINCT FROM ${draft.yard_price_sheet_id}::uuid
        AND "price_sheet_item_id" IS NOT DISTINCT FROM ${draft.price_sheet_item_id}::uuid
        AND "status" = 'ACTIVE'
      FOR UPDATE
    `;
    const current = activeRows[0];
    assertExpectedActiveRule(input.expectedActiveRuleId, current);
    if (current) {
      const draftRule = mapRule(draft);
      const origin = isHistoricalDraft(draftRule) ? undefined : await this.client.legacyRecordMap.findFirst({
        where: { tenant_id: input.tenantId, target_model: "PayoutRule", target_id: draft.id }, select: { id: true },
      });
      assertHistoricalDraftMayActivate(isHistoricalDraft(draftRule, !!origin), current);
    }
    // A-01: o instante da troca so e lido agora, com a trava de escopo e a versao vigente em maos.
    const occurredAt = input.now();
    assertActivationVigency(occurredAt, current?.effective_from);

    if (current) {
      await this.client.payoutRule.update({
        where: { id: current.id },
        data: {
          status: "ARCHIVED",
          effective_to: occurredAt,
          updated_by: input.actorId,
          updated_at: occurredAt,
        },
      });
    }
    await this.client.payoutRule.update({
      where: { id: draft.id },
      data: {
        status: "ARCHIVED",
        updated_by: input.actorId,
        updated_at: occurredAt,
      },
    });
    await this.faults.afterArchive?.();

    const created = await this.client.payoutRule.create({
      data: {
        id: activatedRuleId(draft.id),
        yard_percentage: input.yardPercentage,
        tenant_id: draft.tenant_id,
        yard_id: draft.yard_id,
        scope: draft.scope,
        yard_price_sheet_id: draft.yard_price_sheet_id,
        price_sheet_item_id: draft.price_sheet_item_id,
        recipient_id: draft.recipient_id,
        percentage: draft.percentage,
        // B-LEG-M05-05 F2: a versão ACTIVE de uma DRAFT por perfil aponta para o MESMO perfil publicado.
        profile_id: draft.profile_id,
        status: "ACTIVE",
        version: (current?.version ?? 0) + 1,
        supersedes_rule_id: current?.id ?? null,
        reason: input.reason,
        confirmed_by: input.actorId,
        confirmed_at: occurredAt,
        effective_from: occurredAt,
        created_by: input.actorId,
        updated_by: input.actorId,
        created_at: occurredAt,
        updated_at: occurredAt,
      },
    });
    await this.client.auditLog.create({
      data: {
        tenant_id: input.tenantId,
        actor_user_id: input.actorId,
        action: "payout_rule.activate",
        entity: "payout_rule",
        entity_id: created.id,
        metadata: { hasReason: true },
      },
    });
    return mapRule(created);
  }

  async findActiveYardPayoutProfile(tenantId: string, yardId: string): Promise<YardPayoutProfile | null> {
    const row = await this.client.yardPayoutProfile.findFirst({
      where: { tenant_id: tenantId, yard_id: yardId, status: "ACTIVE" },
      include: { shares: { orderBy: { entry_seq: "asc" } } },
    });
    return row ? mapYardPayoutProfile(row) : null;
  }

  // EM-1130: arquiva a versão ACTIVE anterior (UPDATE) e só depois insere a nova, na mesma transação.
  async publishYardPayoutProfile(input: PublishYardPayoutProfileRecord): Promise<YardPayoutProfile> {
    const previous = await this.client.yardPayoutProfile.findFirst({
      where: { tenant_id: input.tenantId, yard_id: input.yardId, status: "ACTIVE" },
      include: { shares: { orderBy: { entry_seq: "asc" } } },
    });
    const lastEntrySeqRows = await this.client.$queryRaw<{ last_entry_seq: bigint }[]>`
      SELECT COALESCE(MAX(s.entry_seq), 0)::bigint AS last_entry_seq
      FROM "yard_payout_profile_shares" s
      JOIN "yard_payout_profiles" p ON p.tenant_id = s.tenant_id AND p.id = s.profile_id
      WHERE p.tenant_id = ${input.tenantId}::uuid AND p.yard_id = ${input.yardId}::uuid
    `;
    const lastEntrySeq = lastEntrySeqRows[0]?.last_entry_seq ?? 0n;
    const previousProfile = previous ? mapYardPayoutProfile(previous) : null;
    const shares = carryProfileEntries(previousProfile?.shares ?? [], input.shares, input.occurredAt, lastEntrySeq);

    if (previous) {
      await this.client.yardPayoutProfile.updateMany({
        where: { tenant_id: input.tenantId, yard_id: input.yardId, status: "ACTIVE" },
        data: { status: "ARCHIVED", updated_by: input.actorId, updated_at: input.occurredAt },
      });
    }
    const created = await this.client.yardPayoutProfile.create({
      data: {
        tenant_id: input.tenantId,
        yard_id: input.yardId,
        receipt_mode: input.receiptMode,
        status: "ACTIVE",
        version: (previousProfile?.version ?? 0) + 1,
        created_by: input.actorId,
        updated_by: input.actorId,
        created_at: input.occurredAt,
        updated_at: input.occurredAt,
      },
    });
    if (shares.length > 0) {
      await this.client.yardPayoutProfileShare.createMany({
        data: shares.map((share) => ({
          tenant_id: input.tenantId,
          profile_id: created.id,
          recipient_id: share.recipientId,
          percentage: share.percentage,
          entered_profile_at: share.enteredProfileAt,
          entry_seq: share.entrySeq,
        })),
      });
    }
    return {
      id: created.id,
      tenantId: created.tenant_id,
      yardId: created.yard_id,
      receiptMode: created.receipt_mode as YardPayoutProfile["receiptMode"],
      version: created.version,
      status: created.status as YardPayoutProfile["status"],
      shares,
    };
  }

  async createDraftRuleFromProfile(input: CreateDraftRuleFromProfileRecord): Promise<PayoutRule> {
    await this.lockScope(input);
    const row = await this.client.payoutRule.create({
      data: {
        tenant_id: input.tenantId,
        yard_id: input.yardId,
        scope: input.scope,
        yard_price_sheet_id: input.yardPriceSheetId ?? null,
        price_sheet_item_id: input.priceSheetItemId ?? null,
        profile_id: input.profileId,
        status: "DRAFT",
        version: 0,
        effective_from: input.effectiveFrom ?? null,
        reason: input.reason,
        created_by: input.actorId,
        updated_by: input.actorId,
        created_at: input.occurredAt,
        updated_at: input.occurredAt,
      },
    });
    return mapRule(row);
  }

  private async lockScope(scope: PayoutScope): Promise<void> {
    const key = [
      "payout-rule",
      scope.tenantId,
      scope.yardId,
      scope.scope,
      scope.yardPriceSheetId ?? "",
      scope.priceSheetItemId ?? "",
    ].join(":");
    await acquireNamedLockExclusive(this.client, key);
  }
}

export class RlsPrismaPayoutRepository implements PayoutRepository {
  constructor(
    protected readonly client: PrismaClient,
    private readonly faults: PayoutRepositoryFaults = {},
  ) {}

  listDuplicateRecipients(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]> {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPayoutRepository(tx, this.faults).listDuplicateRecipients(tenantId, allowedYardIds));
  }

  listRecipientsMissingVigency(tenantId: string, allowedYardIds?: readonly string[]): Promise<PayoutRecipient[]> {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPayoutRepository(tx, this.faults).listRecipientsMissingVigency(tenantId, allowedYardIds));
  }

  recipientNameExists(tenantId: string, yardId: string, name: string, exceptId?: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPayoutRepository(tx, this.faults).recipientNameExists(tenantId, yardId, name, exceptId));
  }
  updateRecipientVigency(tenantId: string, recipientId: string, effectiveFrom: Date, actorId: string, occurredAt: Date): Promise<PayoutRecipient | undefined> {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPayoutRepository(tx, this.faults).updateRecipientVigency(tenantId, recipientId, effectiveFrom, actorId, occurredAt));
  }

  createRecipient(
    input: CreatePayoutRecipientRecord,
    options?: PayoutRecipientWriteOptions,
  ): Promise<PayoutRecipient> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const repository = new PrismaPayoutRepository(tx, this.faults);
      if (options?.requireUniqueActiveName) {
        await this.assertUniqueRecipientName(tx, repository, input.tenantId, input.yardId, input.displayName);
      }
      const recipient = await repository.createRecipient(input);
      await tx.auditLog.create({
        data: {
          tenant_id: input.tenantId,
          actor_user_id: input.actorId,
          action: "payout_recipient.create",
          entity: "payout_recipient",
          entity_id: recipient.id,
          metadata: {
            before: null,
            after: { status: recipient.status, account_confirmed: recipient.accountConfirmedAt != null },
            reason: null,
            outcome: "success",
          },
        },
      });
      return recipient;
    }, { isolationLevel: "ReadCommitted" });
  }

  confirmRecipientAccount(
    tenantId: string,
    recipientId: string,
    paymentAccountRef: string | undefined,
    actorId: string,
    occurredAt: Date,
    expectedYardId?: string,
    options?: PayoutRecipientWriteOptions,
  ): Promise<PayoutRecipient | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const repository = new PrismaPayoutRepository(tx, this.faults);
      if (options?.requireUniqueActiveName) {
        const current = await repository.findRecipient(tenantId, recipientId);
        if (!current || (expectedYardId !== undefined && current.yardId !== expectedYardId)) return undefined;
        await this.assertUniqueRecipientName(tx, repository, tenantId, current.yardId, current.displayName, recipientId);
      }
      const recipient = await repository.confirmRecipientAccount(
        tenantId, recipientId, paymentAccountRef, actorId, occurredAt, expectedYardId, options?.effectiveFrom,
      );
      if (!recipient) return undefined;
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: actorId,
          action: "payout_recipient.account_confirm",
          entity: "payout_recipient",
          entity_id: recipient.id,
          metadata: {
            before: null,
            after: { status: recipient.status, account_confirmed: recipient.accountConfirmedAt != null },
            reason: null,
            outcome: "success",
          },
        },
      });
      return recipient;
    }, { isolationLevel: "ReadCommitted" });
  }

  private async assertUniqueRecipientName(
    tx: Prisma.TransactionClient,
    repository: PrismaPayoutRepository,
    tenantId: string,
    yardId: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    await acquireNamedLockExclusive(tx, JSON.stringify(["payout-recipient-name", tenantId.toLowerCase(), yardId.toLowerCase(), name]));
    if (await repository.recipientNameExists(tenantId, yardId, name, exceptId)) {
      throw new PayoutError(409, "payout_recipient_name_exists", "Já existe um recebedor com este nome no pátio.");
    }
  }

  findRecipient(
    tenantId: string,
    recipientId: string,
  ): Promise<PayoutRecipient | undefined> {
    return withTenantRls(this.client, tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).findRecipient(
        tenantId,
        recipientId,
      ),
    );
  }

  listRecipientsForYard(tenantId: string, yardId: string): Promise<PayoutRecipient[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.payoutRecipient.findMany({
        where: { tenant_id: tenantId, kind: "YARD", yard_id: yardId },
        orderBy: [{ created_at: "asc" }, { id: "asc" }],
      });
      return rows.map(mapRecipient);
    });
  }

  createDraftRule(input: CreatePayoutDraftRecord): Promise<PayoutRule> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const rule = await new PrismaPayoutRepository(tx, this.faults).createDraftRule(input);
      await tx.auditLog.create({
        data: {
          tenant_id: input.tenantId,
          actor_user_id: input.actorId,
          action: "payout_rule.create",
          entity: "payout_rule",
          entity_id: rule.id,
          metadata: { hasReason: true },
        },
      });
      return rule;
    });
  }

  findRule(tenantId: string, ruleId: string): Promise<PayoutRule | undefined> {
    return withTenantRls(this.client, tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).findRule(tenantId, ruleId),
    );
  }

  listDraftRulesMissingVigency(tenantId: string, yardId: string): Promise<PayoutRule[]> {
    return withTenantRls(this.client, tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).listDraftRulesMissingVigency(tenantId, yardId));
  }

  getActiveRule(scope: PayoutScope): Promise<PayoutRule | undefined> {
    return withTenantRls(this.client, scope.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).getActiveRule(scope),
    );
  }

  listRuleHistory(tenantId: string, yardId: string): Promise<PayoutRule[]> {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPayoutRepository(tx, this.faults).listRuleHistory(tenantId, yardId));
  }

  describeRules(tenantId: string, rules: readonly PayoutRule[]): Promise<PayoutRuleView[]> {
    return withTenantRls(this.client, tenantId, (tx) => new PrismaPayoutRepository(tx, this.faults).describeRules(tenantId, rules));
  }

  activateDraftRule(
    input: ActivatePayoutDraftRecord,
  ): Promise<PayoutRule | undefined> {
    return withTenantRls(this.client, input.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).activateDraftRule(input),
    );
  }

  findActiveYardPayoutProfile(
    tenantId: string,
    yardId: string,
  ): Promise<YardPayoutProfile | null> {
    return withTenantRls(this.client, tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).findActiveYardPayoutProfile(tenantId, yardId),
    );
  }

  publishYardPayoutProfile(input: PublishYardPayoutProfileRecord): Promise<YardPayoutProfile> {
    return withTenantRls(this.client, input.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).publishYardPayoutProfile(input),
    );
  }

  createDraftRuleFromProfile(input: CreateDraftRuleFromProfileRecord): Promise<PayoutRule> {
    return withTenantRls(this.client, input.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).createDraftRuleFromProfile(input),
    );
  }
}

type PayoutRuleRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_id: string;
  readonly scope: string;
  readonly yard_price_sheet_id: string | null;
  readonly price_sheet_item_id: string | null;
  readonly profile_id: string | null;
  readonly recipient_id: string | null;
  readonly percentage: Prisma.Decimal | null;
  readonly yard_percentage: Prisma.Decimal | null;
  readonly status: string;
  readonly version: number;
  readonly supersedes_rule_id: string | null;
  readonly reason: string;
  readonly confirmed_by: string | null;
  readonly confirmed_at: Date | null;
  readonly effective_from: Date | null;
  readonly effective_to: Date | null;
  readonly created_by: string;
  readonly updated_by: string;
  readonly created_at: Date;
  readonly updated_at: Date;
};

type YardPayoutProfileShareRecord = {
  readonly recipient_id: string;
  readonly percentage: Prisma.Decimal;
  readonly entered_profile_at: Date;
  readonly entry_seq: bigint;
};

type YardPayoutProfileRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_id: string;
  readonly receipt_mode: string;
  readonly version: number;
  readonly status: string;
  readonly shares: readonly YardPayoutProfileShareRecord[];
};

function mapRecipient(row: PrismaPayoutRecipient): PayoutRecipient {
  if (row.kind !== "YARD" || row.yard_id === null) {
    throw new Error("Expected a payout recipient linked to a yard");
  }
  return {
    id: row.id,
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    displayName: row.display_name,
    effectiveFrom: row.effective_from ?? undefined,
    status: row.status as PayoutRecipient["status"],
    paymentAccountRef: row.payment_account_ref ?? undefined,
    accountConfirmedAt: row.account_confirmed_at ?? undefined,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRule(row: PayoutRuleRecord): PayoutRule {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    scope: row.scope as PayoutRule["scope"],
    yardPriceSheetId: row.yard_price_sheet_id ?? undefined,
    priceSheetItemId: row.price_sheet_item_id ?? undefined,
    profileId: row.profile_id ?? undefined,
    recipientId: row.recipient_id ?? undefined,
    percentage: row.percentage ? row.percentage.toFixed(6) : undefined,
    yardPercentage: row.yard_percentage?.toFixed(6),
    status: row.status as PayoutRule["status"],
    version: row.version,
    supersedesRuleId: row.supersedes_rule_id ?? undefined,
    reason: row.reason,
    confirmedBy: row.confirmed_by ?? undefined,
    confirmedAt: row.confirmed_at ?? undefined,
    effectiveFrom: row.effective_from ?? undefined,
    effectiveTo: row.effective_to ?? undefined,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapYardPayoutProfile(row: YardPayoutProfileRecord): YardPayoutProfile {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    receiptMode: row.receipt_mode as YardPayoutProfile["receiptMode"],
    version: row.version,
    status: row.status as YardPayoutProfile["status"],
    shares: row.shares.map((share) => ({
      recipientId: share.recipient_id,
      percentage: share.percentage.toFixed(6),
      enteredProfileAt: share.entered_profile_at,
      entrySeq: share.entry_seq,
    })),
  };
}
