import {
  canAccessScopedResource,
  resolveEffectiveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import {
  canReadBranchResource,
  resolveReadableBranchResourceScope,
  type YardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import { AuctionError } from "./auction.types.js";
import { parseRequiredUuid } from "./auction.validators.js";
import { AuctionLotDispatchPackageOutdatedError, type AuctionLotDispatchRepository } from "./auction-lot-dispatch.repository.js";
import { canAccessLotVehicles, lotDispatchNotFound } from "./auction-lot-dispatch.scope.js";
import {
  assertDispatchAuctioneerActive,
  assertLotDispatchSendStatus,
  auctioneerNotFound,
  lotDispatchNotReady,
  type ScopedAuctionLotDispatchListItem,
} from "./auction-lot-dispatch.types.js";
import { issueLotLink } from "./auction-lot-link.js";
import { buildLotMail, type LotMail } from "./auction-lot-mailer.js";
import { randomUUID } from "node:crypto";

// O ator mínimo para resolver escopo é { tenantId, userId } (resolveActorAccessScope só lê isso).
// A rota injeta o ator canônico (superset) e os testes DB injetam o par nu — ambos casam.
type DispatchActor = {
  readonly tenantId: string;
  readonly userId: string;
};

export const LOT_DISPATCH_AUDIT_KEYS = ["dispatchId", "eventId", "version", "status", "attemptNo"] as const;

function assertDispatchInScope(scope: EffectiveUserAccessScope, dispatch: ScopedAuctionLotDispatchListItem): void {
  if (!canAccessScopedResource(scope, { branchId: dispatch.branchId }) || !canAccessLotVehicles(scope, dispatch.vehicleYardIds)) {
    throw new AuctionError(404, "AUCTION_LOT_DISPATCH_NOT_FOUND", "lot_dispatch_not_found", "Lot dispatch was not found.");
  }
}

type SendOptions = {
  readonly senderDomain?: string;
  readonly providerAvailable?: boolean;
  readonly portalBaseUrl?: string;
  readonly now?: () => Date;
};

function assertDispatchBody(body: unknown, allowedField?: string): asserts body is Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== allowedField)) {
    throw new AuctionError(400, "INVALID_LOT_DISPATCH_BODY", "invalid_lot_dispatch_body", "Unexpected lot dispatch request body.");
  }
}

// B-LEG-M06-09 (F1) — serviço de envio de lote ao leiloeiro.
// Guarda de escopo fail-closed: evento inexistente OU fora do escopo do ator devolvem o MESMO 404
// `event_not_found` (não vaza a existência do evento). A permissão `auction:send_lot` é
// born-blocked na rota (E5), então aqui só há guardas de negócio + escopo.
export class AuctionLotDispatchService {
  constructor(
    private readonly repository: AuctionLotDispatchRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly sendOptions: SendOptions = {},
    private readonly yardBranches?: YardBranchReader,
  ) {}

  private async resolveScope(actor: DispatchActor): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) {
      throw new AuctionError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    // O MESMO resolvedor de alcance do restante do leilão: `readEffectiveReachForTenant` quando o leitor for o
    // canônico (RlsUserAccessScopeRepository) — filial legada e grupo materializam seus pátios derivados; sem abrir
    // pátio de outro grupo nem de outra organização (o fallback é o listByUserForTenant canônico).
    return resolveEffectiveActorAccessScope(this.accessScopes, actor);
  }

  async create(actor: DispatchActor, eventId: string, body: unknown): Promise<{ id: string }> {
    assertDispatchBody(body, "auctioneer_id");
    const id = parseRequiredUuid(eventId, "eventId");
    const auctioneerId = parseRequiredUuid(body.auctioneer_id, "auctioneer_id");

    const scope = await this.resolveScope(actor);
    const event = await this.repository.findEvent(actor.tenantId, id);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (!canAccessScopedResource(scope, { branchId: event.branchId })) {
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    }

    const auctioneer = await this.repository.findAuctioneer(actor.tenantId, auctioneerId);
    if (!auctioneer) throw auctioneerNotFound();
    const readable = await resolveReadableBranchResourceScope(scope, this.yardBranches ?? {
      listYardBranches: async () => {
        throw new AuctionError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
      },
    }, actor.tenantId);
    if (!canReadBranchResource({ ...readable, includesGlobal: true }, auctioneer.branchId)) throw auctioneerNotFound();
    assertDispatchAuctioneerActive(auctioneer.status);
    if (!auctioneer.email) throw new AuctionError(422, "AUCTIONEER_EMAIL_MISSING", "auctioneer_email_missing", "The official auctioneer has no contact email.");

    try {
      return await this.repository.createDispatch({
        tenantId: actor.tenantId,
        branchId: event.branchId,
        scope,
        eventId: id,
        auctioneerId,
        auctioneerSnapshot: { branchId: auctioneer.branchId },
        recipientEmail: auctioneer.email,
        actorId: actor.userId,
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = String((error as { message?: string }).message ?? error);
      const details = JSON.stringify(error);
      if (code === "P2002" || (code === "P2010" && /23505|unique|duplicate/i.test(`${message}${details}`)) || /unique|duplicate/i.test(message)) {
        throw new AuctionError(409, "AUCTION_LOT_DISPATCH_EXISTS", "lot_dispatch_already_exists", "A dispatch already exists for this event and auctioneer.");
      }
      throw error;
    }
  }


  async list(actor: DispatchActor, eventId: string) {
    const id = parseRequiredUuid(eventId, "eventId");

    const scope = await this.resolveScope(actor);
    const event = await this.repository.findEvent(actor.tenantId, id);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (!canAccessScopedResource(scope, { branchId: event.branchId })) {
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    }

    const now = this.sendOptions.now?.() ?? new Date();
    return this.repository.listDispatches(actor.tenantId, id, scope, now);
  }

  async send(actor: DispatchActor, eventId: string, dispatchId: string, body: unknown = {}, resend = false): Promise<{
    readonly attemptId: string;
    readonly attemptNo: number;
    readonly mail: LotMail;
  }> {
    assertDispatchBody(body);
    if (!this.sendOptions.providerAvailable) {
      throw new AuctionError(503, "LOT_MAIL_PROVIDER_UNAVAILABLE", "lot_mail_provider_unavailable", "Lot mail provider is unavailable.");
    }
    const parsedEventId = parseRequiredUuid(eventId, "eventId");
    const parsedDispatchId = parseRequiredUuid(dispatchId, "dispatchId");
    const scope = await this.resolveScope(actor);
    const dispatch = await this.repository.findDispatch(actor.tenantId, parsedEventId, parsedDispatchId);
    if (!dispatch || !canAccessScopedResource(scope, { branchId: dispatch.eventBranchId })) throw lotDispatchNotFound();
    assertDispatchInScope(scope, dispatch);
    assertLotDispatchSendStatus(dispatch.status, resend);
    if (!dispatch.artifactRef) throw lotDispatchNotReady();

    const ccEmails = [...new Set((await this.repository.listAuthorizedCopyEmails(actor.tenantId, dispatch.branchId)).map((email) => email.toLowerCase()))].sort();
    const frozen = { managerEmail: ccEmails[0] ?? "" };
    const mailInput = { cc: frozen.managerEmail };
    const now = (this.sendOptions.now ?? (() => new Date()))();
    const downloadId = randomUUID();
    const confirmId = randomUUID();
    const [download, confirm] = await Promise.all([
      issueLotLink({ tenantId: actor.tenantId, tokenId: downloadId, kind: "DOWNLOAD", now }),
      issueLotLink({ tenantId: actor.tenantId, tokenId: confirmId, kind: "CONFIRM", now }),
    ]);
    const senderEmail = `leilao@${this.sendOptions.senderDomain ?? "patiosul.com.br"}`;
    const subject = `Lote ${dispatch.eventName ?? dispatch.eventId} — ${dispatch.branchName ?? "Organização"}`;
    const prefix = (this.sendOptions.portalBaseUrl ?? "").replace(/\/$/, "");
    const mail = buildLotMail({
      from: senderEmail,
      to: dispatch.recipientEmail,
      cc: mailInput.cc ? [mailInput.cc, ...ccEmails.slice(1)] : [],
      subject,
      text: `O lote está disponível por 7 dias.\nDownload: ${prefix}/portal/v1/auctioneer/links/${download.envelope}\nConfirmação: ${prefix}/portal/v1/auctioneer/links/${confirm.envelope}`,
    });
    const attempt = await this.repository.createSendAttempt({
      tenantId: actor.tenantId, dispatchId: dispatch.id, actorId: actor.userId, senderEmail,
      ccEmails: mail.cc, subject,
      downloadToken: { id: downloadId, hash: download.nonceHash, expiresAt: download.expiresAt },
      confirmToken: { id: confirmId, hash: confirm.nonceHash, expiresAt: confirm.expiresAt },
      resend,
    }).catch((error: unknown) => {
      if (error instanceof AuctionLotDispatchPackageOutdatedError) {
        throw new AuctionError(
          409,
          "LOT_DISPATCH_PACKAGE_OUTDATED",
          "lot_dispatch_package_outdated",
          resend
            ? "Prepare um novo pacote com os veículos que restaram antes de reenviar."
            : "Prepare um novo pacote com os veículos que restaram antes de enviar.",
        );
      }
      throw error;
    });
    return { ...attempt, mail };
  }
}
