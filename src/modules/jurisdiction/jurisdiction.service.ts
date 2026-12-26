import type { PrismaClient } from "@prisma/client";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";

import { env } from "../../config/env.js";
import {
  canAccessScopedResource,
  resolveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import type { ProcessRegime } from "../impound/impound.types.js";
import { createPrismaJurisdictionRepository } from "./jurisdiction-prisma.repository.js";
import { resolveDefaults, type ResolvedDefaults } from "./jurisdiction.defaults.js";
import { InMemoryJurisdictionRepository, type JurisdictionRepository, type ProfileUpdateResult } from "./jurisdiction.repository.js";
import type {
  JurisdictionActorContext,
  JurisdictionProfile,
  ListJurisdictionProfileResult,
  ProfileScope,
} from "./jurisdiction.types.js";
import { JurisdictionError } from "./jurisdiction.types.js";
import {
  assertDailyDateRules,
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalDailyCap,
  parseOptionalDailyModel,
  parseOptionalName,
  parseOptionalNotes,
  parseOptionalPositiveDeadline,
  parseOptionalReleaseRequirements,
  parseOptionalScope,
  parseOptionalSearch,
  parseReleaseRequirements,
  parseRequiredUuid,
  parseScope,
  readOptionalBoolean,
} from "./jurisdiction.validators.js";

type RawRecord = Record<string, unknown>;

export type PortalJurisdictionPlan = {
  readonly ownerNotifDays: number;
  readonly noticeEdictDay: number;
  readonly auctionEligibleDay: number;
  readonly requirements: ReadonlyArray<{ readonly label: string; readonly required: boolean }>;
};

export function portalPlanFromRegime(regime: ProcessRegime): PortalJurisdictionPlan {
  return {
    ownerNotifDays: regime.ownerNotifDays,
    noticeEdictDay: regime.noticeEdictDay,
    auctionEligibleDay: regime.auctionEligibleDay,
    requirements: regime.releaseRequirements.map((requirement) => ({
      label: requirement.label,
      required: requirement.required,
    })),
  };
}

function orgScopeForbidden(): JurisdictionError {
  return new JurisdictionError(403, "FORBIDDEN", "org_scope_forbidden", "Only an organization-wide actor may create or change jurisdiction profiles.");
}

function parseApplication(allValue: unknown, yardsValue: unknown): { appliesToAllYards: boolean; yardIds: string[] } {
  const appliesToAllYards = readOptionalBoolean(allValue) === true;
  const invalid = () => new JurisdictionError(422, "JURISDICTION_INVALID", "jurisdiction_scope_required", "Selecione os pátios de aplicação ou marque todos os pátios.");
  if (yardsValue !== undefined && !Array.isArray(yardsValue)) throw invalid();
  const yardIds = [...new Set((Array.isArray(yardsValue) ? yardsValue : []).map((id) => parseRequiredUuid(id, "yardIds")))];
  if (!appliesToAllYards && yardIds.length === 0) throw invalid();
  return { appliesToAllYards, yardIds: appliesToAllYards ? [] : yardIds };
}

// Escrita exige alcance ORGANIZATION antes do parse e da busca. A leitura autenticada exige alcance efetivo
// aos pátios de aplicação; o portal do proprietário usa sua própria porta sem ator.
export class JurisdictionService {
  constructor(
    private readonly repository: JurisdictionRepository,
    private readonly accessScopes?: UserAccessScopeReader,
  ) {}

  async list(actor: JurisdictionActorContext, query: RawRecord): Promise<ListJurisdictionProfileResult> {
    const reach = await this.resolveReadScope(actor);
    const result = await this.repository.listProfiles({
      tenantId: actor.tenantId,
      accessibleYardIds: reach.organizationWide ? undefined : [...reach.yardIds],
      scope: parseOptionalScope(query.scope),
      active: readOptionalBoolean(query.active),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    });
    return { ...result, items: result.items.map((profile) => visibleApplication(profile, reach)) }; // segrecorte:F10d:read predicate
  }

  async create(actor: JurisdictionActorContext, body: RawRecord): Promise<JurisdictionProfile> {
    if (!canAccessScopedResource(await this.resolveWriteScope(actor), {})) throw orgScopeForbidden(); // segrecorte:F10d:create predicate
    // Scope resolve os defaults federais que preenchem os campos omitidos (resolveDefaults, foundation I4/I6).
    const scope = parseScope(body.scope);
    const application = parseApplication(body.applies_to_all_yards ?? body.appliesToAllYards, body.yard_ids ?? body.yardIds);
    assertCreationRequirements("jurisdictionProfile", { aplicacao: application.appliesToAllYards ? true : application.yardIds });
    const defaults = resolveDefaults(scope);
    // B-LEG-M03-03a (R-6) — as regras de data valem só com DATE_BASED e nunca as duas juntas (422).
    const dailyModel = parseOptionalDailyModel(body.daily_model ?? body.dailyModel) ?? defaults.dailyModel;
    const dailyDateMidnightRule = readOptionalBoolean(body.daily_date_midnight_rule ?? body.dailyDateMidnightRule) ?? false;
    const dailyDateOvernightRule = readOptionalBoolean(body.daily_date_overnight_rule ?? body.dailyDateOvernightRule) ?? false;
    assertDailyDateRules(dailyModel, dailyDateMidnightRule, dailyDateOvernightRule);
    return this.repository.createProfile({
      ...application,
      tenantId: actor.tenantId,
      name: parseName(body.name),
      scope,
      ownerNotifDays: parseOptionalPositiveDeadline(body.owner_notif_days ?? body.ownerNotifDays, "ownerNotifDays") ?? defaults.ownerNotifDays,
      noticeEdictDay: parseOptionalPositiveDeadline(body.notice_edict_day ?? body.noticeEdictDay, "noticeEdictDay") ?? defaults.noticeEdictDay,
      auctionEligibleDay: parseOptionalPositiveDeadline(body.auction_eligible_day ?? body.auctionEligibleDay, "auctionEligibleDay") ?? defaults.auctionEligibleDay,
      auctionEdictBusinessDays:
        parseOptionalPositiveDeadline(body.auction_edict_business_days ?? body.auctionEdictBusinessDays, "auctionEdictBusinessDays") ?? defaults.auctionEdictBusinessDays,
      dailyModel,
      dailyCap: parseOptionalDailyCap(body.daily_cap ?? body.dailyCap) ?? defaults.dailyCap,
      dailyDateMidnightRule,
      dailyDateOvernightRule,
      entryCompositionRequired: readOptionalBoolean(body.entry_composition_required ?? body.entryCompositionRequired) ?? false,
      releaseRequirements: parseReleaseRequirements(body.release_requirements ?? body.releaseRequirements),
      notes: parseOptionalNotes(body.notes) ?? undefined,
      active: readOptionalBoolean(body.active) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async get(actor: JurisdictionActorContext, profileId: string): Promise<JurisdictionProfile> {
    const profile = await this.repository.findProfileById(actor.tenantId, parseRequiredUuid(profileId, "profileId"));
    const reach = await this.resolveReadScope(actor);
    if (!profile || (!reach.organizationWide && (reach.yardIds.size === 0 || (!profile.appliesToAllYards && !profile.yardIds.some((yard) => reach.yardIds.has(yard)))))) {
      throw new JurisdictionError(404, "JURISDICTION_NOT_FOUND", "not_found", "Jurisdiction profile was not found.");
    }
    return visibleApplication(profile, reach);
  }

  async update(actor: JurisdictionActorContext, profileId: string, body: RawRecord): Promise<JurisdictionProfile> {
    return (await this.updateWithChanges(actor, profileId, body)).profile;
  }

  // B-O6R-12 (P-AUDIT) — a mesma edição, devolvendo também o que mudou (lido sob trava na mesma transação), para a
  // auditoria do PATCH registrar campo a campo.
  async updateWithChanges(actor: JurisdictionActorContext, profileId: string, body: RawRecord): Promise<ProfileUpdateResult> {
    if (!canAccessScopedResource(await this.resolveWriteScope(actor), {})) throw orgScopeForbidden(); // segrecorte:F10d:update predicate
    const current = await this.get(actor, profileId);
    const hasApplication = body.applies_to_all_yards !== undefined || body.appliesToAllYards !== undefined || body.yard_ids !== undefined || body.yardIds !== undefined;
    const application = hasApplication ? parseApplication(
      body.applies_to_all_yards ?? body.appliesToAllYards ?? current.appliesToAllYards,
      body.yard_ids ?? body.yardIds ?? current.yardIds,
    ) : undefined;
    // B-LEG-M03-03a (R-6) — valida a combinação RESULTANTE (entrada explícita ?? valor atual): as regras de
    // data só com DATE_BASED e nunca as duas juntas. Trocar o modelo sem desligar a regra também cai aqui.
    const nextDailyModel = parseOptionalDailyModel(body.daily_model ?? body.dailyModel);
    const nextMidnightRule = readOptionalBoolean(body.daily_date_midnight_rule ?? body.dailyDateMidnightRule);
    const nextOvernightRule = readOptionalBoolean(body.daily_date_overnight_rule ?? body.dailyDateOvernightRule);
    assertDailyDateRules(
      nextDailyModel ?? current.dailyModel,
      nextMidnightRule ?? current.dailyDateMidnightRule,
      nextOvernightRule ?? current.dailyDateOvernightRule,
    );
    const updated = await this.repository.updateProfile({
      ...application,
      tenantId: actor.tenantId,
      profileId: parseRequiredUuid(profileId, "profileId"),
      name: body.name === undefined ? undefined : parseOptionalName(body.name),
      scope: parseOptionalScope(body.scope),
      ownerNotifDays: parseOptionalPositiveDeadline(body.owner_notif_days ?? body.ownerNotifDays, "ownerNotifDays"),
      noticeEdictDay: parseOptionalPositiveDeadline(body.notice_edict_day ?? body.noticeEdictDay, "noticeEdictDay"),
      auctionEligibleDay: parseOptionalPositiveDeadline(body.auction_eligible_day ?? body.auctionEligibleDay, "auctionEligibleDay"),
      auctionEdictBusinessDays: parseOptionalPositiveDeadline(body.auction_edict_business_days ?? body.auctionEdictBusinessDays, "auctionEdictBusinessDays"),
      dailyModel: nextDailyModel,
      dailyCap: parseOptionalDailyCap(body.daily_cap ?? body.dailyCap),
      dailyDateMidnightRule: nextMidnightRule,
      dailyDateOvernightRule: nextOvernightRule,
      entryCompositionRequired: readOptionalBoolean(body.entry_composition_required ?? body.entryCompositionRequired),
      releaseRequirements: parseOptionalReleaseRequirements(body.release_requirements ?? body.releaseRequirements),
      notes: parseOptionalNotes(body.notes),
      active: readOptionalBoolean(body.active),
      updatedBy: actor.userId,
    });
    if (!updated) {
      throw new JurisdictionError(404, "JURISDICTION_NOT_FOUND", "not_found", "Jurisdiction profile was not found.");
    }
    return updated;
  }

  // Ω5P PR-17 — READ-PORT do owner-portal (dossiê): os prazos legais (offsets em dias a partir do t0) + o checklist
  // de exigências para liberação. §2.8/RN-POR-02: expõe SÓ ownerNotifDays/noticeEdictDay/auctionEligibleDay (para
  // o portal derivar as DATAS a partir do enteredAt) e os requisitos {label, required} — NUNCA o `code` interno, o
  // `satisfied` (estado interno do checklist) nem qualquer id/scope/tarifa. undefined = perfil inexistente no tenant.
  async getPortalProfile(
    tenantId: string,
    profileId: string,
  ): Promise<PortalJurisdictionPlan | undefined> {
    const profile = await this.repository.findProfileById(tenantId, profileId);
    if (!profile) return undefined;
    return {
      ownerNotifDays: profile.ownerNotifDays,
      noticeEdictDay: profile.noticeEdictDay,
      auctionEligibleDay: profile.auctionEligibleDay,
      requirements: profile.releaseRequirements.map((requirement) => ({
        label: requirement.label,
        required: requirement.required,
      })),
    };
  }

  // GET /jurisdiction-defaults?scope= — exercita resolveDefaults por HTTP (foundation do form da UI/PR-04). Não
  // toca o repositório; valida o scope e devolve os defaults federais daquela natureza.
  defaults(query: RawRecord): { readonly scope: ProfileScope; readonly defaults: ResolvedDefaults } {
    const scope = parseScope(query.scope);
    return { scope, defaults: resolveDefaults(scope) };
  }

  private async resolveWriteScope(actor: JurisdictionActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) {
      throw new JurisdictionError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
    return resolveActorAccessScope(this.accessScopes, actor);
  }

  private async resolveReadScope(actor: JurisdictionActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) throw new JurisdictionError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    const reader = this.accessScopes as UserAccessScopeReader & { readEffectiveReachForTenant?: (userId: string, tenantId: string) => Promise<EffectiveUserAccessScope> };
    return reader.readEffectiveReachForTenant
      ? reader.readEffectiveReachForTenant(actor.userId, actor.tenantId)
      : resolveActorAccessScope(reader, actor);
  }
}

function visibleApplication(profile: JurisdictionProfile, reach: EffectiveUserAccessScope): JurisdictionProfile {
  return reach.organizationWide ? profile : { ...profile, yardIds: profile.yardIds.filter((yard) => reach.yardIds.has(yard)) };
}

export function buildPrismaJurisdictionService(client: PrismaClient): JurisdictionService {
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F10d wire
  return new JurisdictionService(createPrismaJurisdictionRepository(client), scopeReader);
}

// O runtime em memória não persiste concessões: o alcance de organização é declarado aqui, nunca deduzido da falta de leitor.
const memoryOrganizationScopeReader: UserAccessScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
};

const memoryRepository = new InMemoryJurisdictionRepository();
let defaultJurisdictionServicePromise: Promise<JurisdictionService> | undefined;

export function createMemoryJurisdictionService(): JurisdictionService {
  return new JurisdictionService(memoryRepository, memoryOrganizationScopeReader);
}

export function getMemoryJurisdictionRepositoryForTests(): InMemoryJurisdictionRepository {
  return memoryRepository;
}

export async function createDefaultJurisdictionService(): Promise<JurisdictionService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryJurisdictionService();
  }
  defaultJurisdictionServicePromise ??= createPrismaJurisdictionService();
  return defaultJurisdictionServicePromise;
}

export function resetJurisdictionRuntimeForTests(): void {
  memoryRepository.reset();
  defaultJurisdictionServicePromise = undefined;
}

async function createPrismaJurisdictionService(): Promise<JurisdictionService> {
  const { prisma } = await import("../../database/prisma.js");
  return buildPrismaJurisdictionService(prisma);
}
