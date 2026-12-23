import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { memoryYardExists } from "../yard/yard.service.js";
import { RlsPrismaYardPriceSheetRepository } from "./yard-price-sheet-prisma.repository.js";
import { InMemoryYardPriceSheetRepository, type YardPriceSheetRepository } from "./yard-price-sheet.repository.js";
import type {
  CreateYardPriceSheetInput,
  CreateYardPriceSheetItemInput,
  ListYardPriceSheetResult,
  UpdateYardPriceSheetItemInput,
  YardPriceSheet,
  YardPriceSheetActorContext,
  YardPriceSheetItem,
  YardScopedWrites,
} from "./yard-price-sheet.types.js";
import { OUT_OF_YARD_SCOPE, YardPriceSheetError } from "./yard-price-sheet.types.js";
import {
  assertPercentWithinBounds,
  parseItemName,
  parseLimit,
  parseOffset,
  parseOptionalItemName,
  parseOptionalPricingMode,
  parseOptionalSheetItemValue,
  parseOptionalUuid,
  parsePricingMode,
  parseRequiredUuid,
  parseSheetItemValue,
  parseVehicleCategory,
} from "./yard-price-sheet.validators.js";

type RawRecord = Record<string, unknown>;

export type YardPriceSheetWithItems = YardPriceSheet & { readonly items: readonly YardPriceSheetItem[] };

function sheetNotFound(): YardPriceSheetError {
  return new YardPriceSheetError(404, "YARD_PRICE_SHEET_NOT_FOUND", "not_found", "Yard price sheet was not found.");
}

function itemNotFound(): YardPriceSheetError {
  return new YardPriceSheetError(404, "YARD_PRICE_SHEET_ITEM_NOT_FOUND", "not_found", "Yard price sheet item was not found.");
}

// Mesmo texto do pátio de outra organização (yard-price-sheet-prisma.repository.ts, translateSheetError): pátio fora
// do escopo do ator não revela que existe.
function invalidYardReference(): YardPriceSheetError {
  return new YardPriceSheetError(400, "YARD_PRICE_SHEET_INVALID", "invalid_yard_reference", "The referenced yard does not exist for this tenant.");
}

// B-SEG-ROTAS-ESCOPO-PATIO — a planilha de custos é dado DO pátio: o ator sem concessão ORGANIZATION lê e grava só a
// dos pátios do seu escopo (resolvedor canônico, fail-closed). Fora dele, a resposta é a de id desconhecido (404) ou a
// de pátio de outra organização (400 invalid_yard_reference), sempre ANTES de validar o corpo. Com o leitor de escopo
// (runtime prisma), toda escrita passa pela trava do escopo na mesma transação (`scopedWrites`). Sem leitor (runtime
// em memória), o serviço segue organizacional, como o módulo de pátios (P-SEG-ROTAS-RUNTIME-MEMORIA).
export class YardPriceSheetService {
  constructor(
    private readonly repository: YardPriceSheetRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly scopedWrites?: YardScopedWrites,
  ) {}

  async listSheets(actor: YardPriceSheetActorContext, query: RawRecord): Promise<ListYardPriceSheetResult> {
    const scope = await this.resolveScope(actor);
    return this.repository.listSheets({
      tenantId: actor.tenantId,
      yardId: parseOptionalUuid(query.yard_id ?? query.yardId, "yardId"),
      ...(scope.organizationWide ? {} : { allowedYardIds: [...scope.yardIds] }),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async createSheet(actor: YardPriceSheetActorContext, body: RawRecord): Promise<YardPriceSheet> {
    const yardId = parseRequiredUuid(body.yard_id ?? body.yardId, "yardId");
    const yardVisible = await this.canSeeYard(actor, yardId);
    if (!yardVisible) throw invalidYardReference();
    const input: CreateYardPriceSheetInput = {
      tenantId: actor.tenantId,
      yardId,
      vehicleCategory: parseVehicleCategory(body.vehicle_category ?? body.vehicleCategory),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    if (!this.accessScopes) return this.repository.createSheet(input);
    const created = await this.requireScopedWrites().createSheetInYardScope(actor, input);
    if (created === OUT_OF_YARD_SCOPE) throw invalidYardReference();
    return created;
  }

  async getSheet(actor: YardPriceSheetActorContext, sheetId: string): Promise<YardPriceSheetWithItems> {
    const sheet = await this.findSheet(actor, sheetId);
    const items = await this.repository.listItemsBySheet(actor.tenantId, sheet.id);
    return { ...sheet, items };
  }

  async listItems(actor: YardPriceSheetActorContext, sheetId: string): Promise<readonly YardPriceSheetItem[]> {
    const sheet = await this.findSheet(actor, sheetId);
    return this.repository.listItemsBySheet(actor.tenantId, sheet.id);
  }

  async createItem(actor: YardPriceSheetActorContext, sheetId: string, body: RawRecord): Promise<YardPriceSheetItem> {
    const sheet = await this.findSheet(actor, sheetId);
    const pricingMode = parsePricingMode(body.pricing_mode ?? body.pricingMode);
    const input: CreateYardPriceSheetItemInput = {
      tenantId: actor.tenantId,
      yardPriceSheetId: sheet.id,
      name: parseItemName(body.name),
      pricingMode,
      value: parseSheetItemValue(body.value, pricingMode),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    if (!this.accessScopes) return this.repository.createItem(input);
    const created = await this.requireScopedWrites().createItemInYardScope(actor, input);
    if (created === OUT_OF_YARD_SCOPE) throw sheetNotFound();
    return created;
  }

  async updateItem(actor: YardPriceSheetActorContext, itemId: string, body: RawRecord): Promise<YardPriceSheetItem> {
    const current = await this.repository.findItemById(actor.tenantId, parseRequiredUuid(itemId, "itemId"));
    if (!current) throw itemNotFound();
    const owner = await this.repository.findSheetById(actor.tenantId, current.yardPriceSheetId);
    const ownerVisible = owner !== undefined && (await this.canSeeYard(actor, owner.yardId));
    if (!ownerVisible) throw itemNotFound();
    const name = parseOptionalItemName(body.name);
    const pricingMode = parseOptionalPricingMode(body.pricing_mode ?? body.pricingMode);
    // O teto do percentual vale para o estado FINAL do item: trocar só o modo para PERCENT confere o valor gravado.
    const effectiveMode = pricingMode ?? current.pricingMode;
    const value = parseOptionalSheetItemValue(body.value, effectiveMode);
    assertPercentWithinBounds(value ?? current.value, effectiveMode);
    const input: UpdateYardPriceSheetItemInput = {
      tenantId: actor.tenantId,
      itemId: current.id,
      name,
      pricingMode,
      value,
      updatedBy: actor.userId,
    };
    const updated = this.accessScopes
      ? await this.requireScopedWrites().updateItemInYardScope(actor, input)
      : await this.repository.updateItem(input);
    if (updated === undefined || updated === OUT_OF_YARD_SCOPE) throw itemNotFound();
    return updated;
  }

  private async findSheet(actor: YardPriceSheetActorContext, sheetId: string): Promise<YardPriceSheet> {
    const sheet = await this.repository.findSheetById(actor.tenantId, parseRequiredUuid(sheetId, "sheetId"));
    const visible = sheet !== undefined && (await this.canSeeYard(actor, sheet.yardId));
    if (!visible || sheet === undefined) throw sheetNotFound();
    return sheet;
  }

  private async canSeeYard(actor: YardPriceSheetActorContext, yardId: string): Promise<boolean> {
    return canAccessScopedResource(await this.resolveScope(actor), { yardId });
  }

  private async resolveScope(actor: YardPriceSheetActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) return organizationWideLegacyScope();
    return resolveActorAccessScope(this.accessScopes, actor);
  }

  private requireScopedWrites(): YardScopedWrites {
    if (!this.scopedWrites) throw new Error("yard_price_sheet_scoped_writes_required");
    return this.scopedWrites;
  }
}

function organizationWideLegacyScope(): EffectiveUserAccessScope {
  return { organizationWide: true, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() };
}

export function buildPrismaYardPriceSheetService(client: PrismaClient): YardPriceSheetService {
  const repository = new RlsPrismaYardPriceSheetRepository(client);
  return new YardPriceSheetService(repository, new RlsUserAccessScopeRepository(client), repository);
}

const memoryRepository = new InMemoryYardPriceSheetRepository(memoryYardExists);
let defaultServicePromise: Promise<YardPriceSheetService> | undefined;

export function createMemoryYardPriceSheetService(): YardPriceSheetService {
  return new YardPriceSheetService(memoryRepository);
}

export function getMemoryYardPriceSheetRepositoryForTests(): InMemoryYardPriceSheetRepository {
  return memoryRepository;
}

export async function createDefaultYardPriceSheetService(): Promise<YardPriceSheetService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryYardPriceSheetService();
  }
  defaultServicePromise ??= createPrismaYardPriceSheetService();
  return defaultServicePromise;
}

export function resetYardPriceSheetRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaYardPriceSheetService(): Promise<YardPriceSheetService> {
  const { prisma } = await import("../../database/prisma.js");
  return buildPrismaYardPriceSheetService(prisma);
}