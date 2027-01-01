import { randomUUID } from "node:crypto";

import { getMemoryApprovalRepository } from "../work-orders/approval.repository.js";
import type { ApprovalStatus, OperationalApproval, RequestOperationalApprovalInput } from "../work-orders/approval.types.js";
import { computeQuoteTotal } from "./purchase-quote.validators.js";
import type {
  CreatePurchaseQuoteInput,
  ListPurchaseQuotesInput,
  ListPurchaseQuotesResult,
  PurchaseQuote,
  PurchaseQuoteItem,
  PurchaseQuoteItemInput,
  PurchaseQuoteStatus,
  UpdatePurchaseQuoteDraftInput,
} from "./purchase-quote.types.js";

/** Transição de estado por CAS: só grava se o estado atual for `from`. `freeze` congela os valores (aprovação). */
export type PurchaseQuoteTransition = {
  readonly tenantId: string;
  readonly id: string;
  readonly from: readonly PurchaseQuoteStatus[];
  readonly to: PurchaseQuoteStatus;
  readonly approvalId?: string;
  readonly freeze?: boolean;
  readonly at: Date;
};

/** Snapshot público, sem identificadores de organização, pátio ou outros recursos internos. */
export type SharedPurchaseQuote = {
  readonly supplier: string | null;
  readonly title: string;
  readonly total: string;
  readonly items: readonly { readonly description: string; readonly partNumber: string | null; readonly quantity: string; readonly unitValue: string }[];
};

export function makeShareSnapshot(quote: PurchaseQuote): SharedPurchaseQuote {
  const items = quote.items.map((item) => ({ description: item.description, partNumber: item.part_number, quantity: item.quantity, unitValue: item.unit_value }));
  return { supplier: quote.supplier_name, title: quote.title, total: computeQuoteTotal(quote.items), items };
}

export type PurchaseQuoteShareMarkers = {
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly quoteStatus: string;
};

/**
 * As operações da cotação dentro de UMA unidade (em banco: uma transação sob o contexto RLS da organização). A pendência
 * de aprovação é criada pela MESMA unidade (envio atômico: estado `submitted` + pendência + vínculo, ou nada).
 */
export interface PurchaseQuoteStore {
  findById(tenantId: string, id: string): Promise<PurchaseQuote | undefined>;
  readShareMarkers(tenantId: string, id: string, yardId: string | null): Promise<PurchaseQuoteShareMarkers | undefined>;
  createShare(tenantId: string, id: string, yardId: string | null, hash: string, expiresAt: Date): Promise<boolean>;
  revokeShare(tenantId: string, id: string, yardId: string | null, at: Date): Promise<boolean>;
  list(input: ListPurchaseQuotesInput): Promise<ListPurchaseQuotesResult>;
  create(input: CreatePurchaseQuoteInput): Promise<PurchaseQuote>;
  /** Edição do rascunho por CAS (`status = 'draft'`); `undefined` se não existe ou deixou de ser rascunho. */
  updateDraft(input: UpdatePurchaseQuoteDraftInput, at: Date): Promise<PurchaseQuote | undefined>;
  transition(input: PurchaseQuoteTransition): Promise<PurchaseQuote | undefined>;
  requestApproval(input: RequestOperationalApprovalInput): Promise<OperationalApproval>;
  /** A AUTORIDADE da decisão é a linha durável de `operational_approvals`, não o estado da cotação. */
  readApprovalStatus(tenantId: string, approvalId: string): Promise<ApprovalStatus | undefined>;
}

export interface PurchaseQuoteRepository {
  withTenant<T>(tenantId: string, work: (store: PurchaseQuoteStore) => Promise<T>): Promise<T>;
  consumeShare(hash: string, at: Date, remoteHash: string | null): Promise<SharedPurchaseQuote | undefined>;
  reset?(): void;
}

type MemoryQuote = Omit<PurchaseQuote, "items"> & { items: PurchaseQuoteItem[] };

export class InMemoryPurchaseQuoteRepository implements PurchaseQuoteRepository, PurchaseQuoteStore {
  private readonly quotes = new Map<string, MemoryQuote>();
  private readonly shares = new Map<string, { tenantId: string; quoteId: string; hash: string; expiresAt: Date; usedAt: Date | null; revokedAt: Date | null; snapshot: SharedPurchaseQuote }>();
  readonly shareAccess: { tenantId: string; quoteId: string; openedAt: Date; consumed: boolean; remoteHash: string | null }[] = [];

  constructor(private readonly approvals = getMemoryApprovalRepository()) {}

  async withTenant<T>(_tenantId: string, work: (store: PurchaseQuoteStore) => Promise<T>): Promise<T> {
    return work(this);
  }

  reset(): void {
    for (const quote of this.quotes.values()) {
      this.approvals.setPurchaseCreator(quote.tenant_id, "purchase_quote", quote.id, null);
    }
    this.quotes.clear();
    this.shares.clear();
    this.shareAccess.length = 0;
  }

  async findById(tenantId: string, id: string): Promise<PurchaseQuote | undefined> {
    const quote = this.quotes.get(id);
    return quote && quote.tenant_id === tenantId ? clone(quote) : undefined;
  }

  async readShareMarkers(tenantId: string, id: string, yardId: string | null): Promise<PurchaseQuoteShareMarkers | undefined> {
    const quote = this.quotes.get(id);
    if (!quote || quote.tenant_id !== tenantId || quote.yard_id !== yardId) return undefined;
    const share = this.shares.get(id);
    if (!share) return undefined;
    return { expiresAt: share.expiresAt, usedAt: share.usedAt, revokedAt: share.revokedAt, quoteStatus: quote.status };
  }

  async createShare(tenantId: string, id: string, yardId: string | null, hash: string, expiresAt: Date): Promise<boolean> {
    const quote = this.quotes.get(id);
    if (!quote || quote.tenant_id !== tenantId || quote.yard_id !== yardId || quote.status === "void") return false;
    this.shares.set(id, { tenantId, quoteId: id, hash, expiresAt, usedAt: null, revokedAt: null, snapshot: makeShareSnapshot(quote) });
    return true;
  }

  async revokeShare(tenantId: string, id: string, yardId: string | null, at: Date): Promise<boolean> {
    const quote = this.quotes.get(id);
    if (!quote || quote.tenant_id !== tenantId || quote.yard_id !== yardId) return false;
    const share = this.shares.get(id);
    if (share) {
      share.revokedAt = at;
      this.shareAccess.push({ tenantId, quoteId: id, openedAt: at, consumed: false, remoteHash: null });
    }
    return true;
  }

  async consumeShare(hash: string, at: Date, remoteHash: string | null): Promise<SharedPurchaseQuote | undefined> {
    const share = [...this.shares.values()].find((candidate) => candidate.hash === hash);
    if (!share) return undefined;
    const quote = this.quotes.get(share.quoteId);
    if (!quote) return undefined;
    const consumed = quote.status !== "void" && !share.usedAt && !share.revokedAt && share.expiresAt.getTime() > at.getTime();
    if (consumed) share.usedAt = at;
    this.shareAccess.push({ tenantId: share.tenantId, quoteId: share.quoteId, openedAt: at, consumed, remoteHash });
    return consumed ? structuredClone(share.snapshot) : undefined;
  }

  async list(input: ListPurchaseQuotesInput): Promise<ListPurchaseQuotesResult> {
    const yardSet = input.yardIds ? new Set(input.yardIds) : undefined;
    const partNumber = input.partNumber?.toLowerCase();
    const matched = [...this.quotes.values()]
      .filter((quote) => quote.tenant_id === input.tenantId)
      .filter((quote) => !yardSet || (quote.yard_id !== null && yardSet.has(quote.yard_id)))
      .filter((quote) => !input.status || quote.status === input.status)
      .filter((quote) => !input.supplierId || quote.supplier_id === input.supplierId)
      .filter((quote) => !input.vehicleId || quote.vehicle_id === input.vehicleId)
      .filter((quote) => !partNumber || quote.items.some((item) => item.part_number?.toLowerCase() === partNumber))
      .sort((left, right) => right.created_at.getTime() - left.created_at.getTime() || left.id.localeCompare(right.id));
    return {
      items: matched.slice(input.offset, input.offset + input.limit).map(clone),
      total: matched.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async create(input: CreatePurchaseQuoteInput): Promise<PurchaseQuote> {
    const now = new Date();
    const quote: MemoryQuote = {
      id: randomUUID(),
      tenant_id: input.tenantId,
      supplier_id: input.supplierId,
      supplier_name: input.supplierName,
      vehicle_id: input.vehicleId,
      yard_id: input.yardId,
      title: input.title,
      notes: input.notes,
      status: "draft",
      approval_id: null,
      frozen_total: null,
      frozen_at: null,
      requested_by: input.requestedBy,
      submitted_at: null,
      decided_at: null,
      created_at: now,
      updated_at: now,
      items: toItems(input.items),
    };
    this.quotes.set(quote.id, quote);
    this.approvals.setPurchaseCreator(quote.tenant_id, "purchase_quote", quote.id, quote.requested_by, quote.yard_id);
    return clone(quote);
  }

  async updateDraft(input: UpdatePurchaseQuoteDraftInput, at: Date): Promise<PurchaseQuote | undefined> {
    const quote = this.quotes.get(input.id);
    if (!quote || quote.tenant_id !== input.tenantId || quote.status !== "draft") return undefined;
    const next: MemoryQuote = {
      ...quote,
      ...(input.supplierId !== undefined ? { supplier_id: input.supplierId, supplier_name: input.supplierName ?? null } : {}),
      ...(input.vehicleId !== undefined ? { vehicle_id: input.vehicleId } : {}),
      ...(input.yardId !== undefined ? { yard_id: input.yardId } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      items: input.items !== undefined ? toItems(typeof input.items === "function" ? input.items(clone(quote).items) : input.items) : quote.items,
      updated_at: at,
    };
    this.quotes.set(quote.id, next);
    this.approvals.setPurchaseCreator(next.tenant_id, "purchase_quote", next.id, next.requested_by, next.yard_id);
    return clone(next);
  }

  async transition(input: PurchaseQuoteTransition): Promise<PurchaseQuote | undefined> {
    const quote = this.quotes.get(input.id);
    if (!quote || quote.tenant_id !== input.tenantId || !input.from.includes(quote.status)) return undefined;
    const next: MemoryQuote = {
      ...quote,
      status: input.to,
      ...(input.approvalId !== undefined ? { approval_id: input.approvalId } : {}),
      ...(input.to === "submitted" ? { submitted_at: input.at } : {}),
      ...(input.to === "approved" || input.to === "rejected" ? { decided_at: input.at } : {}),
      ...(input.freeze
        ? {
            frozen_total: computeQuoteTotal(quote.items),
            frozen_at: input.at,
            items: quote.items.map((item) => ({ ...item, frozen_unit_price: item.unit_value })),
          }
        : {}),
      updated_at: input.at,
    };
    this.quotes.set(quote.id, next);
    return clone(next);
  }

  requestApproval(input: RequestOperationalApprovalInput): Promise<OperationalApproval> {
    return this.approvals.request(input);
  }

  async readApprovalStatus(tenantId: string, approvalId: string): Promise<ApprovalStatus | undefined> {
    return (await this.approvals.findById(tenantId, approvalId))?.status;
  }
}

function toItems(items: readonly PurchaseQuoteItemInput[]): PurchaseQuoteItem[] {
  return items.map((item, index) => ({
    id: randomUUID(),
    position: index + 1,
    inventory_item_id: item.inventoryItemId,
    description: item.description,
    part_number: item.partNumber,
    quantity: item.quantity,
    unit_value: item.unitValue,
    frozen_unit_price: null,
  }));
}

function clone(quote: MemoryQuote): PurchaseQuote {
  return { ...quote, items: quote.items.map((item) => ({ ...item })) };
}
