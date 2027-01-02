import { env } from "../../config/env.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { TERM_TEMPLATES, type TermTemplate } from "../branches/branch.types.js";
import { assertYardAccountOnUpdate, InMemoryYardRepository, type YardRepository } from "./yard.repository.js";
import type {
  ListYardResult,
  Yard,
  YardAccountLink,
  YardActorContext,
  YardArea,
  YardSpot,
} from "./yard.types.js";
import { YardError } from "./yard.types.js";
import { yardGroupReachOf, type YardGroupResolver } from "./yard-group.service.js";
import {
  parseAddress,
  parseCode,
  parseKind,
  parseLimit,
  parseName,
  parseNullableUuid,
  parseOffset,
  parseOperationalStatus,
  parseOptionalAddress,
  parseOptionalCapacityHint,
  parseOptionalCode,
  parseOptionalName,
  parseOptionalSearch,
  parseOptionalTimezone,
  parseOptionalBankAccountType,
  parseOptionalCityIbgeCode,
  parseOptionalDocument,
  parseOptionalEmail,
  parseOptionalLatitude,
  parseOptionalLongitude,
  parseOptionalPhone,
  parseOptionalText,
  parseOptionalUf,
  parseOptionalZipCode,
  parseOptionalUuid,
  parseOptionalVehicleClass,
  parseRequiredUuid,
  parseTimezone,
  parseVehicleClass,
  readOptionalBoolean,
} from "./yard.validators.js";

type RawRecord = Record<string, unknown>;

export class YardService {
  constructor(
    private readonly repository: YardRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly resolveYardGroup?: YardGroupResolver,
    private readonly readEffectiveReach?: (userId: string, tenantId: string) => Promise<EffectiveUserAccessScope>,
  ) {}

  async list(actor: YardActorContext, query: RawRecord): Promise<ListYardResult> {
    const scope = await this.resolveReadScope(actor);
    return this.repository.listYards({
      tenantId: actor.tenantId,
      branchId: parseOptionalUuid(query.branch_id ?? query.branchId, "branchId"),
      ...(scope.organizationWide
        ? {}
        : { allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds] }),
      active: readOptionalBoolean(query.active),
      missingFiscal: readOptionalBoolean(query.missing_fiscal ?? query.missingFiscal),
      missingComplete: readOptionalBoolean(query.missing_complete ?? query.missingComplete),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
  }

  async create(actor: YardActorContext, body: RawRecord): Promise<Yard> {
    // B-PATIO-FILIAL-OBRIGATORIA — todo pátio nasce com filial (tipo Filial, ativa, da organização e do escopo do ator).
    const scope = await this.resolveScope(actor);
    const branchId = await this.requireFilial(actor, scope, body.branch_id ?? body.branchId);
    // B-CADASTROS-COMPLETOS (F3) — grupo ATIVO da organização DEPOIS da filial. Em memória (sem resolver) não trava.
    const yardGroupId = await this.requireYardGroup(actor, scope, body.yard_group_id ?? body.yardGroupId);
    for (const [field, value] of [
      ["financial_account_id", rawFinancialAccount(body)],
      ["city_ibge_code", body.city_ibge_code ?? body.cityIbgeCode],
      ["zip_code", body.zip_code ?? body.zipCode],
      ["timezone", body.timezone],
    ] as const) {
      if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
        throw new YardError(422, "YARD_INCOMPLETE", "yard_incomplete", `${field} is required.`);
      }
    }
    assertCreationRequirements("yard", {
      branch_id: branchId,
      yard_group_id: yardGroupId ?? body.yard_group_id ?? body.yardGroupId,
      financial_account_id: rawFinancialAccount(body),
      city_ibge_code: body.city_ibge_code ?? body.cityIbgeCode,
      zip_code: body.zip_code ?? body.zipCode,
      timezone: body.timezone,
    });
    const financialAccountId = parseOptionalUuid(rawFinancialAccount(body), "financialAccountId");
    return this.repository.createYard({
      tenantId: actor.tenantId,
      branchId,
      yardGroupId,
      name: parseName(body.name),
      address: parseAddress(body.address),
      capacityHint: parseOptionalCapacityHint(body.capacity_hint ?? body.capacityHint) ?? undefined,
      timezone: parseTimezone(body.timezone),
      active: readOptionalBoolean(body.active) ?? true,
      termTemplate: parseYardTermTemplate(body.term_template !== undefined ? body.term_template : body.termTemplate),
      policeStationId: parseOptionalUuid(body.police_station_id ?? body.policeStationId, "policeStationId"),
      financialAccountId,
      accountLink: accountLinkOf(actor, body, financialAccountId),
      document: parseOptionalDocument(body.document),
      legalName: parseOptionalText(body.legal_name ?? body.legalName, "legalName", 240),
      tradeName: parseOptionalText(body.trade_name ?? body.tradeName, "tradeName", 160),
      cityIbgeCode: parseOptionalCityIbgeCode(body.city_ibge_code ?? body.cityIbgeCode),
      street: parseOptionalText(body.street, "street", 240),
      addressNumber: parseOptionalText(body.address_number ?? body.addressNumber, "addressNumber", 20),
      addressComplement: parseOptionalText(body.address_complement ?? body.addressComplement, "addressComplement", 240),
      addressNeighborhood: parseOptionalText(body.address_neighborhood ?? body.addressNeighborhood, "addressNeighborhood", 240),
      addressCity: parseOptionalText(body.address_city ?? body.addressCity, "addressCity", 240),
      addressState: parseOptionalUf(body.address_state ?? body.addressState),
      zipCode: parseOptionalZipCode(body.zip_code ?? body.zipCode),
      phone: parseOptionalPhone(body.phone),
      email: parseOptionalEmail(body.email),
      managerName: parseOptionalText(body.manager_name ?? body.managerName, "managerName", 160),
      managerDocument: parseOptionalDocument(body.manager_document ?? body.managerDocument, "managerDocument"),
      bankCode: parseOptionalText(body.bank_code ?? body.bankCode, "bankCode", 20),
      bankAgency: parseOptionalText(body.bank_agency ?? body.bankAgency, "bankAgency", 20),
      bankAgencyDigit: parseOptionalText(body.bank_agency_digit ?? body.bankAgencyDigit, "bankAgencyDigit", 10),
      bankAccount: parseOptionalText(body.bank_account ?? body.bankAccount, "bankAccount", 30),
      bankAccountDigit: parseOptionalText(body.bank_account_digit ?? body.bankAccountDigit, "bankAccountDigit", 10),
      bankAccountType: parseOptionalBankAccountType(body.bank_account_type ?? body.bankAccountType),
      latitude: parseOptionalLatitude(body.latitude),
      longitude: parseOptionalLongitude(body.longitude),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  // Edição, áreas, vagas e repasses continuam usando o alcance cadastral.
  get(actor: YardActorContext, yardId: string): Promise<Yard> {
    return this.getScopedYard(actor, yardId, () => this.resolveScope(actor));
  }

  getForRead(actor: YardActorContext, yardId: string): Promise<Yard> {
    return this.getScopedYard(actor, yardId, () => this.resolveReadScope(actor));
  }

  /**
   * B-SIDEBAR-NOME-PATIO — o nome do pátio de quem só alcança UM pátio ativo (o menu lateral o mostra); `null` quando
   * alcança nenhum ou vários. Mesmo alcance e mesmo recorte da lista acima: nada que a pessoa não alcance sai daqui.
   */
  async onlyReachableYard(actor: YardActorContext): Promise<{ readonly id: string; readonly name: string } | null> {
    const { items, total } = await this.list(actor, { active: "true", limit: "2" });
    return total === 1 && items[0] ? { id: items[0].id, name: items[0].name } : null;
  }

  private async getScopedYard(
    actor: YardActorContext,
    yardId: string,
    resolveScope: () => Promise<EffectiveUserAccessScope>,
  ): Promise<Yard> {
    const yard = await this.repository.findYardById(actor.tenantId, parseRequiredUuid(yardId, "yardId"));
    if (!yard) throw yardNotFound();
    const scope = await resolveScope();
    if (!canAccessScopedResource(scope, { branchId: yard.branchId, yardId: yard.id })) {
      throw yardNotFound();
    }
    return yard;
  }

  // Ω5P PR-16 — READ-PORT do owner-portal (BFF público, ator de SISTEMA no tenant vinculado; SEM RBAC HTTP).
  // Só o ENDEREÇO PÚBLICO do pátio (nome + endereço) — §2.8/RN-POR-02: NUNCA timezone/branch/capacidade/ids.
  async getPublicYard(tenantId: string, yardId: string): Promise<{ name: string; address: string } | undefined> {
    const yard = await this.repository.findYardById(tenantId, yardId);
    return yard ? { name: yard.name, address: yard.address } : undefined;
  }

  async update(actor: YardActorContext, yardId: string, body: RawRecord): Promise<Yard> {
    const editsBranch = hasOwnBranch(body);
    let scopePromise: Promise<EffectiveUserAccessScope> | undefined;
    const readScope = () => scopePromise ??= editsBranch ? this.resolveReadScope(actor) : this.resolveScope(actor);
    const current = await this.getScopedYard(actor, yardId, readScope);
    const scope = await readScope();
    const branchId = editsBranch
      ? await this.requireFilial(actor, scope, body.branch_id ?? body.branchId, current)
      : undefined;
    // B-CADASTROS-COMPLETOS (F3) — mover pátio de grupo só com empresa inteira; grupo nunca sai (`null` → 422).
    const yardGroupId = hasOwnYardGroup(body)
      ? await this.requireYardGroupChange(actor, scope, body.yard_group_id ?? body.yardGroupId, current.yardGroupId)
      : undefined;
    for (const [field, value] of [
      ["city_ibge_code", body.city_ibge_code !== undefined ? body.city_ibge_code : body.cityIbgeCode],
      ["zip_code", body.zip_code !== undefined ? body.zip_code : body.zipCode],
      ["timezone", body.timezone],
    ] as const) {
      if (value === null || (typeof value === "string" && !value.trim())) {
        throw new YardError(422, "YARD_INCOMPLETE", "yard_incomplete", `${field} is required.`);
      }
    }
    const financialAccountId = parseNullableUuid(rawFinancialAccount(body), "financialAccountId");
    const active = readOptionalBoolean(body.active);
    assertYardAccountOnUpdate(current, active, financialAccountId);
    const updated = await this.repository.updateYard({
      tenantId: actor.tenantId,
      yardId: parseRequiredUuid(yardId, "yardId"),
      branchId,
      ...(branchId === undefined ? {} : { expectedBranchId: current.branchId }),
      yardGroupId,
      name: body.name === undefined ? undefined : parseOptionalName(body.name),
      address: body.address === undefined ? undefined : parseOptionalAddress(body.address),
      capacityHint: parseOptionalCapacityHint(body.capacity_hint ?? body.capacityHint),
      timezone: parseOptionalTimezone(body.timezone),
      active,
      termTemplate: parseYardTermTemplate(body.term_template !== undefined ? body.term_template : body.termTemplate),
      policeStationId: parseNullableUuid(body.police_station_id ?? body.policeStationId, "policeStationId"),
      financialAccountId,
      accountLink: accountLinkOf(actor, body, financialAccountId),
      document: parseNullableText(body.document, parseOptionalDocument),
      legalName: parseNullableText(body.legal_name ?? body.legalName, (value) => parseOptionalText(value, "legalName", 240)),
      tradeName: parseNullableText(body.trade_name ?? body.tradeName, (value) => parseOptionalText(value, "tradeName", 160)),
      cityIbgeCode: parseNullableText(body.city_ibge_code ?? body.cityIbgeCode, parseOptionalCityIbgeCode),
      street: parseNullableText(body.street, (value) => parseOptionalText(value, "street", 240)),
      addressNumber: parseNullableText(body.address_number ?? body.addressNumber, (value) => parseOptionalText(value, "addressNumber", 20)),
      addressComplement: parseNullableText(body.address_complement ?? body.addressComplement, (value) => parseOptionalText(value, "addressComplement", 240)),
      addressNeighborhood: parseNullableText(body.address_neighborhood ?? body.addressNeighborhood, (value) => parseOptionalText(value, "addressNeighborhood", 240)),
      addressCity: parseNullableText(body.address_city ?? body.addressCity, (value) => parseOptionalText(value, "addressCity", 240)),
      addressState: parseNullableText(body.address_state ?? body.addressState, parseOptionalUf),
      zipCode: parseNullableText(body.zip_code ?? body.zipCode, parseOptionalZipCode),
      phone: parseNullableText(body.phone, parseOptionalPhone),
      email: parseNullableText(body.email, parseOptionalEmail),
      managerName: parseNullableText(body.manager_name ?? body.managerName, (value) => parseOptionalText(value, "managerName", 160)),
      managerDocument: parseNullableText(body.manager_document ?? body.managerDocument, (value) => parseOptionalDocument(value, "managerDocument")),
      bankCode: parseNullableText(body.bank_code ?? body.bankCode, (value) => parseOptionalText(value, "bankCode", 20)),
      bankAgency: parseNullableText(body.bank_agency ?? body.bankAgency, (value) => parseOptionalText(value, "bankAgency", 20)),
      bankAgencyDigit: parseNullableText(body.bank_agency_digit ?? body.bankAgencyDigit, (value) => parseOptionalText(value, "bankAgencyDigit", 10)),
      bankAccount: parseNullableText(body.bank_account ?? body.bankAccount, (value) => parseOptionalText(value, "bankAccount", 30)),
      bankAccountDigit: parseNullableText(body.bank_account_digit ?? body.bankAccountDigit, (value) => parseOptionalText(value, "bankAccountDigit", 10)),
      bankAccountType: parseNullableText(body.bank_account_type ?? body.bankAccountType, parseOptionalBankAccountType),
      latitude: parseNullableNumber(body.latitude, parseOptionalLatitude),
      longitude: parseNullableNumber(body.longitude, parseOptionalLongitude),
      updatedBy: actor.userId,
    });
    if (!updated) {
      throw new YardError(404, "YARD_NOT_FOUND", "not_found", "Yard was not found.");
    }
    return updated;
  }

  async listAreas(actor: YardActorContext, yardId: string): Promise<readonly YardArea[]> {
    await this.get(actor, yardId);
    return this.repository.listAreasByYard({ tenantId: actor.tenantId, yardId: parseRequiredUuid(yardId, "yardId") });
  }

  async createArea(actor: YardActorContext, yardId: string, body: RawRecord): Promise<YardArea> {
    await this.get(actor, yardId);
    const parentId = parseOptionalUuid(body.parent_id ?? body.parentId, "parentId");
    if (parentId) {
      const parent = await this.repository.findAreaById(actor.tenantId, parentId);
      if (!parent || parent.yardId !== parseRequiredUuid(yardId, "yardId")) {
        throw new YardError(400, "YARD_INVALID", "invalid_parent", "parentId must reference an area of the same yard.");
      }
    }
    const yardIdParsed = parseRequiredUuid(yardId, "yardId");
    const name = parseName(body.name);
    // D-Ω5P-YARD-04 — guard app-level de nome único sob o MESMO parent, COBRINDO o topo (parent=NULL): o índice
    // parcial não pega NULLs (distintos no Postgres), então a unicidade do topo vive aqui — igual em ambos os paths.
    await this.assertAreaNameAvailable(actor, yardIdParsed, parentId, name);
    return this.repository.createArea({
      tenantId: actor.tenantId,
      yardId: yardIdParsed,
      parentId,
      kind: parseKind(body.kind),
      name,
      covered: readOptionalBoolean(body.covered),
      vehicleClass: parseVehicleClass(body.vehicle_class ?? body.vehicleClass),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async getArea(actor: YardActorContext, areaId: string): Promise<YardArea> {
    const area = await this.repository.findAreaById(actor.tenantId, parseRequiredUuid(areaId, "areaId"));
    if (!area) {
      throw new YardError(404, "YARD_AREA_NOT_FOUND", "not_found", "Yard area was not found.");
    }
    await this.get(actor, area.yardId);
    return area;
  }

  async updateArea(actor: YardActorContext, areaId: string, body: RawRecord): Promise<YardArea> {
    const current = await this.getArea(actor, areaId);
    const name = body.name === undefined ? undefined : parseOptionalName(body.name);
    if (name !== undefined && name !== current.name) {
      await this.assertAreaNameAvailable(actor, current.yardId, current.parentId, name, current.id);
    }
    const updated = await this.repository.updateArea({
      tenantId: actor.tenantId,
      areaId: parseRequiredUuid(areaId, "areaId"),
      name,
      covered: readOptionalBoolean(body.covered),
      vehicleClass: parseOptionalVehicleClass(body.vehicle_class ?? body.vehicleClass),
      updatedBy: actor.userId,
    });
    if (!updated) {
      throw new YardError(404, "YARD_AREA_NOT_FOUND", "not_found", "Yard area was not found.");
    }
    return updated;
  }

  // Guard de unicidade de nome sob o mesmo parent (inclui o topo parent=NULL). Compartilhado InMemory×Prisma
  // para paridade — o índice do banco só cobre parent NÃO-nulo (NULLs distintos no Postgres).
  private async assertAreaNameAvailable(
    actor: YardActorContext,
    yardId: string,
    parentId: string | undefined,
    name: string,
    exceptAreaId?: string,
  ): Promise<void> {
    const siblings = await this.repository.listAreasByYard({ tenantId: actor.tenantId, yardId });
    const clash = siblings.some(
      (area) => area.id !== exceptAreaId && (area.parentId ?? undefined) === (parentId ?? undefined) && area.name === name,
    );
    if (clash) {
      throw new YardError(409, "YARD_AREA_CONFLICT", "duplicate_area", "An area with this name already exists under the same parent.");
    }
  }

  async listSpots(actor: YardActorContext, areaId: string): Promise<readonly YardSpot[]> {
    await this.getArea(actor, areaId);
    return this.repository.listSpotsByArea({ tenantId: actor.tenantId, areaId: parseRequiredUuid(areaId, "areaId") });
  }

  async createSpot(actor: YardActorContext, areaId: string, body: RawRecord): Promise<YardSpot> {
    await this.getArea(actor, areaId);
    const vehicleClass = body.vehicle_class ?? body.vehicleClass;
    assertCreationRequirements("yardSpot", { area_id: areaId, vehicle_class: vehicleClass });
    if (typeof vehicleClass !== "string") {
      throw new YardError(400, "YARD_INVALID", "invalid_vehicle_class", "vehicleClass must be a string.");
    }
    return this.repository.createSpot({
      tenantId: actor.tenantId,
      areaId: parseRequiredUuid(areaId, "areaId"),
      code: parseCode(body.code),
      covered: readOptionalBoolean(body.covered),
      vehicleClass: parseVehicleClass(vehicleClass),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async getSpot(actor: YardActorContext, spotId: string): Promise<YardSpot> {
    const spot = await this.repository.findSpotById(actor.tenantId, parseRequiredUuid(spotId, "spotId"));
    if (!spot) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Yard spot was not found.");
    }
    await this.getArea(actor, spot.areaId);
    return spot;
  }

  async updateSpot(actor: YardActorContext, spotId: string, body: RawRecord): Promise<YardSpot> {
    await this.getSpot(actor, spotId);
    const updated = await this.repository.updateSpot({
      tenantId: actor.tenantId,
      spotId: parseRequiredUuid(spotId, "spotId"),
      code: body.code === undefined ? undefined : parseOptionalCode(body.code),
      covered: readOptionalBoolean(body.covered),
      vehicleClass: parseOptionalVehicleClass(body.vehicle_class ?? body.vehicleClass),
      status: parseOperationalStatus(body.status),
      updatedBy: actor.userId,
    });
    if (!updated) {
      throw new YardError(404, "YARD_SPOT_NOT_FOUND", "not_found", "Yard spot was not found.");
    }
    return updated;
  }

  async getOccupancy(actor: YardActorContext, yardId: string): Promise<readonly YardSpot[]> {
    await this.get(actor, yardId);
    return this.repository.listSpotsByYard({ tenantId: actor.tenantId, yardId: parseRequiredUuid(yardId, "yardId") });
  }

  // B-PATIO-FILIAL-OBRIGATORIA — ordem: obrigatoriedade → formato → escopo (404) → existência na organização (422)
  // → tipo → situação. O escopo vem antes da existência para o ator restrito não descobrir filial alheia pelo código.
  // `current` (filial atual, na edição) dispensa tipo e situação: filial que ficou inativa não trava a edição (P-1).
  private async requireFilial(actor: YardActorContext, scope: EffectiveUserAccessScope, raw: unknown, current?: Pick<Yard, "branchId">): Promise<string> {
    if (raw === undefined || raw === null || raw === "") throw branchRequired();
    const branchId = parseRequiredUuid(raw, "branchId");
    if (!scope.organizationWide && !scope.branchIds.has(branchId)) throw yardNotFound();
    if (current && branchId !== current.branchId && !canAccessScopedResource(scope, { branchId: current.branchId })) {
      throw yardNotFound();
    }
    if (branchId === current?.branchId) return branchId;
    const branch = await this.repository.findBranchForYard(actor.tenantId, branchId);
    if (!branch) throw invalidBranchReference();
    if (branch.kind !== "FILIAL") throw branchNotFilial();
    if (branch.status !== "active") throw branchInactive();
    return branchId;
  }

  // B-CADASTROS-COMPLETOS (F3) — grupo na criação do pátio: obrigatório, ativo e da própria organização,
  // uniforme (não diz qual dos três falhou). Em memória, sem resolver, a trava não existe (espelho da F7).
  // Quem não vê a empresa inteira só usa grupo dos pátios que alcança (o mesmo conjunto que o GET lhe mostra).
  private async requireYardGroup(actor: YardActorContext, scope: EffectiveUserAccessScope, raw: unknown): Promise<string | undefined> {
    if (!this.resolveYardGroup) return undefined;
    if (raw === undefined || raw === null || raw === "") throw yardGroupRequired();
    const groupId = parseRequiredUuid(raw, "yardGroupId");
    const reach = scope.organizationWide ? undefined : yardGroupReachOf(scope);
    if (!(await this.resolveYardGroup(actor.tenantId, groupId, reach))) throw yardGroupNotAvailable();
    return groupId;
  }

  // B-CADASTROS-COMPLETOS (F3) — mover pátio de grupo: o grupo nunca sai (null → 422) e a troca exige empresa
  // inteira (régua da filial, decisoes-dono.md:2623). Grupo de outra organização/inexistente/inativo → 422 uniforme.
  private async requireYardGroupChange(
    actor: YardActorContext,
    scope: EffectiveUserAccessScope,
    raw: unknown,
    current?: string,
  ): Promise<string | undefined> {
    if (!this.resolveYardGroup) return undefined;
    if (raw === undefined || raw === null || raw === "") throw yardGroupRequired();
    const groupId = parseRequiredUuid(raw, "yardGroupId");
    // Não regrave o mesmo grupo: assim uma troca concorrente não vira uma mudança sem conferência de alcance.
    if (groupId === current) return undefined;
    if (!scope.organizationWide) throw yardGroupScopeForbidden();
    if (!(await this.resolveYardGroup(actor.tenantId, groupId))) throw yardGroupNotAvailable();
    return groupId;
  }

  private resolveReadScope(actor: YardActorContext): Promise<EffectiveUserAccessScope> {
    return this.readEffectiveReach?.(actor.userId, actor.tenantId) ?? this.resolveScope(actor);
  }

  private async resolveScope(actor: YardActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) return resolveUserAccessScopeForLegacyRuntime();
    return resolveActorAccessScope(this.accessScopes, actor);
  }
}

function hasOwnBranch(body: RawRecord): boolean {
  return Object.prototype.hasOwnProperty.call(body, "branch_id") || Object.prototype.hasOwnProperty.call(body, "branchId");
}

function hasOwnYardGroup(body: RawRecord): boolean {
  return Object.prototype.hasOwnProperty.call(body, "yard_group_id") || Object.prototype.hasOwnProperty.call(body, "yardGroupId");
}

// B-GRV-PATIO-CONTA-ALHEIA — `null` em qualquer das duas grafias RETIRA a conta. Com `??`, o `null` em
// `financial_account_id` caía na outra grafia e virava "não mexer": a retirada respondia 200 sem retirar.
function rawFinancialAccount(body: RawRecord): unknown {
  return body.financial_account_id !== undefined ? body.financial_account_id : body.financialAccountId;
}

function accountLinkOf(actor: YardActorContext, body: RawRecord, accountId: string | null | undefined): YardAccountLink | undefined {
  if (accountId === undefined) return undefined;
  return {
    actorUserId: actor.userId,
    confirmShared: readOptionalBoolean(body.confirm_shared_account ?? body.confirmSharedAccount) === true,
  };
}

function yardNotFound(): YardError {
  return new YardError(404, "YARD_NOT_FOUND", "not_found", "Yard was not found.");
}

function branchRequired(): YardError {
  return new YardError(422, "YARD_BRANCH_REQUIRED", "branch_required", "The yard branch is required.");
}

// Mesmo corpo para filial inexistente e para filial de outra organização (não vaza existência entre organizações).
function invalidBranchReference(): YardError {
  return new YardError(422, "YARD_BRANCH_INVALID", "invalid_branch_reference", "The referenced branch does not exist for this tenant.");
}

function branchNotFilial(): YardError {
  return new YardError(422, "YARD_BRANCH_INVALID", "branch_not_filial", "The yard branch must be of kind FILIAL.");
}

function branchInactive(): YardError {
  return new YardError(422, "YARD_BRANCH_INVALID", "branch_inactive", "The yard branch is inactive.");
}

// M-05 — âncora de mutação (1 ocorrência de `yard_group_required`).
function yardGroupRequired(): YardError {
  return new YardError(422, "YARD_GROUP_REQUIRED", "yard_group_required", "The yard group is required.");
}

function yardGroupNotAvailable(): YardError {
  return new YardError(422, "YARD_GROUP_NOT_AVAILABLE", "yard_group_not_available", "The yard group is not available.");
}

function yardGroupScopeForbidden(): YardError {
  return new YardError(403, "YARD_GROUP_SCOPE_FORBIDDEN", "org_wide_required", "Moving a yard between groups requires organization-wide access.");
}

function resolveUserAccessScopeForLegacyRuntime(): EffectiveUserAccessScope {
  return {
    organizationWide: true,
    branchIds: new Set(),
    yardIds: new Set(),
    teamIds: new Set(),
    authorityIds: new Set(),
  };
}

// B-LEG-M01-10 — PATCH com null explícito (ou texto vazio) LIMPA o campo; undefined mantém. Tipo errado NÃO limpa:
// o parser lança 400 invalid_type antes de chegar aqui (achado 2 da 2ª revisão do PR #666).
function parseNullableText<T>(value: unknown, parse: (value: unknown) => T | undefined): T | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parse(value) ?? null;
}

function parseNullableNumber(value: unknown, parse: (value: unknown) => number | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parse(value) ?? null;
}

// I1 — ocupação transacional. SERVIÇO ÚNICO (sem rota HTTP em PR-01; wire ao processo real = PR-06). Os métodos
// são exercitados por teste com processIds sintéticos.
export class OccupancyService {
  constructor(private readonly repository: YardRepository) {}

  async allocate(actor: YardActorContext, input: { spotId: string; processId: string }): Promise<YardSpot> {
    return this.repository.allocate({
      tenantId: actor.tenantId,
      actorId: actor.userId,
      spotId: parseRequiredUuid(input.spotId, "spotId"),
      processId: parseRequiredUuid(input.processId, "processId"),
    });
  }

  async vacate(actor: YardActorContext, input: { spotId: string }): Promise<YardSpot> {
    return this.repository.vacate({
      tenantId: actor.tenantId,
      actorId: actor.userId,
      spotId: parseRequiredUuid(input.spotId, "spotId"),
      expectedProcessId: undefined,
    });
  }

  async move(actor: YardActorContext, input: { fromSpotId: string; toSpotId: string }): Promise<YardSpot> {
    return this.repository.move({
      tenantId: actor.tenantId,
      actorId: actor.userId,
      fromSpotId: parseRequiredUuid(input.fromSpotId, "fromSpotId"),
      toSpotId: parseRequiredUuid(input.toSpotId, "toSpotId"),
      expectedProcessId: undefined,
    });
  }
}

const memoryRepository = new InMemoryYardRepository();
let defaultYardServicePromise: Promise<YardService> | undefined;
let defaultOccupancyServicePromise: Promise<OccupancyService> | undefined;

export function createMemoryYardService(): YardService {
  return new YardService(memoryRepository);
}

export function createMemoryOccupancyService(): OccupancyService {
  return new OccupancyService(memoryRepository);
}

/** Existência do pátio na organização, no repositório em memória (usado pela planilha de custos em memória). */
export async function memoryYardExists(tenantId: string, yardId: string): Promise<boolean> {
  return Boolean(await memoryRepository.findYardById(tenantId, yardId));
}

export function getMemoryYardRepositoryForTests(): InMemoryYardRepository {
  return memoryRepository;
}

export async function createDefaultYardService(): Promise<YardService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryYardService();
  }
  defaultYardServicePromise ??= createPrismaYardService();
  return defaultYardServicePromise;
}

export async function createDefaultOccupancyService(): Promise<OccupancyService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryOccupancyService();
  }
  defaultOccupancyServicePromise ??= createPrismaOccupancyService();
  return defaultOccupancyServicePromise;
}

export function resetYardRuntimeForTests(): void {
  memoryRepository.reset();
  defaultYardServicePromise = undefined;
  defaultOccupancyServicePromise = undefined;
}

async function createPrismaYardService(): Promise<YardService> {
  const [{ createPrismaYardRepository }, { createPrismaYardGroupResolver }] = await Promise.all([
    import("./yard-prisma.repository.js"),
    import("./yard-group-prisma.repository.js"),
  ]);
  const [{ prisma }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  const accessScopes = new RlsUserAccessScopeRepository(prisma);
  return new YardService(
    await createPrismaYardRepository(),
    accessScopes,
    await createPrismaYardGroupResolver(),
    (userId, tenantId) => accessScopes.readEffectiveReachForTenant(userId, tenantId),
  );
}

async function createPrismaOccupancyService(): Promise<OccupancyService> {
  const { createPrismaYardRepository } = await import("./yard-prisma.repository.js");
  return new OccupancyService(await createPrismaYardRepository());
}

// B-LEG-IMPRESSOS-F2d — ausente não muda (na criação, vale o termo comum); fora da lista → 422 e nada é gravado.
function parseYardTermTemplate(value: unknown): TermTemplate | undefined {
  if (value === undefined || TERM_TEMPLATES.includes(value as TermTemplate)) return value as TermTemplate | undefined;
  throw new YardError(422, "YARD_INVALID", "invalid_term_template", "Escolha um modelo do termo de liberação da lista.");
}
