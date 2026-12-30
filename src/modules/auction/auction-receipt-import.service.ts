import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { deriveBusinessDate } from "../../config/business-time.js";
import { resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { DispatchResult } from "../impound/impound.notification-dispatch.types.js";
import { DISPATCH_RESULTS } from "../impound/impound.notification-dispatch.types.js";
import { AuctionError, type AuctionActorContext } from "./auction.types.js";
import { parseRequiredUuid } from "./auction.validators.js";

export type ReceiptInput = { readonly plate: string; readonly arNumber: string; readonly returnedAt: string; readonly result: string; readonly note: string };
export type ReceiptLine = ReceiptInput & { readonly line: number; readonly status: "APPLIED" | "REPLAYED" | "WAITING"; readonly reason: string | null; readonly processId?: string };
export type ReceiptBatch = { readonly id: string; readonly clientActionId: string; readonly createdAt: string; readonly rows: readonly ReceiptLine[]; readonly interrupted?: boolean };
export type ReceiptCandidate = { readonly id: string; readonly processId: string; readonly notificationId: string; readonly sentAt: Date; readonly returnedAt?: Date | null; readonly result?: string | null; readonly note?: string | null };
export interface ReceiptImportRepository {
  submit(actor: AuctionActorContext, clientActionId: string, fingerprint: string, rows: readonly ReceiptInput[], scope: EffectiveUserAccessScope): Promise<ReceiptBatch>;
  get(actor: AuctionActorContext, id: string, scope: EffectiveUserAccessScope): Promise<ReceiptBatch | undefined>;
  list(actor: AuctionActorContext): Promise<readonly { id: string; createdAt: string; waiting: number }[]>;
}

export const receiptPlate = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const receiptAr = (value: string) => value.replace(/\s+/g, "").toUpperCase();
const boundedText = (value: unknown) => {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (text.length > 1000) throw new AuctionError(422, "AUCTION_INVALID", "receipt_input_too_long", "Cada campo do aviso de recebimento pode ter até 1.000 caracteres.");
  return text;
};
function validReceiptDate(value: string): boolean {
  const day = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(value)?.[1];
  if (!day) return false;
  const calendar = new Date(`${day}T00:00:00Z`), instant = new Date(value);
  return Number.isFinite(calendar.getTime()) && calendar.toISOString().slice(0, 10) === day && Number.isFinite(instant.getTime());
}
export const waitingReceipt = (row: ReceiptInput, line: number, reason: string): ReceiptLine => ({ plate: row.plate, arNumber: row.arNumber, returnedAt: row.returnedAt, result: row.result, note: row.note, line, status: "WAITING", reason });

export async function applyReceiptLine(row: ReceiptInput, line: number, find: () => Promise<readonly ReceiptCandidate[]>, record: (candidate: ReceiptCandidate, date: Date, result: DispatchResult) => Promise<void>): Promise<ReceiptLine> {
  const date = new Date(row.returnedAt);
  if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(row.plate) || !row.arNumber || row.arNumber.length > 100 || !validReceiptDate(row.returnedAt) || date > new Date() || !(DISPATCH_RESULTS as readonly string[]).includes(row.result) || row.note.length > 1000 || (row.result === "OTHER" && !row.note)) return waitingReceipt(row, line, "receipt_input_invalid");
  const candidates = await find();
  if (candidates.length !== 1) return waitingReceipt(row, line, candidates.length === 0 ? "receipt_not_matched" : "receipt_ambiguous");
  const candidate = candidates[0];
  if (deriveBusinessDate(date) < deriveBusinessDate(candidate.sentAt)) return waitingReceipt(row, line, "receipt_before_dispatch");
  if (candidate.returnedAt) {
    if (candidate.returnedAt.getTime() !== date.getTime() || candidate.result !== row.result || (candidate.note ?? "") !== row.note) return waitingReceipt(row, line, "receipt_return_differs");
    return { ...row, line, status: "REPLAYED", reason: null, processId: candidate.processId };
  }
  await record(candidate, date, row.result as DispatchResult);
  return { ...row, line, status: "APPLIED", reason: null, processId: candidate.processId };
}

export class AuctionReceiptImportService {
  constructor(private readonly repository: ReceiptImportRepository, private readonly scopes: UserAccessScopeReader) {}
  private publicBatch(batch: ReceiptBatch): ReceiptBatch {
    return { ...batch, rows: batch.rows.map(({ processId: _processId, ...row }) => row) };
  }
  private async scope(actor: AuctionActorContext) {
    if (!actor.permissions.includes("impound:notify") || !actor.permissions.includes("impound:read")) throw new AuctionError(403, "AUCTION_PERMISSION_DENIED", "permission_required", "Você não tem permissão para registrar os avisos de recebimento.");
    return resolveActorAccessScope(this.scopes, actor);
  }
  async submit(actor: AuctionActorContext, body: Record<string, unknown>): Promise<ReceiptBatch> {
    const scope = await this.scope(actor);
    const clientActionId = parseRequiredUuid(body.client_action_id, "client_action_id");
    if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 200) throw new AuctionError(422, "AUCTION_INVALID", "receipt_rows_required", "Informe de 1 a 200 avisos de recebimento.");
    const rows: ReceiptInput[] = body.rows.map((value: unknown) => {
      const row = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
      const date = boundedText(row.returned_at);
      const instant = new Date(date);
      return { plate: receiptPlate(boundedText(row.plate)), arNumber: receiptAr(boundedText(row.ar_number)), returnedAt: validReceiptDate(date) ? instant.toISOString() : date, result: boundedText(row.result).toUpperCase(), note: boundedText(row.note) };
    });
    const fingerprint = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    return this.publicBatch(await this.repository.submit(actor, clientActionId, fingerprint, rows, scope));
  }
  async get(actor: AuctionActorContext, id: string): Promise<ReceiptBatch> {
    const scope = await this.scope(actor);
    const batch = await this.repository.get(actor, parseRequiredUuid(id, "import_id"), scope);
    if (!batch) throw new AuctionError(404, "AUCTION_NOT_FOUND", "receipt_import_not_found", "Processamento não encontrado.");
    return this.publicBatch(batch);
  }
  async list(actor: AuctionActorContext) { await this.scope(actor); return this.repository.list(actor); }
}

let defaultService: Promise<AuctionReceiptImportService> | undefined;
export function createDefaultAuctionReceiptImportService(): Promise<AuctionReceiptImportService> {
  return defaultService ??= (async () => {
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
      const [{ getMemoryUserAccessScopeStoreForTests }, { MemoryReceiptImportRepository }] = await Promise.all([import("../core-saas/services/user-access-scope.service.js"), import("./auction-receipt-import.memory.js")]);
      return new AuctionReceiptImportService(new MemoryReceiptImportRepository(), getMemoryUserAccessScopeStoreForTests());
    }
    const [{ prisma }, { RlsUserAccessScopeRepository }, { PrismaReceiptImportRepository }] = await Promise.all([import("../../database/prisma.js"), import("../core-saas/repositories/user-access-scope.repository.js"), import("./auction-receipt-import.prisma.js")]);
    return new AuctionReceiptImportService(new PrismaReceiptImportRepository(prisma), new RlsUserAccessScopeRepository(prisma));
  })();
}
