import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { PayoutLedgerDetail, PayoutLedgerFilter, PayoutLedgerReach, PayoutLedgerReader } from "./payout-ledger.types.js";
import { PayoutError, type PayoutActor } from "./payout.types.js";

type ReachResolver = (input: { readonly tenantId: string; readonly actorUserId: string }) => Promise<EffectiveUserAccessScope>;

/** Leitura dos repasses. A organização vem do ator, e quem é restrito a pátio só recebe, soma e abre os seus. */
export class PayoutLedgerService {
  constructor(
    private readonly reader: PayoutLedgerReader,
    private readonly clock: () => Date = () => new Date(),
    private readonly reachOf: ReachResolver = resolveActorReach,
  ) {}

  private async reach(actor: PayoutActor): Promise<PayoutLedgerReach> {
    const scope = await this.reachOf({ tenantId: actor.tenantId, actorUserId: actor.userId });
    return { tenantId: actor.tenantId, ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds] }) };
  }

  async list(actor: PayoutActor, filter: PayoutLedgerFilter) {
    return this.reader.list(await this.reach(actor), filter, this.clock());
  }

  async summary(actor: PayoutActor) {
    return this.reader.summary(await this.reach(actor), this.clock());
  }

  async get(actor: PayoutActor, payoutId: string): Promise<PayoutLedgerDetail> {
    const found = await this.reader.find(await this.reach(actor), payoutId);
    if (!found) throw new PayoutError(404, "not_found", "Payout resource was not found.");
    return found;
  }
}
