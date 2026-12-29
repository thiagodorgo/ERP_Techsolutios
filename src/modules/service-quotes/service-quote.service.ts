import { createHash, randomUUID } from "node:crypto";

import { CustomerError } from "../customers/customer.types.js";
import { createDefaultServiceCatalogService } from "../service-catalog/service-catalog.service.js";
import { ServiceCatalogError } from "../service-catalog/service-catalog.types.js";
import { missingQuoteFields, type QuoteMissingField } from "./service-quote-completeness.js";

import type { Prisma, PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { canAccessRequiredYard } from "../core-saas/access-scope/user-access-scope.js";
import { resolveActorReach } from "../core-saas/access-scope/user-target-reach.js";
import { WorkOrderError } from "../work-orders/work-order.types.js";
import type { ConfirmCreationYardInput } from "../work-orders/work-order-create-unit.js";
import type { ServiceQuoteYardScope } from "../financial-entries/financial-yard-scope-sql.js";
import { getMemoryPriceTableRepositoryForTests } from "../price-tables/price-table.service.js";
import type { PriceTableRepository } from "../price-tables/price-table.repository.js";
import { getMemoryTariffRepositoryForTests } from "../tariffs/tariff.service.js";
import type { Tariff } from "../tariffs/tariff.types.js";
import {
  InMemoryServiceQuoteRepository,
  type ServiceQuoteRepository,
} from "./service-quote.repository.js";
import type {
  ServiceQuote,
  ServiceQuoteActorContext,
  ListServiceQuoteInput,
  ListServiceQuoteResult,
} from "./service-quote.types.js";
import { SERVICE_QUOTE_STATUS_TRANSITIONS, ServiceQuoteError } from "./service-quote.types.js";
import {
  assertMoneyInRange,
  optionalString,
  parseCurrency,
  parseClientActionId,
  parseExpectedVersion,
  parseLimit,
  parseOffset,
  parseOptionalDate,
  parseOptionalNotes,
  parseOptionalQuoteNumber,
  parseOptionalSearch,
  parseOptionalStatusFilter,
  parseOptionalUuid,
  parsePriceSource,
  parseQuantity,
  parseQuoteFields,
  parseQuoteYardId,
  parseRequiredUuid,
  parseStatus,
  parseUnitPrice,
  readOptionalBoolean,
  roundMoney,
} from "./service-quote.validators.js";

type RawRecord = Record<string, unknown>;

// Resolve a Tarifa aplicável (já filtrada por tabela PUBLICADA + vigência + cliente) para o
// congelamento. Injetado para desacoplar a máquina de preço da fonte (InMemory/Prisma).
export type ApplicableTariffResolver = (
  tenantId: string,
  serviceCatalogId: string,
  customerId: string | undefined,
) => Promise<Tariff | undefined>;

export class ServiceQuoteService {
  constructor(
    private readonly repository: ServiceQuoteRepository,
    private readonly resolveApplicableTariff: ApplicableTariffResolver,
  ) {}

  async list(actor: ServiceQuoteActorContext, query: RawRecord): Promise<ListServiceQuoteResult> {
    const input: ListServiceQuoteInput = {
      tenantId: actor.tenantId,
      workOrderId: parseOptionalUuid(query.work_order_id ?? query.workOrderId, "workOrderId"),
      status: parseOptionalStatusFilter(query.status),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
      // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 2) — o recorte da lista; undefined = organização inteira (ou memória).
      visibleTo: await resolveQuoteYardSlice(actor),
    };
    const result = await this.repository.list(input);
    const declarations = new Map<string, Promise<boolean | undefined>>();
    const items = await Promise.all(result.items.map(async (quote) => {
      if (!hasMissingVehicleFields(quote)) return quote;
      let declaration = declarations.get(quote.serviceCatalogId);
      if (!declaration) {
        declaration = loadQuoteVehicleDeclaration(actor, quote.serviceCatalogId);
        declarations.set(quote.serviceCatalogId, declaration);
      }
      return withQuoteVehicleDeclaration(quote, await declaration);
    }));
    return { ...result, items };
  }

  async create(actor: ServiceQuoteActorContext, body: RawRecord): Promise<ServiceQuote> {
    return (await this.createOnce(actor, body)).quote;
  }

  async createOnce(actor: ServiceQuoteActorContext, body: RawRecord): Promise<{ quote: ServiceQuote; replayed: boolean }> {
    const serviceCatalogId = parseRequiredUuid(body.service_catalog_id ?? body.serviceCatalogId, "serviceCatalogId").toLowerCase();
    const isVehicleService = await loadQuoteVehicleDeclaration(actor, serviceCatalogId);
    const isVehicle = resolveQuoteVehicle(isVehicleService, body.is_vehicle);
    const workOrderId = parseOptionalUuid(body.work_order_id ?? body.workOrderId, "workOrderId")?.toLowerCase();
    const customerId = parseOptionalUuid(body.customer_id ?? body.customerId, "customerId")?.toLowerCase();
    const yardId = await resolveQuoteYard(actor, workOrderId, parseQuoteYardId(body.yard_id));
    const parsedFields = parseQuoteFields(body, {}, customerId !== undefined);
    const fields = {
      ...parsedFields,
      ownerName: customerId === undefined ? parsedFields.ownerName : await resolveOwnerName(actor, customerId),
      yardId,
    };
    const missing = missingQuoteFields(fields, isVehicle);
    if (missing.length > 0) throw quoteIncompleteError(missing); // ORC-COMPLETO:criar
    // A3+ (achado validador-mestre): quantity é Decimal(12,2). Sem teto, uma quantidade absurda estoura
    // o numeric no Postgres (500) mesmo com o total dentro da faixa — e diverge do InMemory. Guard aqui
    // garante paridade e 422 em vez de 500.
    const quantity = assertMoneyInRange(parseQuantity(body.quantity), "quantity");
    const notes = parseOptionalNotes(body.notes);
    const priceSource = parsePriceSource(body.price_source ?? body.priceSource);
    // Ω3F-4a — cabeçalho opcional editável no create (number/issued_at/valid_until).
    const number = parseOptionalQuoteNumber(body.number);
    const issuedAt = parseOptionalDate(body.issued_at ?? body.issuedAt, "issuedAt");
    const validUntil = parseOptionalDate(body.valid_until ?? body.validUntil, "validUntil");

    const manualPrice = priceSource === "manual" ? {
      frozenUnitPrice: roundMoney(parseUnitPrice(body.unit_price ?? body.unitPrice)),
      frozenCurrency: parseCurrency(body.currency),
    } : undefined;
    const clientActionId = parseClientActionId(body.client_action_id);
    const clientActionHash = clientActionId === undefined ? undefined : createHash("sha256").update(JSON.stringify({
      serviceCatalogId, workOrderId, customerId, quantity, notes, priceSource, number, issuedAt, validUntil,
      fields: { ...parsedFields, yardId },
      manualPrice,
      ...(isVehicleService === undefined ? { is_vehicle: isVehicle } : {}),
    })).digest("hex");
    const findReplay = async () => {
      if (!clientActionId) return undefined;
      const existing = await this.repository.findByClientActionId(actor.tenantId, actor.userId, clientActionId);
      if (!existing) return undefined;
      const quote = await this.get(actor, existing.id);
      if (quote.clientActionHash !== clientActionHash) {
        throw new ServiceQuoteError(409, "SERVICE_QUOTE_CONFLICT", "client_action_reused", "This client action was submitted with different quote data.");
      }
      return { quote: { ...quote, isVehicle }, replayed: true };
    };
    const replay = await findReplay();
    if (replay) return replay;
    const confirmYard = await quoteYardConfirmation(actor, yardId);

    // A5 (crítico) — o snapshot vem de UMA única leitura da fonte; nada é relido depois. Todos os
    // `frozen_*` derivam desta resolução atômica.
    let frozenUnitPrice: number;
    let frozenCurrency: string;
    let sourceTariffId: string | undefined;
    let sourcePriceTableId: string | undefined;

    if (manualPrice) {
      ({ frozenUnitPrice, frozenCurrency } = manualPrice);
      sourceTariffId = undefined;
      sourcePriceTableId = undefined;
    } else {
      const tariff = await this.resolveApplicableTariff(actor.tenantId, serviceCatalogId, customerId);
      if (!tariff) {
        throw new ServiceQuoteError(
          422,
          "SERVICE_QUOTE_UNPROCESSABLE",
          "tariff_not_found_for_service",
          "No applicable published tariff was found for this service; a quote cannot be frozen without a price base.",
        );
      }
      // A1 (crítico) — arredonda no ponto de congelamento (paridade InMemory×Prisma).
      frozenUnitPrice = roundMoney(tariff.unitPrice);
      frozenCurrency = tariff.currency;
      sourceTariffId = tariff.id;
      sourcePriceTableId = tariff.priceTableId;
    }

    assertMoneyInRange(frozenUnitPrice, "frozenUnitPrice");
    const frozenTotal = assertMoneyInRange(roundMoney(frozenUnitPrice * quantity), "frozenTotal");

    const input = {
      ...fields,
      tenantId: actor.tenantId,
      workOrderId,
      customerId,
      serviceCatalogId,
      sourceTariffId,
      sourcePriceTableId,
      frozenUnitPrice,
      frozenCurrency,
      quantity,
      frozenTotal,
      frozenAt: new Date(),
      priceSource,
      status: "draft",
      clientActionId,
      clientActionHash,
      notes,
      number,
      issuedAt,
      validUntil,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    try {
      const quote = await this.repository.create(input, confirmYard);
      return { quote: { ...quote, isVehicle }, replayed: false };
    } catch (error) {
      if (error instanceof ServiceQuoteError && error.reason === "duplicate_quote_for_service") {
        const replayAfterCollision = await findReplay();
        if (replayAfterCollision) return replayAfterCollision;
      }
      throw error;
    }
  }

  async workOrderYard(actor: ServiceQuoteActorContext, query: RawRecord): Promise<{ yardId: string; yardName: string }> {
    const workOrderId = parseRequiredUuid(query.work_order_id, "work_order_id");
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") throw workOrderNotFoundError();
    const order = await loadReachableWorkOrderYard(actor, workOrderId, true);
    if (!order.yardId || order.yardName === undefined) throw workOrderYardMissingError();
    return { yardId: order.yardId, yardName: order.yardName };
  }

  async get(actor: ServiceQuoteActorContext, serviceQuoteId: string): Promise<ServiceQuote> {
    const quote = await this.repository.findById(actor.tenantId, parseRequiredUuid(serviceQuoteId, "serviceQuoteId"));
    if (!quote) {
      throw quoteNotFoundError();
    }
    // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 2) — fora do alcance é o mesmo 404 do inexistente; daqui saem alterar,
    // situação, aprovar, compartilhar e todos os itens. (M-01)
    if (!(await this.canSeeQuote(actor, quote))) throw quoteNotFoundError(); // recorte orcamento
    return quote;
  }

  async forDisplay(actor: ServiceQuoteActorContext, quote: ServiceQuote): Promise<ServiceQuote> {
    if (quote.isVehicle !== undefined || !hasMissingVehicleFields(quote)) return quote;
    return withQuoteVehicleDeclaration(quote, await loadQuoteVehicleDeclaration(actor, quote.serviceCatalogId));
  }

  // Completa ou corrige o rascunho. A quantidade usa sempre o preço unitário congelado.
  async update(actor: ServiceQuoteActorContext, serviceQuoteId: string, body: RawRecord): Promise<ServiceQuote> {
    const current = await this.get(actor, serviceQuoteId);
    if (current.status !== "draft") throw quoteNotEditableError(current.status);

    const expectedVersion = body.expected_version === undefined ? current.version : parseExpectedVersion(body.expected_version);
    if (expectedVersion !== current.version) throw quoteChangedError();
    const isVehicleService = await loadQuoteVehicleDeclaration(actor, current.serviceCatalogId);
    const isVehicle = resolveQuoteVehicle(isVehicleService, body.is_vehicle);

    const workOrderId = current.workOrderId ?? current.createdWorkOrderId;
    const derivesYard = workOrderId !== undefined && env.CORE_SAAS_PERSISTENCE === "prisma";
    const requestedYardId = "yard_id" in body
      ? parseQuoteYardId(body.yard_id)
      : derivesYard ? undefined : current.yardId;
    const yardId = await resolveQuoteYard(actor, workOrderId, requestedYardId);
    const parsedFields = parseQuoteFields(body, current, current.customerId !== undefined);
    const fields = {
      ...parsedFields,
      ownerName: current.customerId && !current.ownerName
        ? await resolveOwnerName(actor, current.customerId)
        : parsedFields.ownerName,
      yardId,
    };
    const missing = missingQuoteFields(fields, isVehicle);
    if (missing.length > 0) throw quoteIncompleteError(missing);
    const confirmYard = await quoteYardConfirmation(actor, fields.yardId);

    let quantity: number | undefined;
    let frozenTotal: number | undefined;
    if (body.quantity !== undefined) {
      quantity = assertMoneyInRange(parseQuantity(body.quantity), "quantity");
      frozenTotal = assertMoneyInRange(roundMoney(current.frozenUnitPrice * quantity), "frozenTotal");
    }
    const notes = body.notes === undefined ? undefined : parseOptionalNotes(body.notes);
    // Ω3F-4a — cabeçalho editável enquanto draft. `in`-check para permitir edição por-campo.
    const number = body.number === undefined ? undefined : parseOptionalQuoteNumber(body.number);
    const issuedAt =
      "issued_at" in body || "issuedAt" in body ? parseOptionalDate(body.issued_at ?? body.issuedAt, "issuedAt") : undefined;
    const validUntil =
      "valid_until" in body || "validUntil" in body
        ? parseOptionalDate(body.valid_until ?? body.validUntil, "validUntil")
        : undefined;

    const updated = await this.repository.update({
      tenantId: actor.tenantId,
      serviceQuoteId: parseRequiredUuid(serviceQuoteId, "serviceQuoteId"),
      quantity,
      frozenTotal,
      notes,
      number,
      issuedAt,
      validUntil,
      fields,
      expectedStatus: "draft",
      expectedVersion,
      updatedBy: actor.userId,
    }, confirmYard);
    if (!updated) {
      const reread = await this.get(actor, current.id);
      if (reread.status !== "draft") throw quoteNotEditableError(reread.status);
      throw quoteChangedError();
    }
    return { ...updated, isVehicle };
  }

  async updateStatus(actor: ServiceQuoteActorContext, serviceQuoteId: string, body: RawRecord): Promise<ServiceQuote> {
    const current = await this.get(actor, serviceQuoteId);
    const nextStatus = parseStatus(body.status);
    if (nextStatus !== "void") throw decisionRouteRequiredError();
    const allowed = SERVICE_QUOTE_STATUS_TRANSITIONS[current.status] ?? [];
    if (nextStatus === current.status || !allowed.includes(nextStatus)) {
      throw new ServiceQuoteError(
        422,
        "SERVICE_QUOTE_UNPROCESSABLE",
        "invalid_status_transition",
        `Cannot change status from ${current.status} to ${nextStatus}.`,
      );
    }

    // `void` é delete lógico: libera a chave natural parcial (is_active=false).
    const updated = await this.repository.update({
      tenantId: actor.tenantId,
      serviceQuoteId: parseRequiredUuid(serviceQuoteId, "serviceQuoteId"),
      status: nextStatus,
      isActive: false,
      expectedStatus: current.status,
      expectedVersion: current.version,
      updatedBy: actor.userId,
    });
    if (!updated) {
      await this.get(actor, current.id);
      throw quoteChangedError();
    }
    return updated;
  }

  async reject(actor: ServiceQuoteActorContext, serviceQuoteId: string, body: RawRecord): Promise<ServiceQuote> {
    const quote = await this.get(actor, serviceQuoteId);
    assertQuoteCanBeDecided(quote, true);
    const reason = optionalString(body.reason);
    if (!reason) {
      throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "rejection_reason_required", "A rejection reason is required.");
    }
    if (reason.length > 500) {
      throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_rejection_reason", "The rejection reason must be at most 500 characters.");
    }
    const expectedVersion = parseExpectedVersion(body.expected_version);
    if (expectedVersion !== quote.version) throw quoteChangedError();
    const rejected = await this.repository.reject({
      tenantId: actor.tenantId,
      serviceQuoteId: quote.id,
      updatedBy: actor.userId,
      expectedVersion,
      rejectionReason: reason,
      rejectedAt: new Date(),
    });
    if (rejected) return rejected;
    assertQuoteCanBeDecided(await this.get(actor, quote.id), true);
    throw quoteChangedError();
  }

  // Ω3F-4b (D-Ω3F-4B) — aprovar orçamento → cria OS. Operação composta IDEMPOTENTE ancorada em
  // `created_work_order_id` (um orçamento gera no MÁX. uma OS). Passa customer+serviço ao
  // WorkOrderService com skipApplicableTariffCheck=true (a OS derivada já é precificada pelo
  // preço CONGELADO — anti-refaturamento). O `activation_mode` (GAP 2) mora em service_details da OS.
  //
  // B-O6R-09 · fatia 6 (item fundido pelo dono, `D-PORTAO-3-RECOMENDACOES-1111` Q1 (c); emenda 1 e emenda 1.1) — a
  // reserva, a OS (com as vistorias e o evento `work_order_created`) e o vínculo são UMA transação
  // (`approveWithWorkOrder`): qualquer falha no meio desfaz tudo — sem OS, orçamento em draft. A compensação antiga e o
  // vínculo fora do `try` saíram. As leituras e validações da OS (`prepareCreate`) ficam ANTES da transação. A repetição
  // segue a `RBAC_MATRIX.md` (409 `quote_already_approved`) e passa a levar o id da OS já ligada (`details.workOrderId`).
  async approve(
    actor: ServiceQuoteActorContext,
    serviceQuoteId: string,
    body: RawRecord,
  ): Promise<{ readonly quote: ServiceQuote; readonly workOrderId: string }> {
    const quote = await this.get(actor, serviceQuoteId);


    assertQuoteCanBeDecided(quote);
    const expectedVersion = parseExpectedVersion(body.expected_version);
    if (expectedVersion !== quote.version) throw quoteChangedError();
    if (quote.validUntil && quote.validUntil.getTime() < Date.now()) {
      throw new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "quote_expired", "This quote is past its valid_until date.");
    }
    if (quote.frozenTotal <= 0) {
      throw new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "quote_empty", "This quote has no billable total to approve.");
    }

    const isVehicleService = await loadQuoteVehicleDeclaration(actor, quote.serviceCatalogId);
    const isVehicle = resolveQuoteVehicle(isVehicleService, body.is_vehicle);
    const missing = missingQuoteFields(quote, isVehicle).filter((field) => field !== "vehicle_plate");
    if (missing.length > 0) throw quoteIncompleteError(missing);
    if (quote.workOrderId && env.CORE_SAAS_PERSISTENCE === "prisma") {
      const { yardId: osYardId } = await resolveServiceQuoteOsYard(actor.tenantId, quote.workOrderId);
      if (osYardId !== quote.yardId) throw quoteYardOutdatedError();
    }

    const workOrderBody = {
      title: "OS do orçamento " + (quote.number ?? quote.id),
      customer_id: quote.customerId,
      service_catalog_id: quote.serviceCatalogId,
      yard_id: quote.yardId, // OS-PATIO-CRIA:orcamento
      serviceAddress: quote.serviceAddress,
      serviceCity: quote.serviceCity,
      serviceState: quote.serviceState,
      serviceZipCode: quote.serviceZipCode,
      serviceLatitude: quote.serviceLatitude,
      serviceLongitude: quote.serviceLongitude,
      destinationAddress: quote.destinationAddress,
      destinationCity: quote.destinationCity,
      destinationState: quote.destinationState,
      destinationZipCode: quote.destinationZipCode,
      destinationLatitude: quote.destinationLatitude,
      destinationLongitude: quote.destinationLongitude,
      ...(quote.customerId ? {} : { customerName: quote.ownerName }),
      service_details: {
        plate: body.plate === undefined ? quote.vehiclePlate : body.plate,
        is_vehicle: isVehicle,
        vehicle: quote.vehicleModel,
        color: quote.vehicleColor,
        ...(quote.activationMode ? { activation_mode: quote.activationMode } : {}),
      },
      priority: "medium",
    };

    // DYNAMIC import — evita o ciclo (work-orders JÁ importa este módulo estaticamente para o resolver
    // de tarifa). NÃO adicionar import estático de work-orders no topo. Ver item 5 / D-Ω3F-4B. O escopo de escrita vem
    // pelo mesmo caminho (o módulo de orçamento só conhece o TIPO dele).
    const [{ createDefaultWorkOrderService, openMemoryWorkOrderScope }, { workOrderRepositoryForScope }] = await Promise.all([
      import("../work-orders/work-order.service.js"),
      import("../work-orders/work-order-scope.js"),
    ]);
    const workOrders = await createDefaultWorkOrderService();
    const prepared = await workOrders.prepareCreate(actor, workOrderBody, { skipApplicableTariffCheck: true });

    // CAS reserve-before-create (condição critico J-Ω3F-4B), agora DENTRO da transação: a guarda real contra
    // duplo-faturamento sob concorrência é a reserva; o perdedor espera o vencedor e não cria OS.
    const result = await this.repository.approveWithWorkOrder(
      { tenantId: actor.tenantId, serviceQuoteId: quote.id, updatedBy: actor.userId, expectedVersion },
      (scope) => workOrders.persistPreparedCreate(workOrderRepositoryForScope(scope), prepared, actor),
      openMemoryWorkOrderScope,
    );
    if (result.kind === "approved") {
      return { quote: { ...result.quote, isVehicle }, workOrderId: result.workOrderId };
    }

    assertQuoteCanBeDecided(await this.get(actor, quote.id));
    throw quoteChangedError();
  }

  // Ω3F-4b (D-Ω3F-4B-SHARE) — gera (ou reusa, idempotente) o token de compartilhamento e devolve o link
  // ao dono AUTENTICADO. O token NUNCA entra em auditoria nem no DTO normal (§2.8). Orçamento anulado
  // não é compartilhável. Endpoint público de leitura-por-token fica ADIADO (fatia secops).
  async share(
    actor: ServiceQuoteActorContext,
    serviceQuoteId: string,
  ): Promise<{ readonly shareToken: string; readonly sharePath: string }> {
    const quote = await this.get(actor, serviceQuoteId);
    if (quote.status === "void") {
      throw quoteNotShareableError();
    }

    let shareToken = quote.shareToken;
    if (!shareToken) {
      const updated = await this.repository.setShareToken(actor.tenantId, quote.id, randomUUID());
      const current = updated ?? await this.get(actor, quote.id);
      if (current.status === "void") throw quoteNotShareableError();
      if (!current.shareToken) throw quoteChangedError();
      shareToken = current.shareToken;
    }
    return { shareToken, sharePath: `/orcamentos/compartilhado/${shareToken}` };
  }

  // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 2) — o predicado do detalhe (e de tudo o que passa por get). Organização inteira
  // vê tudo. Restrito: orçamento ligado a OS só se o pátio efetivo da OS está entre os dele; sem OS/sem pátio, só o autor.
  private async canSeeQuote(actor: ServiceQuoteActorContext, quote: ServiceQuote): Promise<boolean> {
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") return true; // memória: toda a organização
    const scope = await resolveActorYardScope(actor);
    if (scope.organizationWide) return true;
    if (quote.yardId && !scope.yardIds.has(quote.yardId)) return false; // ORC-COMPLETO:patio-gravado
    const effectiveWorkOrderId = quote.workOrderId ?? quote.createdWorkOrderId;
    if (effectiveWorkOrderId === undefined && quote.yardId) return true; // ORC-COMPLETO:patio-sem-os
    const yardId = effectiveWorkOrderId === undefined ? undefined : (await resolveServiceQuoteOsYard(actor.tenantId, effectiveWorkOrderId)).yardId;
    if (yardId === undefined) return quote.createdBy === actor.userId; // autor
    return canAccessRequiredYard(scope, yardId);
  }
}

// B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 2) — clientes de banco do recorte de orçamento. O leitor canônico do alcance
// resolve o escopo; a resolução do pátio da OS é o espelho JS exato do SQL em financial-yard-scope-sql.ts.
async function prismaClient(): Promise<PrismaClient> {
  const database = await import("../../database/prisma.js");
  return (globalThis as { prisma?: typeof database.prisma }).prisma ?? database.prisma;
}

async function resolveActorYardScope(actor: Pick<ServiceQuoteActorContext, "tenantId" | "userId">): Promise<EffectiveUserAccessScope> {
  try {
    return await resolveActorReach({ tenantId: actor.tenantId, actorUserId: actor.userId });
  } catch {
    throw quoteScopeUnavailable();
  }
}

// O recorte da lista: undefined = organização inteira (ou memória).
async function resolveQuoteYardSlice(actor: ServiceQuoteActorContext): Promise<ServiceQuoteYardScope | undefined> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined;
  const scope = await resolveActorYardScope(actor);
  return scope.organizationWide ? undefined : { yardIds: [...scope.yardIds], actorUserId: actor.userId };
}

// A regra de pátio da OS (JS), espelho do SQL: custódia não anulada vence (um só processo com pátio); custódia sem
// pátio única ou 2+ processos → nenhum; sem custódia → a unidade da OS (wo.yard_id ?? unit.default_yard_id).
async function resolveServiceQuoteOsYard(tenantId: string, workOrderId: string): Promise<{
  found: boolean;
  yardId?: string;
  yardName?: string;
}> {
  const client = await prismaClient();
  return withTenantRls(client, tenantId, async (tx) => {
    const withYard = await tx.impoundProcess.findMany({
      where: { tenant_id: tenantId, service_order_id: workOrderId, voided_at: null, yard_id: { not: null } },
      select: { yard_id: true, yard: { select: { name: true } } },
    });
    const anyCustody = await tx.impoundProcess.count({ where: { tenant_id: tenantId, service_order_id: workOrderId, voided_at: null } });
    if (anyCustody > 0) {
      const custody = withYard.length === 1 ? withYard[0] : undefined;
      return { found: true, yardId: custody?.yard_id ?? undefined, yardName: custody?.yard?.name };
    }
    const wo = await tx.workOrder.findFirst({
      where: { tenant_id: tenantId, id: workOrderId },
      select: {
        yard_id: true,
        yard: { select: { name: true } },
        authority_unit: { select: { default_yard_id: true, default_yard: { select: { name: true } } } },
      },
    });
    if (!wo) return { found: false };
    return {
      found: true,
      yardId: wo.yard_id ?? wo.authority_unit?.default_yard_id ?? undefined,
      yardName: wo.yard_id ? wo.yard?.name : wo.authority_unit?.default_yard?.name,
    };
  });
}

async function resolveQuoteYard(
  actor: ServiceQuoteActorContext, workOrderId: string | undefined, requestedYardId: string | undefined,
): Promise<string | undefined> {
  if (!workOrderId || env.CORE_SAAS_PERSISTENCE !== "prisma") return requestedYardId;
  const { yardId: osYardId } = await loadReachableWorkOrderYard(actor, workOrderId, false);
  if (!osYardId) throw workOrderYardMissingError();
  if (requestedYardId !== undefined && requestedYardId !== osYardId) throw quoteYardMismatchError();
  return osYardId;
}

async function loadReachableWorkOrderYard(
  actor: ServiceQuoteActorContext, workOrderId: string, isOption: boolean,
) {
  const scope = await resolveActorYardScope(actor);
  const order = await resolveServiceQuoteOsYard(actor.tenantId, workOrderId);
  if (!scope.organizationWide && !canAccessRequiredYard(scope, order.yardId)) throw workOrderNotFoundError();
  if (!order.found) {
    if (isOption) throw workOrderNotFoundError();
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_work_order_reference", "The referenced work order does not exist for this tenant.");
  }
  return order;
}

function workOrderYardMissingError(): ServiceQuoteError {
  return new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "work_order_yard_missing", "The referenced work order has no effective yard.");
}

function quoteYardMismatchError(): ServiceQuoteError {
  return new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "quote_yard_mismatch", "The quote must use the work order's effective yard.");
}

function yardNotAvailableError(): ServiceQuoteError {
  return new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "yard_not_available", "The yard is not available.");
}

async function quoteYardConfirmation(actor: ServiceQuoteActorContext, yardId: string | undefined) {
  if (!yardId || env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined;
  const [{ createDefaultWorkOrderService }, { confirmYardInTx }] = await Promise.all([
    import("../work-orders/work-order.service.js"),
    import("../work-orders/work-order-scope.js"),
  ]);
  const workOrders = await createDefaultWorkOrderService();
  const yards = await workOrders.creatableYards(actor);
  if (!yards?.some((yard) => yard.id === yardId)) throw yardNotAvailableError();
  const input: ConfirmCreationYardInput = { tenantId: actor.tenantId, actorUserId: actor.userId, yardId };
  return async (tx: Prisma.TransactionClient) => {
    try {
      await confirmYardInTx(tx, input);
    } catch (error) {
      if (error instanceof WorkOrderError && error.reason === "yard_not_available") throw yardNotAvailableError();
      throw error;
    }
  };
}

function decisionRouteRequiredError(): ServiceQuoteError {
  return new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "decision_route_required", "Use the decision route to approve or reject a quote.");
}

function quoteYardOutdatedError(): ServiceQuoteError {
  return new ServiceQuoteError(409, "SERVICE_QUOTE_CONFLICT", "quote_yard_outdated", "The work order's yard changed. Update the quote before approval.");
}

function quoteNotShareableError(): ServiceQuoteError {
  return new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "quote_not_shareable", "A void quote cannot be shared.");
}

function assertQuoteCanBeDecided(quote: ServiceQuote, rejecting = false): void {
  if (quote.createdWorkOrderId) throw quoteAlreadyApproved(quote.createdWorkOrderId);
  if (rejecting && quote.status === "rejected") {
    throw new ServiceQuoteError(409, "SERVICE_QUOTE_CONFLICT", "quote_already_rejected", "This quote has already been rejected.");
  }
  if (quote.status !== "draft") {
    throw new ServiceQuoteError(409, "SERVICE_QUOTE_CONFLICT", "quote_not_approvable", "This quote is no longer a draft.");
  }
}

function quoteChangedError(): ServiceQuoteError {
  return new ServiceQuoteError(409, "SERVICE_QUOTE_CONFLICT", "quote_changed", "The quote changed. Reload it and try again.");
}

function quoteNotEditableError(status: string): ServiceQuoteError {
  return new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "quote_not_editable", "A " + status + " quote can no longer be edited (anti-refaturamento).");
}

function quoteIncompleteError(missing: readonly QuoteMissingField[]): ServiceQuoteError {
  return new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "quote_incomplete", "Required quote information is missing.", { missing });
}

function hasMissingVehicleFields(quote: ServiceQuote): boolean {
  return !quote.vehiclePlate?.trim() || !quote.vehicleModel?.trim() || !quote.vehicleColor?.trim();
}

function withQuoteVehicleDeclaration(quote: ServiceQuote, declaration: boolean | undefined): ServiceQuote {
  return { ...quote, isVehicle: declaration ?? (quote.status === "draft" ? null : undefined) };
}

async function loadQuoteVehicleDeclaration(actor: ServiceQuoteActorContext, serviceCatalogId: string): Promise<boolean | undefined> {
  const catalog = await createDefaultServiceCatalogService();
  try {
    return (await catalog.get(actor, serviceCatalogId)).isVehicleService;
  } catch (error) {
    if (!(error instanceof ServiceCatalogError) || error.statusCode !== 404) throw error;
    throw new ServiceQuoteError(404, "SERVICE_QUOTE_NOT_FOUND", "service_not_found", "Service was not found.");
  }
}

function resolveQuoteVehicle(declared: boolean | undefined, answer: unknown): boolean {
  if (answer !== undefined && typeof answer !== "boolean") {
    throw new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "invalid_is_vehicle", "is_vehicle must be a boolean.");
  }
  if (declared !== undefined && answer !== undefined && declared !== answer) {
    throw new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", "is_vehicle_conflict", "is_vehicle conflicts with the service catalog declaration.");
  }
  const isVehicle = declared ?? answer;
  if (isVehicle === undefined) throw quoteIncompleteError(["is_vehicle"]);
  return isVehicle;
}

async function resolveOwnerName(actor: ServiceQuoteActorContext, customerId: string): Promise<string> {
  const { createDefaultCustomerService } = await import("../customers/customer.service.js");
  const customerService = await createDefaultCustomerService();
  try {
    return (await customerService.get(actor, customerId)).name;
  } catch (error) {
    if (!(error instanceof CustomerError) || error.statusCode !== 404) throw error;
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_customer_reference", "The referenced customer does not exist for this tenant.");
  }
}

function quoteNotFoundError(): ServiceQuoteError {
  return new ServiceQuoteError(404, "SERVICE_QUOTE_NOT_FOUND", "not_found", "Service quote was not found.");
}

function workOrderNotFoundError(): ServiceQuoteError {
  return new ServiceQuoteError(404, "SERVICE_QUOTE_NOT_FOUND", "work_order_not_found", "The referenced work order was not found.");
}

function quoteScopeUnavailable(): ServiceQuoteError {
  return new ServiceQuoteError(503, "SERVICE_UNAVAILABLE", "access_scope_unavailable", "Não foi possível conferir o seu acesso agora. Tente de novo.");
}

// Resolve as tabelas de valores PUBLICADAS do tenant (só destas se congela preço). Baseado em list()
// para InMemory e Prisma seguirem o MESMO caminho lógico (paridade).
//
// Ω5P PR-03 (F3) — o orçamento resolve SÓ o BUCKET LEGADO (scope/vehicle_category NULL). As tabelas escopadas
// Ω5P (convênio/categoria) NÃO existiam quando esta lógica nasceu → filtrá-las é byte-idêntico ao comportamento
// anterior E impede que uma tabela escopada (destinada ao motor de diárias do pátio) altere um preço de
// orçamento VIVO. A resolução escopada tem caminho próprio (tariff-resolution.resolveTariff, PR-07).
async function resolvePublishedPriceTableIds(repo: PriceTableRepository, tenantId: string): Promise<Set<string>> {
  const result = await repo.list({ tenantId, status: "published", isActive: true, limit: 100, offset: 0 });
  return new Set(
    result.items
      .filter((table) => (table.scope ?? null) === null && (table.vehicleCategory ?? null) === null)
      .map((table) => table.id),
  );
}

// Ω3F-3a (C3) — factories do resolver EXPORTADAS: o módulo work-order-financials congela preço pela
// MESMA máquina de resolução de Tarifa aplicável do orçamento (tabela PUBLICADA + vigência +
// cliente). Extraídas da composição inline anterior SEM mudar comportamento.
export function createMemoryApplicableTariffResolver(): ApplicableTariffResolver {
  const tariffRepository = getMemoryTariffRepositoryForTests();
  const priceTableRepository = getMemoryPriceTableRepositoryForTests();
  return async (tenantId, serviceCatalogId, customerId) => {
    const publishedIds = await resolvePublishedPriceTableIds(priceTableRepository, tenantId);
    return tariffRepository.findApplicable(tenantId, serviceCatalogId, customerId, publishedIds);
  };
}

export async function createPrismaApplicableTariffResolver(): Promise<ApplicableTariffResolver> {
  const { createPrismaTariffRepository } = await import("../tariffs/tariff-prisma.repository.js");
  const { createPrismaPriceTableRepository } = await import("../price-tables/price-table-prisma.repository.js");
  const tariffRepository = await createPrismaTariffRepository();
  const priceTableRepository = await createPrismaPriceTableRepository();
  return async (tenantId, serviceCatalogId, customerId) => {
    const publishedIds = await resolvePublishedPriceTableIds(priceTableRepository, tenantId);
    return tariffRepository.findApplicable(tenantId, serviceCatalogId, customerId, publishedIds);
  };
}

export async function createApplicableTariffResolver(): Promise<ApplicableTariffResolver> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryApplicableTariffResolver();
  }
  return createPrismaApplicableTariffResolver();
}

// B-O6R-09 · fatia 6 (emenda 1.1 EM1-02) — o ÚNICO construtor do 409 da repetição: o código e o motivo de sempre
// (`RBAC_MATRIX.md`), mais o id da OS já ligada ao orçamento.
function quoteAlreadyApproved(workOrderId: string): ServiceQuoteError {
  return new ServiceQuoteError(
    409,
    "SERVICE_QUOTE_CONFLICT",
    "quote_already_approved",
    "This quote has already been approved and generated a work order.", { workOrderId });
}

const memoryRepository = new InMemoryServiceQuoteRepository();
let defaultServicePromise: Promise<ServiceQuoteService> | undefined;

export function createMemoryServiceQuoteService(): ServiceQuoteService {
  return new ServiceQuoteService(memoryRepository, createMemoryApplicableTariffResolver());
}

export function getMemoryServiceQuoteRepositoryForTests(): InMemoryServiceQuoteRepository {
  return memoryRepository;
}

export async function createDefaultServiceQuoteService(): Promise<ServiceQuoteService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryServiceQuoteService();
  }
  defaultServicePromise ??= createPrismaServiceQuoteService();
  return defaultServicePromise;
}

export function resetServiceQuoteRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaServiceQuoteService(): Promise<ServiceQuoteService> {
  const { createPrismaServiceQuoteRepository } = await import("./service-quote-prisma.repository.js");
  const repository = await createPrismaServiceQuoteRepository();
  return new ServiceQuoteService(repository, await createPrismaApplicableTariffResolver());
}
