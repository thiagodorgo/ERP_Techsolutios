import type { Request } from "express";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { createDefaultYardService, type YardService } from "../yard/yard.service.js";
import { toPayoutRecipientDto, toPayoutRuleDto } from "./payout.dto.js";
import { createDefaultPayoutService } from "./index.js";
import type { PayoutService } from "./payout.service.js";
import { parseActivationBody, parseConfirmationBody, parseRecipientBody, parseRuleBody, parseRuleQuery } from "./payout.validators.js";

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

  async listRecipients(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    return { items: (await service.listRecipients(actor, yardId)).map(toPayoutRecipientDto) };
  }

  async createRecipient(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    return toPayoutRecipientDto(await service.createRecipient(actor, { yardId, ...parseRecipientBody(request.body) }));
  }

  async confirmRecipient(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    const body = parseConfirmationBody(request.body);
    return toPayoutRecipientDto(await service.confirmRecipientAccountInYard(actor, yardId, readRouteParam(request.params.recipientId), body.paymentAccountRef));
  }

  async getRule(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    const rule = await service.getActiveRule(actor, { yardId, ...parseRuleQuery(request.query) });
    return rule ? toPayoutRuleDto(rule) : null;
  }

  async createRule(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    return toPayoutRuleDto(await service.createDraftRule(actor, { yardId, ...parseRuleBody(request.body) }));
  }

  async activateRule(request: Request) {
    const { actor, yardId, service } = await this.scope(request);
    return toPayoutRuleDto(await service.activateDraftRuleInYard(actor, yardId, readRouteParam(request.params.ruleId), parseActivationBody(request.body)));
  }
}
