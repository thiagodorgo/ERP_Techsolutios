import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { AuctionError } from "./auction.types.js";
import { parseRequiredUuid } from "./auction.validators.js";
import type { AuctionLotDispatchRepository } from "./auction-lot-dispatch.repository.js";

// O ator mínimo para resolver escopo é { tenantId, userId } (resolveActorAccessScope só lê isso).
// A rota injeta o ator canônico (superset) e os testes DB injetam o par nu — ambos casam.
type DispatchActor = {
  readonly tenantId: string;
  readonly userId: string;
};

// B-LEG-M06-09 (F1) — serviço de envio de lote ao leiloeiro.
// Guarda de escopo fail-closed: evento inexistente OU fora do escopo do ator devolvem o MESMO 404
// `event_not_found` (não vaza a existência do evento). A permissão `auction:send_lot` é
// born-blocked na rota (E5), então aqui só há guardas de negócio + escopo.
export class AuctionLotDispatchService {
  constructor(
    private readonly repository: AuctionLotDispatchRepository,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  private async resolveScope(actor: DispatchActor): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) {
      return { organizationWide: true, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() };
    }
    return resolveActorAccessScope(this.accessScopes, actor);
  }

  async create(actor: DispatchActor, eventId: string, body: Record<string, unknown>): Promise<{ id: string }> {
    const id = parseRequiredUuid(eventId, "eventId");
    const auctioneerId = parseRequiredUuid(body.auctioneer_id, "auctioneer_id");

    const scope = await this.resolveScope(actor);
    const event = await this.repository.findEvent(actor.tenantId, id);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (!canAccessScopedResource(scope, { branchId: event.branchId })) {
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    }

    const auctioneer = await this.repository.findAuctioneer(actor.tenantId, auctioneerId);
    if (!auctioneer) throw new AuctionError(404, "AUCTIONEER_NOT_FOUND", "auctioneer_not_found", "Official auctioneer was not found.");
    if (!auctioneer.email) throw new AuctionError(422, "AUCTIONEER_EMAIL_MISSING", "auctioneer_email_missing", "The official auctioneer has no contact email.");

    return this.repository.createDispatch({
      tenantId: actor.tenantId,
      branchId: event.branchId,
      eventId: id,
      auctioneerId,
      recipientEmail: auctioneer.email,
      actorId: actor.userId,
    });
  }

  async list(actor: DispatchActor, eventId: string) {
    const id = parseRequiredUuid(eventId, "eventId");

    const scope = await this.resolveScope(actor);
    const event = await this.repository.findEvent(actor.tenantId, id);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (!canAccessScopedResource(scope, { branchId: event.branchId })) {
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    }

    return this.repository.listDispatches(actor.tenantId, id);
  }
}