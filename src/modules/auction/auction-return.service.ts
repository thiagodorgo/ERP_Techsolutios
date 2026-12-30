import { deriveBusinessDate } from "../../config/business-time.js";
import {
  canReadBranchResource, resolveReadableBranchResourceScope, type YardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import {
  canAccessRequiredYard, resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import { isValidCnpj, isValidCpf } from "../parties/party.validators.js";
import { requireAuctioneerSaleAmount } from "./auction.repository.js";
import type { AuctionService } from "./auction.service.js";
import { AuctionError, type AuctionActorContext } from "./auction.types.js";
import { parseRequiredUuid } from "./auction.validators.js";
import type { AuctionReturnRepository } from "./auction-return.repository.js";
import {
  RETURN_SITUATIONS, returnEntryDecided, returnEntryNotFound,
  type ReturnEntry, type ReturnEvent, type ReturnSituation, type ReturnWinner,
} from "./auction-return.types.js";

type Body = Record<string, unknown>;
type SalePort = Pick<AuctionService, "recordSale">;

const DOCUMENT_TYPES = ["CPF", "CNPJ", "OUTRO"] as const;
const WINNER_FIELDS = ["winner_name", "winner_document_type", "winner_document_number"] as const;

function invalid(status: 400 | 422, reason: string, message: string): AuctionError {
  return new AuctionError(status, "AUCTION_INVALID", reason, message);
}

function readBody(body: unknown, allowed: readonly string[]): Body {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !allowed.includes(key))) {
    throw invalid(400, "invalid_return_body", "O pedido tem um campo que não é aceito aqui.");
  }
  return body as Body;
}

function readText(value: unknown, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > max ? "" : text;
}

// Arrematante: ou os três dados, ou nenhum. O documento é conferido antes de entrar.
function readWinner(body: Body): ReturnWinner | undefined {
  if (WINNER_FIELDS.every((field) => body[field] == null || body[field] === "")) return undefined;
  const [name, documentType, rawNumber] = WINNER_FIELDS.map((field) => readText(body[field], 200)) as [string, string, string];
  if (!name || !documentType || !rawNumber) throw invalid(422, "winner_incomplete", "Preencha nome, tipo e número do documento do arrematante, ou deixe os três em branco.");
  if (!(DOCUMENT_TYPES as readonly string[]).includes(documentType)) throw invalid(422, "winner_document_type_invalid", "Escolha CPF, CNPJ ou outro documento.");
  if (documentType === "OUTRO") return { name, documentType, documentNumber: rawNumber };
  const digits = rawNumber.replace(/[.\-/\s]/g, "");
  if (!(documentType === "CPF" ? isValidCpf(digits) : isValidCnpj(digits))) throw invalid(422, "winner_document_invalid", `O ${documentType} informado não é válido.`);
  return { name, documentType, documentNumber: digits };
}

function readAmount(value: unknown): string {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(value)) {
    throw invalid(422, "invalid_sale_amount", "Informe o valor da venda em reais, com duas casas.");
  }
  return requireAuctioneerSaleAmount(value);
}

function readPage(query: Body): { readonly situation?: ReturnSituation; readonly page: number; readonly limit: number } {
  const situation = query.situation;
  if (situation !== undefined && !(RETURN_SITUATIONS as readonly unknown[]).includes(situation)) throw invalid(422, "situation_invalid", "Situação desconhecida.");
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 25 : Number(query.limit);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid(422, "page_invalid", "Paginação inválida.");
  return { situation: situation as ReturnSituation | undefined, page, limit };
}

// B-LEG-M06-07 — uma pessoa lança o valor do lote vendido; OUTRA confere, e só então a venda é gravada.
export class AuctionReturnService {
  constructor(
    private readonly repository: AuctionReturnRepository,
    private readonly sales: SalePort,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly yardBranches?: YardBranchReader,
  ) {}

  // Leilão inexistente, de outra organização ou fora do alcance respondem igual.
  private async openEvent(actor: AuctionActorContext, eventId: string): Promise<{ event: ReturnEvent; scope: EffectiveUserAccessScope }> {
    const id = parseRequiredUuid(eventId, "eventId");
    if (!this.accessScopes || !this.yardBranches) {
      throw new AuctionError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    const event = await this.repository.findEvent(actor.tenantId, id);
    const readable = await resolveReadableBranchResourceScope(scope, this.yardBranches, actor.tenantId);
    if (!event || !canReadBranchResource(readable, event.branchId)) {
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    }
    return { event, scope };
  }

  private async openEntry(actor: AuctionActorContext, eventId: string, entryId: string): Promise<{ event: ReturnEvent; entry: ReturnEntry }> {
    const { event, scope } = await this.openEvent(actor, eventId);
    const found = await this.repository.findEntry(actor.tenantId, event.id, parseRequiredUuid(entryId, "entryId"));
    if (!found || !canAccessRequiredYard(scope, found.yardId)) throw returnEntryNotFound();
    return { event, entry: found.entry };
  }

  async list(actor: AuctionActorContext, eventId: string, query: Body) {
    const { situation, page, limit } = readPage(query);
    const { event, scope } = await this.openEvent(actor, eventId);
    const items = (await this.repository.listItems(actor.tenantId, event.id)).filter((item) => canAccessRequiredYard(scope, item.yardId));
    const counts = Object.fromEntries(RETURN_SITUATIONS.map((key) => [key, items.filter((item) => item.situation === key).length]));
    const filtered = situation ? items.filter((item) => item.situation === situation) : items;
    const can = (permission: string) => (actor.permissions as readonly string[]).includes(permission);
    const canLaunch = can("auction:record_return") && can("impound:transition") && event.status !== "CANCELLED";
    return {
      event, counts, page, limit, total: filtered.length, items: filtered.slice((page - 1) * limit, page * limit),
      held: event.auctionOn <= deriveBusinessDate(new Date()), canLaunch, canReview: canLaunch && canReadNonDebtMoney(actor.permissions),
    };
  }

  async launch(actor: AuctionActorContext, eventId: string, rawBody: unknown) {
    const body = readBody(rawBody, ["client_action_id", "item_id", "sale_amount", ...WINNER_FIELDS]);
    const clientActionId = parseRequiredUuid(body.client_action_id, "client_action_id");
    const itemId = parseRequiredUuid(body.item_id, "item_id");
    const saleAmount = readAmount(body.sale_amount);
    const winner = readWinner(body);
    const { event, scope } = await this.openEvent(actor, eventId);
    this.assertEventHeld(event);
    const result = await this.repository.launch({
      tenantId: actor.tenantId, eventId: event.id, itemId, clientActionId, saleAmount, winner, actorId: actor.userId, scope,
    });
    return { ...result, eventId: event.id };
  }

  async confirm(actor: AuctionActorContext, eventId: string, entryId: string, rawBody: unknown) {
    readBody(rawBody, []);
    // Quem não vê valores não tem o que conferir.
    if (!canReadNonDebtMoney(actor.permissions)) {
      throw new AuctionError(403, "FORBIDDEN", "return_review_requires_money", "Conferir o retorno exige ver os valores do leilão.");
    }
    const { event, entry } = await this.openEntry(actor, eventId, entryId);
    if (entry.createdBy === actor.userId) {
      throw new AuctionError(403, "FORBIDDEN", "self_review_forbidden", "Quem lançou o valor não pode conferir. Peça a outra pessoa.");
    }
    const done = { entryId: entry.id, eventId: event.id, processId: entry.processId };
    if (this.isConfirmedBy(entry, actor)) return { ...done, created: false };
    if (entry.status !== "PENDING") throw returnEntryDecided();
    this.assertEventHeld(event);
    try {
      await this.sales.recordSale(actor, entry.processId, {
        round_number: entry.roundNumber, sold_amount: entry.saleAmount, winner_name: entry.winner?.name,
        winner_document_type: entry.winner?.documentType, winner_document_number: entry.winner?.documentNumber,
      }, event.id, {
        allowExternalSale: true,
        // A autoria da venda é de quem lançou: a confirmação do pagamento e a entrega seguem pedindo outra pessoa.
        recordedBy: entry.createdBy,
        onSold: this.repository.confirmInSale({ tenantId: actor.tenantId, entryId: entry.id, actorId: actor.userId, occurredAt: new Date() }),
      });
    } catch (error) {
      // Duplo clique da mesma pessoa: a primeira chamada gravou, a segunda só repete a resposta.
      const now = error instanceof AuctionError ? await this.repository.findEntry(actor.tenantId, event.id, entry.id) : undefined;
      if (now && this.isConfirmedBy(now.entry, actor)) return { ...done, created: false };
      throw error;
    }
    return { ...done, created: true };
  }

  async sendBack(actor: AuctionActorContext, eventId: string, entryId: string, rawBody: unknown) {
    const body = readBody(rawBody, ["reason"]);
    const reason = readText(body.reason, 500);
    if (!reason) throw invalid(422, "reason_invalid", "Escreva o motivo, com até 500 letras.");
    const { event, entry } = await this.openEntry(actor, eventId, entryId);
    // Quem lançou pode retirar o próprio lançamento; os demais precisam ver o valor que estão recusando.
    if (entry.createdBy !== actor.userId && !canReadNonDebtMoney(actor.permissions)) {
      throw new AuctionError(403, "FORBIDDEN", "return_review_requires_money", "Conferir o retorno exige ver os valores do leilão.");
    }
    const done = { entryId: entry.id, eventId: event.id };
    if (entry.status === "RETURNED" && entry.reviewedBy === actor.userId && entry.reviewReason === reason) return { ...done, created: false };
    await this.repository.sendBack({ tenantId: actor.tenantId, entryId: entry.id, actorId: actor.userId, reason, occurredAt: new Date() });
    return { ...done, created: true };
  }

  private isConfirmedBy(entry: ReturnEntry, actor: AuctionActorContext): boolean {
    return entry.status === "CONFIRMED" && entry.reviewedBy === actor.userId;
  }

  private assertEventHeld(event: ReturnEvent): void {
    if (event.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Este leilão foi cancelado.");
    if (event.auctionOn > deriveBusinessDate(new Date())) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_not_held", "O leilão ainda não aconteceu. O retorno abre no dia do leilão.");
    }
  }
}
