import type { Request } from "express";
import { env } from "../../config/env.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { PayoutLedgerService } from "./payout-ledger.service.js";
import { EmptyPayoutLedgerReader } from "./payout-ledger.types.js";
import { EmptyPayoutReconciliationReader, PayoutReconciliationService } from "./payout-reconciliation.service.js";
import { PayoutHoldService } from "./payout-hold.service.js";
import { PayoutError } from "./payout.types.js";
import { parseEmptyQuery, parseLedgerQuery, parsePayoutId } from "./payout.validators.js";

export type PayoutLedgerResolver = () => Promise<PayoutLedgerService>;

export async function createDefaultPayoutLedgerService(): Promise<PayoutLedgerService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new PayoutLedgerService(new EmptyPayoutLedgerReader());
  const [{ prisma }, { RlsPrismaPayoutLedgerReader }] = await Promise.all([import("../../database/prisma.js"), import("./payout-ledger.prisma.js")]);
  return new PayoutLedgerService(new RlsPrismaPayoutLedgerReader(prisma));
}

export type PayoutReconciliationResolver = () => Promise<PayoutReconciliationService>;

export async function createDefaultPayoutReconciliationService(): Promise<PayoutReconciliationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new PayoutReconciliationService(new EmptyPayoutReconciliationReader());
  const [{ prisma }, { RlsPrismaPayoutReconciliationReader, RlsPrismaPayoutReconciliationWriter }] = await Promise.all([
    import("../../database/prisma.js"), import("./payout-reconciliation-prisma.repository.js"),
  ]);
  return new PayoutReconciliationService(new RlsPrismaPayoutReconciliationReader(prisma), undefined, new RlsPrismaPayoutReconciliationWriter(prisma), prisma);
}

export type PayoutHoldReleaseResolver = () => Promise<PayoutHoldService>;

export async function createDefaultPayoutHoldService(): Promise<PayoutHoldService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw new PayoutError(503, "unavailable", "Hold release requires persistence.");
  const [{ prisma }, { PayoutHoldService }] = await Promise.all([import("../../database/prisma.js"), import("./payout-hold.service.js")]);
  return new PayoutHoldService(prisma);
}

export class PayoutLedgerController {
  constructor(
    private readonly resolveLedger: PayoutLedgerResolver = createDefaultPayoutLedgerService,
    private readonly resolveReconciliation: PayoutReconciliationResolver = createDefaultPayoutReconciliationService,
  ) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const filter = parseLedgerQuery(request.query);
    const { rows, total, totalAmount } = await (await this.resolveLedger()).list(actor, filter);
    return { items: rows, page: filter.page, pageSize: filter.pageSize, total, totalAmount };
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

  async reconciliation(request: Request) {
    const actor = requireTenantContext(request);
    parseEmptyQuery(request.query);
    return (await this.resolveReconciliation()).get(actor, parsePayoutId(readRouteParam(request.params.intentId)));
  }
}
