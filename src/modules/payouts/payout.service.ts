import { activatedRuleId } from "./payout-activation.js";
import type { FiscalActor, FiscalTaxRule } from "../fiscal/fiscal.types.js";
import { isPayoutPlatformIdentity } from "./payout-platform-identity.js";
import type { FiscalTaxProfileDraft } from "../fiscal/fiscal-prisma.repository.js";
import type { PayoutRepository } from "./payout.repository.js";
import { assertCreationRequirements, creationRequirementMissing } from "../creation-requirements/creation-requirements.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { canAccessScopedResource, resolveEffectiveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import {
  PayoutError,
  YARD_PAYOUT_RECEIPT_MODES,
  type PayoutActor,
  type PayoutCentsAllocation,
  type PayoutRecipient,
  type PayoutRule,
  type PayoutRuleScope,
  type PayoutRuleView,
  type YardPayoutProfile,
  type YardPayoutProfileShare,
  type YardPayoutReceiptMode,
} from "./payout.types.js";
import { HUNDRED_PERCENT_SCALED, assertPayoutProfileShares, carryProfileEntries, normalizePercentage, percentageToScaled } from "./payout-shares.js";

export { assertPayoutProfileShares, carryProfileEntries, normalizePercentage, percentageToScaled };

type RecipientInput = {
  readonly yardId: string;
  readonly displayName: string;
  readonly effectiveFrom?: string | Date;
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
  readonly effectiveFrom?: string | Date;
};

type ActiveRuleQuery = {
  readonly yardId: string;
  readonly scope: PayoutRuleScope;
  readonly yardPriceSheetId?: string;
  readonly priceSheetItemId?: string;
};

type PublishProfileInput = {
  readonly yardId: string;
  readonly receiptMode: YardPayoutReceiptMode;
  readonly shares: readonly { readonly recipientId: string; readonly percentage: string }[];
};

type TaxProfileInput = Pick<FiscalTaxRule,
  "scopeType" | "economicGroupId" | "yardId" | "taxLevel" | "taxCode" | "ratePercent" | "regime" | "incidenceMunicipalityCode"
> & { readonly source: string; readonly supersedesRuleId?: string };

type TaxProfileRepository = {
  listYardTaxProfile(tenantId: string, authorizedYardId: string, now: Date): Promise<readonly FiscalTaxRule[] | undefined>;
  createTaxProfileDraft(actor: FiscalActor, draft: FiscalTaxProfileDraft): Promise<FiscalTaxRule>;
};

type DraftRuleFromProfileInput = {
  readonly yardId: string;
  readonly profileId: string;
  readonly reason: string;
  readonly effectiveFrom?: string | Date;
};

type ActivateRuleInput = {
  readonly yardPercentage?: string;
  readonly reason: string;
  readonly effectiveFrom?: string | Date;
  /** Regra vigente que a pessoa viu; `null` = nenhuma; ausente = não declarada. */
  readonly expectedActiveRuleId?: string | null;
};

type RuleExampleReader = {
  readRuleExample(rule: PayoutRule, at: Date): Promise<ReturnType<typeof import("./payout-allocation.engine.js").calculateYardPayoutExample> | null>;
};

export class PayoutService {
  constructor(
    private readonly repository: PayoutRepository & Partial<TaxProfileRepository & RuleExampleReader>,
    private readonly clock: () => Date = () => new Date(),
    private readonly scopes?: UserAccessScopeReader,
  ) {}

  async listYardTaxProfile(actor: FiscalActor, yardId: string): Promise<readonly FiscalTaxRule[]> {
    if (!actor.permissions.includes("payouts:read") || isPayoutPlatformIdentity(actor.roles)) {
      throw new PayoutError(403, "forbidden", "A leitura de regras de repasse exige autorização da organização.");
    }
    const authorizedYardId = requiredUuid(yardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId: authorizedYardId })) {
      throw notFound("not_found");
    }
    if (!this.repository.listYardTaxProfile) {
      throw new PayoutError(503, "tax_profile_unavailable", "Leitura de perfil fiscal indisponível.");
    }
    const rules = await this.repository.listYardTaxProfile(actor.tenantId, authorizedYardId, this.clock());
    if (!rules) throw notFound("not_found");
    return rules;
  }

  async createTaxProfileDraft(actor: FiscalActor, input: TaxProfileInput): Promise<FiscalTaxRule> {
    if (!actor.permissions.includes("payouts:manage_rules") || isPayoutPlatformIdentity(actor.roles)) {
      throw new PayoutError(403, "forbidden", "A gestão de regras de repasse exige autorização da organização.");
    }
    const draft = this.prepareTaxProfileDraft(actor, input);
    if (draft.scopeType === "YARD" && !canAccessScopedResource(await this.actorReach(actor), { yardId: draft.yardId })) {
      throw notFound("not_found");
    }
    if (!this.repository.createTaxProfileDraft) {
      throw new PayoutError(503, "tax_profile_unavailable", "Cadastro de perfil fiscal indisponível.");
    }
    return this.repository.createTaxProfileDraft(actor, draft);
  }

  prepareTaxProfileDraft(actor: PayoutActor, input: TaxProfileInput): FiscalTaxProfileDraft {
    const { scopeType, taxLevel, incidenceMunicipalityCode } = input;
    if (scopeType !== "YARD" && scopeType !== "GROUP") {
      throw new PayoutError(422, "invalid_scopeType", "Choose a yard or group tax scope.");
    }
    if (taxLevel !== "MUNICIPAL" && taxLevel !== "STATE" && taxLevel !== "FEDERAL") {
      throw new PayoutError(422, "invalid_taxLevel", "Choose a municipal, state or federal tax.");
    }
    if (scopeType === "YARD" && taxLevel !== "MUNICIPAL") {
      throw new PayoutError(422, "state_and_federal_are_group_only", "State and federal taxes require group scope.");
    }
    if (scopeType === "GROUP" && input.yardId != null) {
      throw new PayoutError(422, "group_scope_requires_only_group", "Group tax rules cannot identify a yard.");
    }
    if (incidenceMunicipalityCode !== undefined &&
      (typeof incidenceMunicipalityCode !== "string" || !/^\d{7}$/.test(incidenceMunicipalityCode))) {
      throw new PayoutError(422, "invalid_incidenceMunicipalityCode", "The municipality code must have seven digits.");
    }

    return {
      tenantId: actor.tenantId,
      createdBy: actor.userId,
      createdAt: this.clock(),
      supersedesRuleId: optionalUuid(input.supersedesRuleId, "supersedesRuleId"),
      scopeType,
      yardId: scopeType === "YARD" ? requiredUuid(input.yardId ?? "", "yardId") : undefined,
      economicGroupId: scopeType === "GROUP"
        ? requiredUuid(input.economicGroupId ?? "", "economicGroupId")
        : optionalUuid(input.economicGroupId, "economicGroupId"),
      taxLevel,
      taxCode: requiredText(input.taxCode, "taxCode", 40),
      ratePercent: normalizePercentage(input.ratePercent),
      regime: requiredText(input.regime, "regime", 40),
      incidenceMunicipalityCode,
      source: requiredText(input.source, "source", 240),
      status: "DRAFT",
    };
  }

  private actorReach(actor: PayoutActor) {
    return this.scopes
      ? resolveEffectiveActorAccessScope(this.scopes, actor)
      : resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId });
  }

  async listDuplicateRecipients(actor: PayoutActor): Promise<PayoutRecipient[]> {
    const reach = await this.actorReach(actor);
    return this.repository.listDuplicateRecipients(actor.tenantId, reach.organizationWide ? undefined : [...reach.yardIds]);
  }

  async listRecipientsMissingVigency(actor: PayoutActor): Promise<PayoutRecipient[]> {
    const reach = await this.actorReach(actor);
    return this.repository.listRecipientsMissingVigency(actor.tenantId, reach.organizationWide ? undefined : [...reach.yardIds]);
  }

  async listRecipients(
    actor: PayoutActor,
    rawYardId: string,
    filter?: "duplicates" | "missingVigency",
  ): Promise<PayoutRecipient[]> {
    const yardId = requiredUuid(rawYardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) {
      throw notFound("not_found");
    }
    if (filter === "duplicates") return this.repository.listDuplicateRecipients(actor.tenantId, [yardId]);
    if (filter === "missingVigency") return this.repository.listRecipientsMissingVigency(actor.tenantId, [yardId]);
    return this.repository.listRecipientsForYard(actor.tenantId, yardId);
  }

  async createRecipient(actor: PayoutActor, input: RecipientInput): Promise<PayoutRecipient> {
    const yardId = requiredUuid(input.yardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) {
      throw notFound("not_found");
    }
    const displayName = requiredText(input.displayName, "displayName", 160);
    const effectiveFrom = requireRecipientVigency(input.effectiveFrom);
    assertCreationRequirements("payoutRecipient", {
      yard_id: yardId,
      display_name: displayName,
      effective_from: effectiveFrom,
      payment_account_ref: input.paymentAccountRef,
    }, (model, field) => field === "payment_account_ref"
      ? new PayoutError(422, "payment_account_required", "Informe a conta de repasse.", ["paymentAccountRef"])
      : creationRequirementMissing(model, field));
    if (await this.repository.recipientNameExists(actor.tenantId, yardId, displayName)) {
      throw new PayoutError(409, "payout_recipient_name_exists", "Já existe um recebedor com este nome no pátio.");
    }
    const paymentAccountRef = optionalOpaqueRef(input.paymentAccountRef);
    return this.repository.createRecipient({
      tenantId: actor.tenantId,
      yardId,
      displayName,
      effectiveFrom,
      paymentAccountRef,
      actorId: actor.userId,
      occurredAt: this.clock(),
    }, { requireUniqueActiveName: true });
  }

  async confirmRecipientAccountInYard(
    actor: PayoutActor,
    rawYardId: string,
    recipientId: string,
    paymentAccountRef?: string,
    effectiveFrom?: string | Date,
  ): Promise<PayoutRecipient> {
    const yardId = requiredUuid(rawYardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) throw notFound("not_found");
    return this.confirmRecipientAccount(actor, recipientId, paymentAccountRef, yardId, effectiveFrom);
  }

  async confirmRecipientAccount(
    actor: PayoutActor,
    recipientId: string,
    paymentAccountRef?: string,
    expectedYardId?: string,
    declaredEffectiveFrom?: string | Date,
  ): Promise<PayoutRecipient> {
    const id = requiredUuid(recipientId, "recipientId");
    const current = await this.repository.findRecipient(actor.tenantId, id);
    if (!current || (expectedYardId !== undefined && current.yardId !== expectedYardId)) throw notFound("not_found");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId: current.yardId })) {
      throw notFound("not_found");
    }
    const effectiveFrom = current.effectiveFrom ? undefined : requireRecipientVigency(declaredEffectiveFrom);
    if (await this.repository.recipientNameExists(actor.tenantId, current.yardId, current.displayName, current.id)) {
      throw new PayoutError(409, "payout_recipient_name_exists", "Já existe um recebedor com este nome no pátio.");
    }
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
      expectedYardId,
      { requireUniqueActiveName: true, effectiveFrom },
    );
    if (!confirmed) throw notFound("not_found");
    return confirmed;
  }

  async updateRecipientVigency(actor: PayoutActor, recipientId: string, value: string | Date): Promise<PayoutRecipient> {
    const id = requiredUuid(recipientId, "recipientId");
    const effectiveFrom = requireRecipientVigency(value);
    const current = await this.repository.findRecipient(actor.tenantId, id);
    if (!current || !canAccessScopedResource(await this.actorReach(actor), { yardId: current.yardId })) {
      throw notFound("recipient_not_found");
    }
    const updated = await this.repository.updateRecipientVigency(actor.tenantId, id, effectiveFrom, actor.userId, this.clock());
    if (!updated) throw notFound("recipient_not_found");
    return updated;
  }

  async createDraftRule(actor: PayoutActor, input: DraftRuleInput): Promise<PayoutRule> {
    const yardId = requiredUuid(input.yardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) {
      throw notFound("not_found");
    }
    const recipientId = requiredUuid(input.recipientId, "recipientId");
    const scope = parseScope(input.scope);
    const yardPriceSheetId = optionalUuid(input.yardPriceSheetId, "yardPriceSheetId");
    const priceSheetItemId = optionalUuid(input.priceSheetItemId, "priceSheetItemId");
    assertScopeReferences(scope, yardPriceSheetId, priceSheetItemId);
    const recipient = await this.repository.findRecipient(actor.tenantId, recipientId);
    if (!recipient || recipient.yardId !== yardId) throw notFound("recipient_not_found");
    const effectiveFrom = requireRuleVigency(input.effectiveFrom);
    const percentage = normalizePercentage(input.percentage);
    const reason = requiredText(input.reason, "reason", 500);
    assertCreationRequirements("payoutRule", {
      yard_id: yardId, recipient_id: recipientId, scope, percentage, reason, effective_from: effectiveFrom,
    });
    return this.repository.createDraftRule({
      tenantId: actor.tenantId,
      yardId,
      scope,
      yardPriceSheetId,
      priceSheetItemId,
      recipientId,
      percentage,
      reason,
      effectiveFrom,
      actorId: actor.userId,
      occurredAt: this.clock(),
    });
  }

  async activateDraftRuleInYard(actor: PayoutActor, rawYardId: string, draftRuleId: string, input: ActivateRuleInput): Promise<PayoutRule> {
    const yardId = requiredUuid(rawYardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) throw notFound("not_found");
    const draft = await this.repository.findRule(actor.tenantId, requiredUuid(draftRuleId, "draftRuleId"));
    if (!draft || draft.yardId !== yardId) throw notFound("not_found");
    return this.activateDraftRule(actor, draftRuleId, input);
  }

  async activateDraftRule(
    actor: PayoutActor,
    draftRuleId: string,
    input: ActivateRuleInput,
  ): Promise<PayoutRule> {
    const id = requiredUuid(draftRuleId, "draftRuleId");
    const draft = await this.repository.findRule(actor.tenantId, id);
    if (!draft) throw notFound("draft_rule_not_found");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId: draft.yardId })) {
      throw notFound("not_found");
    }
    const expectedActiveRuleId = typeof input.expectedActiveRuleId === "string" ? requiredUuid(input.expectedActiveRuleId, "expectedActiveRuleId") : input.expectedActiveRuleId;
    if (draft.status !== "DRAFT") return this.replayActivation(actor, id, input);
    const effectiveFrom = requireRuleVigency(draft.effectiveFrom ?? input.effectiveFrom);
    if (draft.profileId) {
      const profile = await this.repository.findActiveYardPayoutProfile(actor.tenantId, draft.yardId);
      if (profile?.id !== draft.profileId) throw notFound("payout_profile_not_found");
      if (profile.receiptMode !== "PLATFORM_ACCOUNT") {
        throw new PayoutError(422, "payout_profile_not_platform", "Perfil não recebe pela conta da plataforma.");
      }
      assertPayoutProfileShares(profile.shares);
      // E-1155-04: ativação valida todas as contas/partes; uma parte sem conta confirmada falha sem escrita.
      for (const share of profile.shares) {
        await this.assertRecipientEligible(actor.tenantId, draft.yardId, share.recipientId);
      }
    } else {
      await this.assertRecipientEligible(actor.tenantId, draft.yardId, draft.recipientId);
    }
    if (draft.profileId && input.yardPercentage === undefined) {
      throw new PayoutError(422, "payout_yard_percentage_required", "Informe o percentual do pátio.", ["yardPercentage"]);
    }
    if (!draft.profileId && input.yardPercentage !== undefined) {
      throw new PayoutError(422, "payout_yard_percentage_profile_only", "O percentual do pátio se aplica somente à regra por perfil.");
    }
    const yardPercentage = input.yardPercentage === undefined ? undefined : normalizePercentage(input.yardPercentage);
    const active = await this.repository.activateDraftRule({
      tenantId: actor.tenantId,
      draftRuleId: id,
      reason: requiredText(input.reason, "reason", 500),
      actorId: actor.userId,
      expectedActiveRuleId,
      yardPercentage,
      now: () => {
        // A troca é contemporânea à confirmação e continua serializada pela trava existente.
        const now = this.clock();
        if (effectiveFrom > now) {
          throw new PayoutError(422, "payout_rule_vigency_not_started", "A vigência da regra ainda não começou.");
        }
        return now;
      },
    });
    // Outro envio da mesma ativação passou na frente enquanto este esperava a trava.
    return active ?? this.replayActivation(actor, id, input);
  }

  /** Reenvio da mesma ativação (mesma pessoa, mesmo motivo): devolve a versão que ela já criou, sem gravar de novo. */
  private async replayActivation(actor: PayoutActor, draftRuleId: string, input: ActivateRuleInput): Promise<PayoutRule> {
    const reason = requiredText(input.reason, "reason", 500);
    const activated = await this.repository.findRule(actor.tenantId, activatedRuleId(draftRuleId));
    if (!activated || activated.confirmedBy !== actor.userId || activated.reason !== reason) throw notFound("draft_rule_not_found");
    if (input.yardPercentage !== undefined && normalizePercentage(input.yardPercentage) !== activated.yardPercentage) {
      throw new PayoutError(409, "payout_yard_percentage_changed", "A regra já foi publicada com outro percentual.");
    }
    if (activated.status === "ACTIVE") return activated;
    if (input.expectedActiveRuleId === undefined) throw notFound("draft_rule_not_found");
    throw new PayoutError(409, "payout_rule_superseded", "A regra entrou em vigor e depois foi trocada por outra.");
  }

  private async assertRecipientEligible(tenantId: string, yardId: string, recipientId: string | undefined): Promise<void> {
    const recipient = recipientId ? await this.repository.findRecipient(tenantId, recipientId) : undefined;
    if (
      !recipient ||
      recipient.yardId !== yardId ||
      recipient.status !== "ACTIVE" ||
      !recipient.paymentAccountRef ||
      !recipient.accountConfirmedAt
    ) {
      throw new PayoutError(422, "recipient_not_eligible", "The recipient must have a confirmed active account.");
    }
  }

  async listDraftRulesMissingVigency(actor: PayoutActor, rawYardId: string): Promise<PayoutRuleView[]> {
    const yardId = requiredUuid(rawYardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) throw notFound("not_found");
    const drafts = await this.repository.describeRules(actor.tenantId, await this.repository.listDraftRulesMissingVigency(actor.tenantId, yardId));
    if (drafts.length === 0) return drafts;
    const history = await this.repository.listRuleHistory(actor.tenantId, yardId);
    const scopeOf = (rule: PayoutRule) => JSON.stringify([rule.scope, rule.yardPriceSheetId ?? null, rule.priceSheetItemId ?? null]);
    const inForce = new Set(history.filter((rule) => rule.status === "ACTIVE").map(scopeOf));
    return drafts.map((draft) => ({ ...draft, pendingReason: inForce.has(scopeOf(draft)) ? "active_rule_exists" : "awaiting_confirmation" }));
  }

  /** Todas as versões da regra do pátio (e dos itens dele), com quem confirmou e por quê. Só leitura. */
  async listRuleHistory(actor: PayoutActor, rawYardId: string): Promise<PayoutRuleView[]> {
    const yardId = requiredUuid(rawYardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) throw notFound("not_found");
    return this.repository.describeRules(actor.tenantId, await this.repository.listRuleHistory(actor.tenantId, yardId));
  }

  async getActiveRule(actor: PayoutActor, query: ActiveRuleQuery): Promise<PayoutRuleView | null> {
    const yardId = requiredUuid(query.yardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) {
      throw notFound("not_found");
    }
    const scope = parseScope(query.scope);
    const yardPriceSheetId = optionalUuid(query.yardPriceSheetId, "yardPriceSheetId");
    const priceSheetItemId = optionalUuid(query.priceSheetItemId, "priceSheetItemId");
    assertScopeReferences(scope, yardPriceSheetId, priceSheetItemId);
    const active = await this.repository.getActiveRule({ tenantId: actor.tenantId, yardId, scope, yardPriceSheetId, priceSheetItemId });
    return active ? (await this.repository.describeRules(actor.tenantId, [active]))[0] : null;
  }

  async getActiveRuleWithExample(actor: PayoutActor, query: ActiveRuleQuery) {
    const rule = await this.getActiveRule(actor, query);
    if (!rule) return null;
    const example = await this.repository.readRuleExample?.(rule, this.clock()) ?? null;
    return { rule, example };
  }

  // B-LEG-M05-05 F2 — publicação de perfil. O serviço valida o modo e as partes; o repositório herda
  // a data de entrada/ordem de registro e grava a versão nova (arquivando a anterior) na mesma transação.
  async publishYardPayoutProfile(actor: PayoutActor, input: PublishProfileInput): Promise<YardPayoutProfile> {
    const yardId = requiredUuid(input.yardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) {
      throw notFound("not_found");
    }
    if (!YARD_PAYOUT_RECEIPT_MODES.includes(input.receiptMode)) {
      throw new PayoutError(422, "invalid_receipt_mode", "Modo de recebimento do perfil é inválido.");
    }
    if (input.receiptMode === "PLATFORM_ACCOUNT") {
      for (const share of input.shares) {
        const recipient = await this.repository.findRecipient(actor.tenantId, requiredUuid(share.recipientId, "recipientId"));
        if (!recipient || recipient.yardId !== yardId) {
          throw new PayoutError(422, "payout_share_recipient_out_of_yard", "O recebedor deve pertencer ao pátio do perfil.");
        }
        if (recipient.status !== "ACTIVE" || !recipient.paymentAccountRef || !recipient.accountConfirmedAt) {
          throw new PayoutError(422, "payout_share_recipient_not_confirmed", "O recebedor deve estar ativo e ter conta confirmada.");
        }
      }
      assertPayoutProfileShares(input.shares);
    } else if (input.shares.length !== 0) {
      throw new PayoutError(422, "payout_profile_shares_forbidden", "Perfil de maquininha não aceita partes.");
    }
    return this.repository.publishYardPayoutProfile({
      tenantId: actor.tenantId,
      yardId,
      receiptMode: input.receiptMode,
      shares: input.shares.map((share) => ({
        recipientId: requiredUuid(share.recipientId, "recipientId"),
        percentage: normalizePercentage(share.percentage),
      })),
      actorId: actor.userId,
      occurredAt: this.clock(),
    });
  }

  async createDraftRuleFromProfile(actor: PayoutActor, input: DraftRuleFromProfileInput): Promise<PayoutRule> {
    const yardId = requiredUuid(input.yardId, "yardId");
    if (!canAccessScopedResource(await this.actorReach(actor), { yardId })) {
      throw notFound("not_found");
    }
    const profileId = requiredUuid(input.profileId, "profileId");
    const profile = await this.repository.findActiveYardPayoutProfile(actor.tenantId, yardId);
    if (profile?.id !== profileId) throw notFound("payout_profile_not_found");
    if (profile.receiptMode !== "PLATFORM_ACCOUNT") throw new PayoutError(422, "payout_profile_not_platform", "Perfil não recebe pela conta da plataforma.");
    assertPayoutProfileShares(profile.shares);
    return this.repository.createDraftRuleFromProfile({
      tenantId: actor.tenantId,
      yardId,
      scope: "YARD",
      profileId,
      effectiveFrom: requireRuleVigency(input.effectiveFrom),
      reason: requiredText(input.reason, "reason", 500),
      actorId: actor.userId,
      occurredAt: this.clock(),
    });
  }
}

function parsePayoutVigency(value: string | Date | undefined): Date | undefined {
  if (!value) return undefined;
  if (typeof value === "string") {
    const civilDate = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i.exec(value)?.[1];
    if (!civilDate) return undefined;

    // Confira o dia informado antes que o fuso ou a normalização de Date mude a data.
    const midnight = new Date(`${civilDate}T00:00:00.000Z`);
    if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== civilDate) return undefined;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

function requireRecipientVigency(value: string | Date | undefined): Date {
  const date = parsePayoutVigency(value);
  if (!date) {
    throw new PayoutError(422, "payout_recipient_vigency_required", "Informe o início da vigência do recebedor.");
  }
  return date;
}

function requireRuleVigency(value: string | Date | undefined): Date {
  const date = parsePayoutVigency(value);
  if (!date) {
    throw new PayoutError(422, "payout_rule_vigency_required", "Informe o início da vigência da regra de repasse.");
  }
  return date;
}

type ResidualCandidate = { readonly share: YardPayoutProfileShare; readonly scaled: bigint; cents: bigint };

// D-DONO-1812-RESPOSTAS-MANHA, itens 1 e 2: maior parte primeiro; empate pela data de entrada no perfil; depois pela ordem do registro.
export function comparePayoutResidualOrder(a: ResidualCandidate, b: ResidualCandidate): number {
  if (a.scaled !== b.scaled) return a.scaled > b.scaled ? -1 : 1;
  const enteredA = a.share.enteredProfileAt.getTime();
  const enteredB = b.share.enteredProfileAt.getTime();
  if (enteredA !== enteredB) return enteredA < enteredB ? -1 : 1;
  return a.share.entrySeq < b.share.entrySeq ? -1 : 1;
}

export function allocatePayoutCents(totalCents: bigint, shares: readonly YardPayoutProfileShare[]): PayoutCentsAllocation[] {
  if (totalCents < 0n) throw new PayoutError(422, "payout_total_negative", "Total de repasse negativo.");
  assertPayoutProfileShares(shares);
  const candidates: ResidualCandidate[] = shares.map((share) => {
    const scaled = percentageToScaled(share.percentage);
    return { share, scaled, cents: (totalCents * scaled) / HUNDRED_PERCENT_SCALED };
  });
  let remainingCents = totalCents - candidates.reduce((acc, candidate) => acc + candidate.cents, 0n);
  for (const candidate of [...candidates].sort(comparePayoutResidualOrder)) {
    if (remainingCents === 0n) break;
    candidate.cents += 1n;
    remainingCents -= 1n;
  }
  if (remainingCents !== 0n) throw new PayoutError(500, "payout_allocation_residual_left", "Sobra de centavos não distribuída.");
  return candidates.map((candidate) => ({ recipientId: candidate.share.recipientId, cents: candidate.cents }));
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
