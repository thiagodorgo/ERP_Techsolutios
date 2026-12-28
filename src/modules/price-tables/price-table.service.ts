import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import {
  canReadBranchResource,
  canWriteBranchResource,
  OUT_OF_BRANCH_SCOPE,
  resolveReadableBranchResourceScope,
  RlsYardBranchReader,
  type ReadableBranchResourceScope,
  type YardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import {
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { RlsPrismaTariffRepository } from "../tariffs/tariff-prisma.repository.js";
import { RlsPrismaPriceTableRepository } from "./price-table-prisma.repository.js";
import {
  InMemoryPriceTableRepository,
  type PriceTableRepository,
} from "./price-table.repository.js";
import type {
  CreatePriceTableInput,
  PriceTable,
  PriceTableActorContext,
  ListPriceTableInput,
  ListPriceTableResult,
  UpdatePriceTableInput,
} from "./price-table.types.js";
import { PRICE_TABLE_STATUS_TRANSITIONS, PriceTableError } from "./price-table.types.js";
import {
  parseCurrency,
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalCreationDate,
  parseOptionalDate,
  parseOptionalDescription,
  parseOptionalScope,
  parseOptionalSearch,
  parseOptionalStatus,
  parseOptionalVehicleCategory,
  parseOptionalVersion,
  parseRequiredUuid,
  readOptionalBoolean,
  requireCreationScope,
  requireCreationValidFrom,
} from "./price-table.validators.js";
import { buildTariffOverlapChecker, type TariffOverlapChecker } from "./price-table-resolution.js";
import { getMemoryTariffRepositoryForTests } from "../tariffs/tariff.service.js";
import { isVehicleCategory } from "../vehicle-types/vehicle-types.types.js";

type RawRecord = Record<string, unknown>;

type PriceTableReach = { readonly scope: EffectiveUserAccessScope; readonly readable: ReadableBranchResourceScope };

// B-SEG-RECORTE-PATIO (F02) — a tabela de preço é da filial (ou geral, sem filial). O ator restrito lê as da filial dos
// seus pátios e as gerais; grava só nas filiais concedidas a ele, e a geral só com a organização inteira. Fora do
// alcance de leitura: 404 igual ao de id desconhecido. Visível sem poder editar: 403, sem gravar nada. Sem o leitor de
// escopo: 503 antes de qualquer consulta. Cobrança, tarifa e orçamento usam o repositório direto e seguem sem recorte.
export class PriceTableService {
  // Ω5P PR-03 (RN-TAR-01) — o overlapChecker é OPCIONAL: `new PriceTableService(repo)` (usos de teste legados)
  // segue sem guarda; as factories (memory/prisma) injetam o checker → a guarda de não-sobreposição só dispara
  // na transição draft→published. Não-amplificador (guarda read-only; só recusa com 409).
  constructor(
    private readonly repository: PriceTableRepository,
    private readonly overlapChecker?: TariffOverlapChecker,
    accessScopes?: UserAccessScopeReader,
    private readonly yardBranches?: YardBranchReader,
  ) {
    // Só o repositório em memória (sem banco nem concessões) nasce com o leitor explícito de organização inteira.
    this.accessScopes = accessScopes ?? (repository instanceof InMemoryPriceTableRepository ? memoryOrganizationScopes : undefined);
  }

  private readonly accessScopes: UserAccessScopeReader | undefined;

  async list(actor: PriceTableActorContext, query: RawRecord): Promise<ListPriceTableResult> {
    const { readable } = await this.resolveReach(actor);
    const input: ListPriceTableInput = {
      tenantId: actor.tenantId,
      readable,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      status: parseOptionalStatus(query.status),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(
    actor: PriceTableActorContext,
    body: RawRecord,
    options?: { readonly requireCreationCriteria: true },
  ): Promise<PriceTable> {
    if (!(this.repository instanceof InMemoryPriceTableRepository) && !this.repository.createInBranchScope) {
      throw scopeReaderUnavailable();
    }
    const { scope } = await this.resolveReach(actor);
    const branchId = parseOptionalBranchId(body);
    const writable = canWriteBranchResource(scope, branchId ?? null); // segrecorte:F02:create predicate
    if (!writable) throw branchWriteForbidden();
    const validFrom = body.valid_from ?? body.validFrom;
    const validTo = body.valid_to ?? body.validTo;
    const input: CreatePriceTableInput = {
      tenantId: actor.tenantId,
      name: parseName(body.name),
      description: parseOptionalDescription(body.description),
      currency: parseCurrency(body.currency),
      version: parseOptionalVersion(body.version) ?? 1,
      validFrom: options?.requireCreationCriteria ? requireCreationValidFrom(validFrom) : parseOptionalDate(validFrom, "validFrom"),
      validTo: options?.requireCreationCriteria ? parseOptionalCreationDate(validTo, "validTo") : parseOptionalDate(validTo, "validTo"),
      scope: options?.requireCreationCriteria ? requireCreationScope(body.scope) : parseOptionalScope(body.scope),
      vehicleCategory: parseOptionalVehicleCategory(body.vehicle_category ?? body.vehicleCategory),
      branchId,
      // Nova tabela sempre nasce em rascunho (RN-CAD-008); publica-se depois via PATCH status.
      status: "draft",
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    };
    if (this.repository instanceof InMemoryPriceTableRepository) return this.repository.create(input);
    const created = await this.repository.createInBranchScope?.(actor, input);
    if (!created) throw scopeReaderUnavailable();
    if (created === OUT_OF_BRANCH_SCOPE) throw branchWriteForbidden();
    return created;
  }

  async get(actor: PriceTableActorContext, priceTableId: string): Promise<PriceTable> {
    return (await this.findReadable(actor, priceTableId)).table;
  }

  async update(actor: PriceTableActorContext, priceTableId: string, body: RawRecord): Promise<PriceTable> {
    if (!(this.repository instanceof InMemoryPriceTableRepository) && !this.repository.updateInBranchScope) {
      throw scopeReaderUnavailable();
    }
    const { table: current, scope } = await this.findReadable(actor, priceTableId);
    const nextBranchId = parseOptionalBranchId(body);
    // Mudar de filial exige poder editar a filial atual E a nova.
    const targets = [current.branchId ?? null, nextBranchId ?? current.branchId ?? null];
    const writable = targets.every((branchId) => canWriteBranchResource(scope, branchId)); // segrecorte:F02:update predicate
    if (!writable) throw branchWriteForbidden();

    // RN-CAD-008 — máquina de estado: só transições permitidas; senão 422.
    const nextStatus = parseOptionalStatus(body.status);
    if (nextStatus !== undefined && nextStatus !== current.status) {
      if (!PRICE_TABLE_STATUS_TRANSITIONS[current.status].includes(nextStatus)) {
        throw new PriceTableError(
          422,
          "PRICE_TABLE_INVALID",
          "invalid_status_transition",
          `Cannot change status from ${current.status} to ${nextStatus}.`,
        );
      }
    }

    const nextScope = parseOptionalScope(body.scope);
    const rawVehicleCategory = body.vehicle_category ?? body.vehicleCategory;
    // A3 (B-LEG-M12-06): valor gravado antes do PR com app-code livre (ex.: "MOTO") é preservado quando o
    // PATCH reenvia a MESMA categoria (no-op) — não é escrita nova, não afrouxa o enum. Valor diferente ou
    // novo segue validado contra MOTORCYCLE|CAR|TRUCK.
    const nextVehicleCategory =
      typeof rawVehicleCategory === "string" &&
      rawVehicleCategory.trim().toUpperCase() === current.vehicleCategory &&
      !isVehicleCategory(current.vehicleCategory)
        ? undefined
        : parseOptionalVehicleCategory(rawVehicleCategory);
    const nextValidFrom = parseOptionalDate(body.valid_from ?? body.validFrom, "validFrom");
    const nextValidTo = parseOptionalDate(body.valid_to ?? body.validTo, "validTo");

    // RN-TAR-01 (F2, D-Ω5P-TAR-04) — a guarda de NÃO-sobreposição roda sempre que a tabela RESULTAR APLICÁVEL
    // (status `published` E is_active=true) E algum eixo de aplicabilidade tiver mudado: transição de publicação,
    // REATIVAÇÃO (is_active false→true — ciclo-2: reativar recria a sobreposição, pois `findPublishedInBucket`
    // exige is_active), OU o PATCH mexeu no BUCKET/janela (scope, vehicle_category, valid_from, valid_to).
    // Fecha o bypass: tabela publicada segue editável (D-OMEGA2A). DESATIVAR segue livre (resultingIsActive=false
    // → sem guarda). Confronta o BUCKET efetivo (pós-patch) com as demais publicadas+ativas do mesmo bucket +
    // janela sobreposta → 409.
    const nextIsActive = readOptionalBoolean(body.is_active ?? body.isActive);
    const resultingStatus = nextStatus ?? current.status;
    const resultingIsActive = nextIsActive ?? current.isActive;
    const isBecomingPublished = nextStatus === "published" && current.status !== "published";
    const isBecomingActive = nextIsActive === true && current.isActive === false;
    const touchesBucketOrWindow =
      body.scope !== undefined ||
      body.vehicle_category !== undefined ||
      body.vehicleCategory !== undefined ||
      body.branch_id !== undefined ||
      body.branchId !== undefined ||
      body.valid_from !== undefined ||
      body.validFrom !== undefined ||
      body.valid_to !== undefined ||
      body.validTo !== undefined;
    if (
      resultingStatus === "published" &&
      resultingIsActive === true &&
      (isBecomingPublished || isBecomingActive || touchesBucketOrWindow) &&
      this.overlapChecker
    ) {
      const overlap = await this.overlapChecker({
        tenantId: actor.tenantId,
        priceTableId: current.id,
        scope: (nextScope ?? current.scope) ?? null,
        vehicleCategory: (nextVehicleCategory ?? current.vehicleCategory) ?? null,
        branchId: nextBranchId ?? current.branchId ?? null,
        validFrom: (nextValidFrom ?? current.validFrom) ?? null,
        validTo: (nextValidTo ?? current.validTo) ?? null,
      });
      if (overlap) {
        throw new PriceTableError(
          409,
          "TARIFF_OVERLAP",
          "tariff_overlap",
          "Another published price table with the same scope and vehicle category has an overlapping validity window and a shared service.",
        );
      }
    }

    const input: UpdatePriceTableInput = {
      tenantId: actor.tenantId,
      priceTableId: parseRequiredUuid(priceTableId, "priceTableId"),
      name: body.name === undefined ? undefined : parseName(body.name),
      description: parseOptionalDescription(body.description),
      currency: body.currency === undefined ? undefined : parseCurrency(body.currency),
      version: parseOptionalVersion(body.version),
      validFrom: nextValidFrom,
      validTo: nextValidTo,
      status: nextStatus,
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      scope: nextScope,
      vehicleCategory: nextVehicleCategory,
      branchId: nextBranchId,
      updatedBy: actor.userId,
    };
    const expectedBranchId = current.branchId ?? null;
    const updated = this.repository instanceof InMemoryPriceTableRepository
      ? await this.repository.update(input, expectedBranchId)
      : await this.repository.updateInBranchScope?.(actor, input, expectedBranchId);
    if (updated === OUT_OF_BRANCH_SCOPE) {
      await this.findReadable(actor, priceTableId);
      throw branchWriteForbidden();
    }
    if (!updated) throw priceTableNotFound();
    return updated;
  }

  private async findReadable(
    actor: PriceTableActorContext,
    priceTableId: string,
  ): Promise<PriceTableReach & { readonly table: PriceTable }> {
    const reach = await this.resolveReach(actor);
    const table = await this.repository.findById(actor.tenantId, parseRequiredUuid(priceTableId, "priceTableId"));
    if (!table) throw priceTableNotFound();
    const visible = canReadBranchResource(reach.readable, table.branchId ?? null); // segrecorte:F02:get predicate
    if (!visible) throw priceTableNotFound();
    return { ...reach, table };
  }

  private async resolveReach(actor: PriceTableActorContext): Promise<PriceTableReach> {
    if (!this.accessScopes) throw scopeReaderUnavailable();
    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (scope.organizationWide) {
      return { scope, readable: { organizationWide: true, branchIds: new Set(), includesGlobal: true } };
    }
    if (!this.yardBranches) throw scopeReaderUnavailable();
    return { scope, readable: await resolveReadableBranchResourceScope(scope, this.yardBranches, actor.tenantId) };
  }
}

function parseOptionalBranchId(body: RawRecord): string | undefined {
  if (body.branch_id === undefined && body.branchId === undefined) return undefined;
  return parseRequiredUuid(body.branch_id ?? body.branchId, "branchId");
}

function priceTableNotFound(): PriceTableError {
  return new PriceTableError(404, "PRICE_TABLE_NOT_FOUND", "not_found", "Price table was not found.");
}

function branchWriteForbidden(): PriceTableError {
  return new PriceTableError(403, "FORBIDDEN", "branch_scope_forbidden", "The actor cannot change price tables of this branch.");
}

function scopeReaderUnavailable(): PriceTableError {
  return new PriceTableError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
}

const memoryOrganizationScopes: UserAccessScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
};

export function buildPrismaPriceTableService(client: PrismaClient): PriceTableService {
  const repository = new RlsPrismaPriceTableRepository(client);
  const overlapChecker = buildTariffOverlapChecker(repository, new RlsPrismaTariffRepository(client));
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F02 wire
  return new PriceTableService(repository, overlapChecker, scopeReader, new RlsYardBranchReader(client));
}

const memoryRepository = new InMemoryPriceTableRepository();
let defaultServicePromise: Promise<PriceTableService> | undefined;

export function createMemoryPriceTableService(): PriceTableService {
  // RN-TAR-01 — no modo memória a guarda usa os MESMOS singletons dos módulos (paridade com o Prisma).
  const overlapChecker = buildTariffOverlapChecker(memoryRepository, getMemoryTariffRepositoryForTests());
  return new PriceTableService(memoryRepository, overlapChecker, memoryOrganizationScopes);
}

export function getMemoryPriceTableRepositoryForTests(): InMemoryPriceTableRepository {
  return memoryRepository;
}

export async function createDefaultPriceTableService(): Promise<PriceTableService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryPriceTableService();
  }
  defaultServicePromise ??= createPrismaPriceTableService();
  return defaultServicePromise;
}

export function resetPriceTableRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaPriceTableService(): Promise<PriceTableService> {
  const { prisma } = await import("../../database/prisma.js");
  return buildPrismaPriceTableService(prisma);
}
