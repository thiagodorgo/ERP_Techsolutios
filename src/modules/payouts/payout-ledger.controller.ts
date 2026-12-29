import type { Request } from "express";
import { env } from "../../config/env.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { PayoutLedgerService } from "./payout-ledger.service.js";
import { EmptyPayoutLedgerReader } from "./payout-ledger.types.js";
import { parseEmptyQuery, parseLedgerQuery, parsePayoutId } from "./payout.validators.js";

export type PayoutLedgerResolver = () => Promise<PayoutLedgerService>;

export async function createDefaultPayoutLedgerService(): Promise<PayoutLedgerService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new PayoutLedgerService(new EmptyPayoutLedgerReader());
  const [{ prisma }, { RlsPrismaPayoutLedgerReader }] = await Promise.all([import("../../database/prisma.js"), import("./payout-ledger.prisma.js")]);
  return new PayoutLedgerService(new RlsPrismaPayoutLedgerReader(prisma));
}

export class PayoutLedgerController {
  constructor(private readonly resolveLedger: PayoutLedgerResolver = createDefaultPayoutLedgerService) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const filter = parseLedgerQuery(request.query);
    const { rows, total } = await (await this.resolveLedger()).list(actor, filter);
    return { items: rows, page: filter.page, pageSize: filter.pageSize, total };
  }

  async summary(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyQuery(request.query);
    return (await this.resolveLedger()).summary(actor);
  }

  async get(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyQuery(request.query);
    return (await this.resolveLedger()).get(actor, parsePayoutId(readRouteParam(request.params.payoutId)));
  }
}
