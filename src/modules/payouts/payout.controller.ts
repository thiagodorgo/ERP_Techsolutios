import { toTaxRuleDto } from "../fiscal/fiscal.dto.js";
import type { Request } from "express";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { createDefaultYardService, type YardService } from "../yard/yard.service.js";
import { toPayoutRecipientDto, toPayoutRuleDto, toPayoutRuleHistoryDto, toPayoutRuleViewDto } from "./payout.dto.js";
import { createDefaultPayoutService } from "./index.js";
import type { PayoutService } from "./payout.service.js";
import { parseActivationBody, parseConfirmationBody, parseDuplicateCaseConfirmBody, parseEmptyQuery, parseHoldReleaseBody, parsePayoutId, parsePayoutRefundBody, parseRecipientBody, parseRecipientQuery, parseReconciliationWriteBody, parseRuleBody, parseRuleQuery, parseYardTaxProfileBody } from "./payout.validators.js";
import type { PayoutHoldService } from "./payout-hold.service.js";
import type { PayoutReconciliationService } from "./payout-reconciliation.service.js";

export type PayoutServiceResolver = () => Promise<PayoutService>;
export type PayoutYardResolver = () => Promise<YardService>;

export class PayoutController {
  constructor(
    private readonly resolvePayout: PayoutServiceResolver = createDefaultPayoutService,
    private readonly resolveYard: PayoutYardResolver = createDefaultYardService,
  ) {}

  private async scope(request: Request) {
    const actor = requireTenantContext(request);
    const yardId = readRouteParam(request.params.yardId);
    await (await this.resolveYard()).get(actor, yardId);
    return { actor, yardId, service: await this.resolvePayout() };
  }

  async listYardTaxProfile(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    parseEmptyQuery(request.query);
    return { items: (await service.listYardTaxProfile(actor, yardId)).map(toTaxRuleDto) };
  }

  async createYardTaxProfileDraft(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    parseEmptyQuery(request.query);
    return toTaxRuleDto(await service.createTaxProfileDraft(actor, {
      ...parseYardTaxProfileBody(request.body), scopeType: "YARD", taxLevel: "MUNICIPAL", yardId,
    }));
  }

  async listRecipients(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    const filter = parseRecipientQuery(request.query);
    return { items: (await service.listRecipients(actor, yardId, filter)).map(toPayoutRecipientDto) };
  }

  async createRecipient(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    return toPayoutRecipientDto(await service.createRecipient(actor, { yardId, ...parseRecipientBody(request.body) }));
  }

  async confirmRecipient(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    const body = parseConfirmationBody(request.body);
    return toPayoutRecipientDto(await service.confirmRecipientAccountInYard(actor, yardId, readRouteParam(request.params.recipientId), body.paymentAccountRef, body.effectiveFrom));
  }

  async getRule(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    const query = parseRuleQuery(request.query);
    if (query.missingVigency) {
      return { items: (await service.listDraftRulesMissingVigency(actor, yardId)).map(toPayoutRuleViewDto) };
    }
    const result = await service.getActiveRuleWithExample(actor, { yardId, ...query });
    return result ? { ...toPayoutRuleViewDto(result.rule), example: result.example } : null;
  }

  async listRuleHistory(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    parseEmptyQuery(request.query);
    return { items: (await service.listRuleHistory(actor, yardId)).map(toPayoutRuleHistoryDto) };
  }

  async createRule(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    const body = parseRuleBody(request.body);
    const draft = "profileId" in body
      ? await service.createDraftRuleFromProfile(actor, { yardId, ...body })
      : await service.createDraftRule(actor, { yardId, ...body });
    return toPayoutRuleDto(draft);
  }

  async activateRule(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    return toPayoutRuleDto(await service.activateDraftRuleInYard(actor, yardId, readRouteParam(request.params.ruleId), parseActivationBody(request.body)));
  }
}

// B-LEG-M05-03 F3 escrita — as três rotas POST. Resolvem por injeção (teste de rota troca
// os resolvedores; produção usa o default). A pilha de middleware/rotas aplica permissão do
// catálogo e escopo de organização/pátio no serviço (404 para pátio irmão/alheio).

export type PayoutReconciliationWriteResolver = () => Promise<PayoutReconciliationService>;
export type PayoutHoldReleaseResolver = () => Promise<PayoutHoldService>;

export class PayoutWriteController {
  constructor(
    private readonly resolveReconciliation: PayoutReconciliationWriteResolver,
    private readonly resolveHold: PayoutHoldReleaseResolver,
  ) {}

  async reconcileIntent(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyQuery(request.query);
    const body = parseReconciliationWriteBody(request.body);
    return (await this.resolveReconciliation()).reconcile(actor, parsePayoutId(readRouteParam(request.params.intentId)), body);
  }

  async releaseHold(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyQuery(request.query);
    const body = parseHoldReleaseBody(request.body);
    const holdId = parsePayoutId(readRouteParam(request.params.holdId));
    const result = await (await this.resolveHold()).release(actor, holdId, body);
    return result.status === "REPLAY"
      ? { ...result, releasedCents: result.releasedCents.toString() }
      : { ...result, releasedCents: result.releasedCents.toString(), remainingCents: result.remainingCents.toString() };
  }

  async requestRefund(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyQuery(request.query);
    const chargeId = parsePayoutId(readRouteParam(request.params.chargeId));
    const body = parsePayoutRefundBody(request.body);
    const result = await (await this.resolveReconciliation()).requestRefund(actor, chargeId, body);
    return { refundId: result.refundId, amountCents: result.totalCents.toString(), replay: result.status === "REPLAY" };
  }

  async confirmDuplicateRefundCase(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyQuery(request.query);
    const body = parseDuplicateCaseConfirmBody(request.body);
    return (await this.resolveReconciliation()).confirmDuplicateRefundCase(actor, readRouteParam(request.params.caseId), body);
  }
}
