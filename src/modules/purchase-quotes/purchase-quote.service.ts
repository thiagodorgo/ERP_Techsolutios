import { createHash, randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import {
  canAccessScopedResource,
  resolveEffectiveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import { resolveCostsVisibleForActor } from "../inventory/inventory.service.js";
import type { ApprovalService } from "../work-orders/approval.service.js";
import { ApprovalError, type ApprovalActorContext, type ApprovalAuditContext } from "../work-orders/approval.types.js";
import { keepHiddenUnitValues, type HiddenValueRefusals } from "../purchase-orders/purchase-hidden-value.js";
import { InMemoryPurchaseQuoteRepository, type PurchaseQuoteRepository, type PurchaseQuoteShareMarkers, type PurchaseQuoteStore } from "./purchase-quote.repository.js";
import {
  PURCHASE_QUOTE_PERMISSIONS,
  PURCHASE_QUOTE_VOIDABLE_FROM,
  PurchaseQuoteError,
  purchaseQuoteNotFound,
  purchaseQuoteReferenceNotFound,
  type ListPurchaseQuotesResult,
  type PurchaseQuote,
  type PurchaseQuoteActorContext,
  type PurchaseQuoteDetail,
  type PurchaseQuoteShareLink,
  type PurchaseQuoteStatus,
  type UpdatePurchaseQuoteDraftInput,
} from "./purchase-quote.types.js";
import {
  hasField,
  parseItems,
  parseItemsWithHiddenValue,
  parseLimit,
  parseOffset,
  parseOptionalNotes,
  parseOptionalPartNumber,
  parseOptionalStatusFilter,
  parseOptionalUuid,
  parseRequiredUuid,
  parseTitle,
  readField,
} from "./purchase-quote.validators.js";

type RawRecord = Record<string, unknown>;

export type PurchaseQuoteSupplierResolver = (
  actor: PurchaseQuoteActorContext,
  supplierId: string,
) => Promise<{ readonly id: string; readonly name: string } | null>;

export type PurchaseQuoteDependencies = {
  /** Fornecedor tenant-first e com o alcance da rota /suppliers; `null` = não encontrado (404 uniforme). */
  readonly resolveSupplier: PurchaseQuoteSupplierResolver;
  /** Alcance persistido do ator (organização, pátios). Nunca vem do cliente. */
  readonly accessScopes: UserAccessScopeReader;
  /** A esteira durável de aprovações (segregação, portões, trilha). */
  readonly resolveApprovals: () => Promise<ApprovalService>;
  /** Quem vê o valor da compra; o padrão é a mesma função da resposta (`costsVisible`). */
  readonly resolveCostsVisible?: (actor: PurchaseQuoteActorContext) => Promise<boolean>;
  /** A viatura está no alcance do ator? O padrão é o recorte por pátio de base do cadastro. */
  readonly resolveVehicle?: (actor: PurchaseQuoteActorContext, vehicleId: string) => Promise<boolean>;
};

const PENDING_REASON = "Cotação de compra enviada para aprovação.";

export class PurchaseQuoteService {
  constructor(
    private readonly repository: PurchaseQuoteRepository,
    private readonly deps: PurchaseQuoteDependencies,
  ) {}

  /** Quadro comparativo: cotações da organização no alcance do ator, filtráveis por veículo, peça, fornecedor e estado. */
  async list(actor: PurchaseQuoteActorContext, query: RawRecord): Promise<ListPurchaseQuotesResult> {
    const status = parseOptionalStatusFilter(query.status);
    const supplierId = parseOptionalUuid(readField(query, "supplier_id", "supplierId"), "supplier_id") ?? undefined;
    const vehicleId = parseOptionalUuid(readField(query, "vehicle_id", "vehicleId"), "vehicle_id") ?? undefined;
    const partNumber = parseOptionalPartNumber(readField(query, "part_number", "partNumber"));
    const limit = parseLimit(query.limit);
    const offset = parseOffset(query.offset);
    const scope = await this.scopeOf(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const result = await store.list({
        tenantId: actor.tenantId,
        yardIds: scope.organizationWide ? undefined : [...scope.yardIds],
        status,
        supplierId,
        vehicleId,
        partNumber,
        limit,
        offset,
      });
      const items: PurchaseQuote[] = [];
      for (const quote of result.items) items.push(await syncDecision(store, quote));
      return { ...result, items };
    });
  }

  async create(actor: PurchaseQuoteActorContext, body: RawRecord): Promise<PurchaseQuote> {
    // Tenant e pátio de alcance vêm do ator; `tenant_id` no corpo é ignorado.
    const title = parseTitle(body.title);
    const items = parseItems(body.items);
    const supplierId = parseRequiredUuid(readField(body, "supplier_id", "supplierId"), "supplier_id");
    const vehicleId = parseOptionalUuid(readField(body, "vehicle_id", "vehicleId"), "vehicle_id") ?? null;
    const yardId = parseOptionalUuid(readField(body, "yard_id", "yardId"), "yard_id") ?? null;
    const notes = parseOptionalNotes(body.notes) ?? null;
    const scope = await this.scopeOf(actor);
    if (!canAccessScopedResource(scope, { yardId })) throw purchaseQuoteReferenceNotFound("yard_id");
    const supplier = await this.deps.resolveSupplier(actor, supplierId);
    if (!supplier) throw purchaseQuoteReferenceNotFound("supplier_id");
    if (vehicleId) await this.assertVehicleReach(actor, vehicleId);
    return withReferenceErrors(() =>
      this.repository.withTenant(actor.tenantId, (store) =>
        store.create({
          tenantId: actor.tenantId,
          supplierId: supplier.id,
          supplierName: supplier.name,
          vehicleId,
          yardId,
          title,
          notes,
          requestedBy: actor.userId,
          items,
        }),
      ),
    );
  }

  async get(actor: PurchaseQuoteActorContext, quoteId: string): Promise<PurchaseQuoteDetail> {
    const id = parseRequiredUuid(quoteId, "quoteId");
    const scope = await this.scopeOf(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const quote = await syncDecision(store, await findScoped(store, actor, scope, id));
      if (!actor.permissions.includes(PURCHASE_QUOTE_PERMISSIONS.share)) return quote;

      const markers = await store.readShareMarkers(actor.tenantId, id, quote.yard_id);
      return { ...quote, shareLink: markers ? projectShareLink(markers, new Date()) : null };
    });
  }

  async mayDecide(actor: PurchaseQuoteActorContext, quote: PurchaseQuote): Promise<boolean | undefined> {
    if (!actor.permissions.includes(PURCHASE_QUOTE_PERMISSIONS.approve)) return undefined;
    if (!actor.roles.includes("tenant_admin")) return false;
    if (quote.status !== "submitted" || !quote.approval_id || actor.userId === quote.requested_by) return false;
    try {
      const approval = await (await this.deps.resolveApprovals()).get(actor, quote.approval_id);
      return approval.status === "pending_approval" && actor.userId !== approval.requestedByUserId;
    } catch (error) {
      if (error instanceof ApprovalError && error.statusCode === 404) return false;
      throw error;
    }
  }

  async share(actor: PurchaseQuoteActorContext, quoteId: string): Promise<{ token: string; expiresAt: string }> {
    const id = parseRequiredUuid(quoteId, "quoteId");
    const scope = await this.scopeOf(actor);
    const costsVisible = await (this.deps.resolveCostsVisible ?? resolveCostsVisibleForActor)(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const quote = await findScoped(store, actor, scope, id);
      if (!costsVisible) {
        throw new PurchaseQuoteError(403, "PURCHASE_QUOTE_FORBIDDEN", "costs_hidden", "Você não pode compartilhar uma cotação cujo custo não pode visualizar.");
      }
      const token = randomUUID();
      const hash = createHash("sha256").update(token).digest("hex");
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      if (!await store.createShare(actor.tenantId, id, quote.yard_id, hash, expiresAt)) throw purchaseQuoteNotFound();
      return { token, expiresAt: expiresAt.toISOString() };
    });
  }

  async revokeShare(actor: PurchaseQuoteActorContext, quoteId: string): Promise<void> {
    const id = parseRequiredUuid(quoteId, "quoteId");
    const scope = await this.scopeOf(actor);
    await this.repository.withTenant(actor.tenantId, async (store) => {
      const quote = await findScoped(store, actor, scope, id);
      if (!await store.revokeShare(actor.tenantId, id, quote.yard_id, new Date())) throw purchaseQuoteNotFound();
    });
  }

  async consumeShare(token: string, remoteHash: string | null): Promise<import("./purchase-quote.repository.js").SharedPurchaseQuote | undefined> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) return undefined;
    return this.repository.consumeShare(createHash("sha256").update(token.toLowerCase()).digest("hex"), new Date(), remoteHash);
  }

  /**
   * PATCH: ou edita o rascunho (campos), ou muda o estado (`status` sozinho): `submitted` (envia para aprovação: estado +
   * pendência durável + vínculo, numa unidade só) e `void` (anula: rascunho, aprovada ou rejeitada; nunca pendente).
   */
  async update(actor: PurchaseQuoteActorContext, quoteId: string, body: RawRecord): Promise<PurchaseQuote> {
    const id = parseRequiredUuid(quoteId, "quoteId");
    if (hasField(body, "status", "status")) {
      if (Object.keys(body).some((key) => key !== "status")) {
        throw new PurchaseQuoteError(400, "PURCHASE_QUOTE_INVALID", "status_change_alone", "Mude o estado sem alterar outros campos.", "status");
      }
      if (body.status === "submitted") return this.submit(actor, id);
      if (body.status === "void") return this.void(actor, id);
      throw new PurchaseQuoteError(400, "PURCHASE_QUOTE_INVALID", "invalid_status_change", "Mudança de estado inválida: use submitted ou void.", "status");
    }
    return this.updateDraft(actor, id, body);
  }

  async approve(actor: PurchaseQuoteActorContext, quoteId: string, body: RawRecord, context?: ApprovalAuditContext): Promise<PurchaseQuote> {
    return this.decide(actor, quoteId, (approvals, approvalId) => approvals.approve(actor as ApprovalActorContext, approvalId, body, context));
  }

  async reject(actor: PurchaseQuoteActorContext, quoteId: string, body: RawRecord, context?: ApprovalAuditContext): Promise<PurchaseQuote> {
    return this.decide(actor, quoteId, (approvals, approvalId) => approvals.reject(actor as ApprovalActorContext, approvalId, body, context));
  }

  private async decide(
    actor: PurchaseQuoteActorContext,
    quoteId: string,
    decision: (approvals: ApprovalService, approvalId: string) => Promise<unknown>,
  ): Promise<PurchaseQuote> {
    const current = await this.get(actor, quoteId);
    if (current.status !== "submitted" || !current.approval_id) throw notSubmittedError();
    // A decisão é da esteira durável: segregação (quem pediu não decide, com a recusa gravada antes do 403), o portão
    // da chave `purchase_quotes:approve` e o CAS da pendência. Só depois a cotação acompanha a decisão.
    await decision(await this.deps.resolveApprovals(), current.approval_id);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const quote = await store.findById(actor.tenantId, current.id);
      if (!quote) throw purchaseQuoteNotFound();
      return syncDecision(store, quote);
    });
  }

  private async submit(actor: PurchaseQuoteActorContext, id: string): Promise<PurchaseQuote> {
    const scope = await this.scopeOf(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const quote = await findScoped(store, actor, scope, id);
      const at = new Date();
      const submitted = await store.transition({ tenantId: actor.tenantId, id, from: ["draft"], to: "submitted", at });
      if (!submitted) throw notDraftError(quote.status);
      const approval = await store.requestApproval({
        tenantId: actor.tenantId,
        entityType: "purchase_quote",
        entityId: quote.id,
        requestedByUserId: actor.userId,
        pendingReason: PENDING_REASON,
      });
      const linked = await store.transition({ tenantId: actor.tenantId, id, from: ["submitted"], to: "submitted", approvalId: approval.id, at });
      if (!linked) throw purchaseQuoteNotFound();
      return linked;
    });
  }

  private async void(actor: PurchaseQuoteActorContext, id: string): Promise<PurchaseQuote> {
    const scope = await this.scopeOf(actor);
    return this.repository.withTenant(actor.tenantId, async (store) => {
      const quote = await syncDecision(store, await findScoped(store, actor, scope, id));
      const voided = await store.transition({ tenantId: actor.tenantId, id, from: PURCHASE_QUOTE_VOIDABLE_FROM, to: "void", at: new Date() });
      if (!voided) {
        throw new PurchaseQuoteError(409, "PURCHASE_QUOTE_CONFLICT", "purchase_quote_not_voidable", `Cotação em "${quote.status}" não pode ser anulada.`);
      }
      return voided;
    });
  }

  private async updateDraft(actor: PurchaseQuoteActorContext, id: string, body: RawRecord): Promise<PurchaseQuote> {
    const patch: { -readonly [K in keyof UpdatePurchaseQuoteDraftInput]?: UpdatePurchaseQuoteDraftInput[K] } = {};
    if (hasField(body, "title", "title")) patch.title = parseTitle(body.title);
    if (hasField(body, "notes", "notes")) patch.notes = parseOptionalNotes(body.notes) ?? null;
    if (hasField(body, "items", "items")) {
      // A mesma regra que esconde o valor na resposta decide aqui; os itens gravados são lidos sob a trava do rascunho.
      if (await (this.deps.resolveCostsVisible ?? resolveCostsVisibleForActor)(actor)) patch.items = parseItems(body.items);
      else {
        const requested = parseItemsWithHiddenValue(body.items);
        patch.items = (stored) => keepHiddenUnitValues(stored, requested, hiddenValueRefusals);
      }
    }
    if (hasField(body, "vehicle_id", "vehicleId")) patch.vehicleId = parseOptionalUuid(readField(body, "vehicle_id", "vehicleId"), "vehicle_id") ?? null;
    if (hasField(body, "yard_id", "yardId")) patch.yardId = parseOptionalUuid(readField(body, "yard_id", "yardId"), "yard_id") ?? null;
    const supplierId = hasField(body, "supplier_id", "supplierId")
      ? parseRequiredUuid(readField(body, "supplier_id", "supplierId"), "supplier_id")
      : undefined;
    if (Object.keys(patch).length === 0 && supplierId === undefined) {
      throw new PurchaseQuoteError(400, "PURCHASE_QUOTE_INVALID", "empty_update", "Nada para alterar.");
    }
    const scope = await this.scopeOf(actor);
    if (patch.yardId !== undefined && !canAccessScopedResource(scope, { yardId: patch.yardId })) {
      throw purchaseQuoteReferenceNotFound("yard_id");
    }
    if (supplierId !== undefined) {
      const supplier = await this.deps.resolveSupplier(actor, supplierId);
      if (!supplier) throw purchaseQuoteReferenceNotFound("supplier_id");
      patch.supplierId = supplier.id;
      patch.supplierName = supplier.name;
    }
    if (patch.vehicleId) {
      // A viatura já gravada não é julgada de novo: quem muda só o resto do rascunho segue podendo.
      const current = await this.repository.withTenant(actor.tenantId, (store) => findScoped(store, actor, scope, id));
      if (current.vehicle_id !== patch.vehicleId) await this.assertVehicleReach(actor, patch.vehicleId);
    }
    return withReferenceErrors(() =>
      this.repository.withTenant(actor.tenantId, async (store) => {
        const quote = await findScoped(store, actor, scope, id);
        const updated = await store.updateDraft({ tenantId: actor.tenantId, id, ...patch }, new Date());
        if (!updated) throw notDraftError(quote.status);
        return updated;
      }),
    );
  }

  private async assertVehicleReach(actor: PurchaseQuoteActorContext, vehicleId: string): Promise<void> {
    const withinReach = this.deps.resolveVehicle ?? (await import("../vehicles/vehicle.service.js")).isVehicleWithinReach;
    if (!(await withinReach(actor, vehicleId))) throw purchaseQuoteReferenceNotFound("vehicle_id");
  }

  private scopeOf(actor: PurchaseQuoteActorContext): Promise<EffectiveUserAccessScope> {
    return resolveEffectiveActorAccessScope(this.deps.accessScopes, actor);
  }
}

function projectShareLink(markers: PurchaseQuoteShareMarkers, at: Date): PurchaseQuoteShareLink {
  const expiresAt = markers.expiresAt.toISOString();
  // A ordem dos marcadores acompanha o consumo: uso, revogação/anulação e prazo.
  if (markers.usedAt) return { status: "used", expiresAt };
  if (markers.revokedAt || markers.quoteStatus === "void") return { status: "revoked", expiresAt };
  if (markers.expiresAt.getTime() <= at.getTime()) return { status: "expired", expiresAt };
  return { status: "active", expiresAt };
}

/** Organização pela RLS/tenant-first do repositório; pátio pelo alcance do ator. Fora do alcance = 404 uniforme. */
async function findScoped(
  store: PurchaseQuoteStore,
  actor: PurchaseQuoteActorContext,
  scope: EffectiveUserAccessScope,
  id: string,
): Promise<PurchaseQuote> {
  const quote = await store.findById(actor.tenantId, id);
  if (!quote) throw purchaseQuoteNotFound();
  if (!canAccessScopedResource(scope, { yardId: quote.yard_id })) throw purchaseQuoteNotFound();
  return quote;
}

/**
 * A cotação acompanha a decisão DURÁVEL da pendência (a autoridade é `operational_approvals`): decidida por esta rota ou
 * pela genérica /approvals, a cotação `submitted` passa a `approved` (congelando os valores) ou `rejected`, por CAS.
 */
async function syncDecision(store: PurchaseQuoteStore, quote: PurchaseQuote): Promise<PurchaseQuote> {
  if (quote.status !== "submitted" || !quote.approval_id) return quote;
  const decision = await store.readApprovalStatus(quote.tenant_id, quote.approval_id);
  if (decision !== "approved" && decision !== "rejected") return quote;
  const next = await store.transition({
    tenantId: quote.tenant_id,
    id: quote.id,
    from: ["submitted"],
    to: decision,
    freeze: decision === "approved",
    at: new Date(),
  });
  return next ?? (await store.findById(quote.tenant_id, quote.id)) ?? quote;
}

/** Recusas de quem altera itens sem ver o valor; nenhuma mensagem traz o valor gravado. */
const hiddenValueRefusals: HiddenValueRefusals = {
  valueForbidden: (index) => new PurchaseQuoteError(403, "PURCHASE_QUOTE_FORBIDDEN", "hidden_unit_value_forbidden", "Você não vê o valor deste item e não pode alterá-lo.", `items[${index}].unit_value`),
  itemNotInDraft: (index) => new PurchaseQuoteError(409, "PURCHASE_QUOTE_CONFLICT", "item_not_in_draft", "O item não faz mais parte desta cotação. Atualize e tente de novo.", `items[${index}].id`),
  itemAmbiguous: (index) => new PurchaseQuoteError(409, "PURCHASE_QUOTE_CONFLICT", "purchase_item_ambiguous", "Não é possível identificar o item deste cotação. Atualize e informe o identificador.", `items[${index}].id`),
  valueRequired: (index) => new PurchaseQuoteError(422, "PURCHASE_QUOTE_INVALID", "money_must_be_string", "Informe o valor do item novo como texto decimal.", `items[${index}].unit_value`),
};

function notDraftError(status: PurchaseQuoteStatus): PurchaseQuoteError {
  return new PurchaseQuoteError(409, "PURCHASE_QUOTE_CONFLICT", "purchase_quote_not_draft", `Cotação em "${status}" não pode ser alterada.`);
}

function notSubmittedError(): PurchaseQuoteError {
  return new PurchaseQuoteError(409, "PURCHASE_QUOTE_CONFLICT", "purchase_quote_not_submitted", "A cotação não está aguardando decisão.");
}

/** Veículo, pátio ou item de estoque de outra organização (FK composta tenant-first) → 404 uniforme, nada gravado. */
async function withReferenceErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isForeignKeyViolation(error)) throw purchaseQuoteReferenceNotFound("reference");
    throw error;
  }
}

function isForeignKeyViolation(error: unknown, depth = 0): boolean {
  if (typeof error !== "object" || error === null || depth > 4) return false;
  const record = error as Record<string, unknown>;
  for (const key of ["code", "originalCode"]) {
    if (record[key] === "P2003" || record[key] === "23503") return true;
  }
  return ["cause", "meta", "driverAdapterError"].some((key) => isForeignKeyViolation(record[key], depth + 1));
}

// ── Fábricas ────────────────────────────────────────────────────────────────────────────────────────────────────

const memoryRepository = new InMemoryPurchaseQuoteRepository();
let defaultServicePromise: Promise<PurchaseQuoteService> | undefined;

/**
 * Resolvedor do fornecedor sobre o serviço de fornecedores (tenant-first + alcance, o mesmo da rota /suppliers). Só o
 * "não encontrado"/"id inválido" vira `null`; qualquer outro erro PROPAGA (nunca 404 falso).
 */
export function createPurchaseQuoteSupplierResolver(
  resolveLookup: () => Promise<{ get(actor: PurchaseQuoteActorContext, id: string): Promise<{ readonly id: string; readonly name: string }> }>,
): PurchaseQuoteSupplierResolver {
  return async (actor, id) => {
    const { SupplierError } = await import("../suppliers/supplier.types.js");
    const lookup = await resolveLookup();
    try {
      const supplier = await lookup.get(actor, id);
      return { id: supplier.id, name: supplier.name };
    } catch (error) {
      if (error instanceof SupplierError && (error.statusCode === 404 || error.statusCode === 400)) return null;
      throw error;
    }
  };
}

const defaultSupplierResolver = createPurchaseQuoteSupplierResolver(async () => {
  const { createDefaultSupplierService } = await import("../suppliers/supplier.service.js");
  return createDefaultSupplierService();
});

export function createMemoryPurchaseQuoteService(): PurchaseQuoteService {
  return new PurchaseQuoteService(memoryRepository, {
    resolveSupplier: defaultSupplierResolver,
    accessScopes: getMemoryUserAccessScopeStoreForTests(),
    resolveApprovals: async () => (await import("../work-orders/approval.service.js")).createMemoryApprovalService(),
  });
}

export async function createDefaultPurchaseQuoteService(): Promise<PurchaseQuoteService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryPurchaseQuoteService();
  defaultServicePromise ??= createPrismaPurchaseQuoteService();
  return defaultServicePromise;
}

export function resetPurchaseQuoteRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaPurchaseQuoteService(): Promise<PurchaseQuoteService> {
  const { prisma } = await import("../../database/prisma.js");
  const { RlsPrismaPurchaseQuoteRepository } = await import("./purchase-quote-prisma.repository.js");
  const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
  return new PurchaseQuoteService(new RlsPrismaPurchaseQuoteRepository(prisma), {
    resolveSupplier: defaultSupplierResolver,
    accessScopes: new RlsUserAccessScopeRepository(prisma),
    resolveApprovals: async () => (await import("../work-orders/approval.service.js")).createDefaultApprovalService(),
  });
}
