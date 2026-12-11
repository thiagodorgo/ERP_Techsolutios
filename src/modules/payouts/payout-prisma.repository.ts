import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import type {
  ActivatePayoutDraftRecord,
  CreatePayoutDraftRecord,
  CreatePayoutRecipientRecord,
  PayoutRepository,
} from "./payout.repository.js";
import type {
  PayoutRecipient,
  PayoutRule,
  PayoutScope,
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

  async createRecipient(
    input: CreatePayoutRecipientRecord,
  ): Promise<PayoutRecipient> {
    const row = await this.client.payoutRecipient.create({
      data: {
        tenant_id: input.tenantId,
        yard_id: input.yardId,
        display_name: input.displayName,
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
  ): Promise<PayoutRecipient | undefined> {
    const updated = await this.client.payoutRecipient.updateMany({
      where: { tenant_id: tenantId, id: recipientId },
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
      where: { tenant_id: tenantId, id: recipientId },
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
    // A-01: o instante da troca so e lido agora, com a trava de escopo e a versao vigente em maos.
    const occurredAt = input.now();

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
        tenant_id: draft.tenant_id,
        yard_id: draft.yard_id,
        scope: draft.scope,
        yard_price_sheet_id: draft.yard_price_sheet_id,
        price_sheet_item_id: draft.price_sheet_item_id,
        recipient_id: draft.recipient_id,
        percentage: draft.percentage,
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
    return mapRule(created);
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
    private readonly client: PrismaClient,
    private readonly faults: PayoutRepositoryFaults = {},
  ) {}

  createRecipient(
    input: CreatePayoutRecipientRecord,
  ): Promise<PayoutRecipient> {
    return withTenantRls(this.client, input.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).createRecipient(input),
    );
  }

  confirmRecipientAccount(
    tenantId: string,
    recipientId: string,
    paymentAccountRef: string | undefined,
    actorId: string,
    occurredAt: Date,
  ): Promise<PayoutRecipient | undefined> {
    return withTenantRls(this.client, tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).confirmRecipientAccount(
        tenantId,
        recipientId,
        paymentAccountRef,
        actorId,
        occurredAt,
      ),
    );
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

  createDraftRule(input: CreatePayoutDraftRecord): Promise<PayoutRule> {
    return withTenantRls(this.client, input.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).createDraftRule(input),
    );
  }

  findRule(tenantId: string, ruleId: string): Promise<PayoutRule | undefined> {
    return withTenantRls(this.client, tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).findRule(tenantId, ruleId),
    );
  }

  getActiveRule(scope: PayoutScope): Promise<PayoutRule | undefined> {
    return withTenantRls(this.client, scope.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).getActiveRule(scope),
    );
  }

  activateDraftRule(
    input: ActivatePayoutDraftRecord,
  ): Promise<PayoutRule | undefined> {
    return withTenantRls(this.client, input.tenantId, (tx) =>
      new PrismaPayoutRepository(tx, this.faults).activateDraftRule(input),
    );
  }
}

export async function createPrismaPayoutRepository(): Promise<RlsPrismaPayoutRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaPayoutRepository(prisma);
}

type PayoutRecipientRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_id: string;
  readonly display_name: string;
  readonly status: string;
  readonly payment_account_ref: string | null;
  readonly account_confirmed_at: Date | null;
  readonly created_by: string;
  readonly updated_by: string;
  readonly created_at: Date;
  readonly updated_at: Date;
};

type PayoutRuleRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly yard_id: string;
  readonly scope: string;
  readonly yard_price_sheet_id: string | null;
  readonly price_sheet_item_id: string | null;
  readonly recipient_id: string;
  readonly percentage: Prisma.Decimal;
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

function mapRecipient(row: PayoutRecipientRecord): PayoutRecipient {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    yardId: row.yard_id,
    displayName: row.display_name,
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
    recipientId: row.recipient_id,
    percentage: row.percentage.toFixed(6),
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
