import { randomUUID } from "node:crypto";
import { loadMemoryDailyPricing, type DailyPricing } from "../tariffs/daily-coverage.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../service-catalog/service-catalog.service.js";
import type { ProfileUsingDailyService } from "../service-catalog/service-catalog.types.js";

import type {
  CreateJurisdictionProfileInput,
  JurisdictionProfile,
  ListJurisdictionProfileInput,
  ListJurisdictionProfileResult,
  UpdateJurisdictionProfileInput,
} from "./jurisdiction.types.js";
import { JurisdictionError } from "./jurisdiction.types.js";
import { computeProfileChanges, type ProfileChanges } from "./jurisdiction.audit.js";

export type ProfileUpdateResult = ProfileChanges & { readonly profile: JurisdictionProfile };

export type DecideDailyLink = (
  load: () => Promise<DailyPricing>,
  current?: JurisdictionProfile,
) => Promise<{ readonly serviceId?: string }>;

export type PrepareProfileUpdate = (
  current: JurisdictionProfile,
  load: () => Promise<DailyPricing>,
) => Promise<{ readonly input: UpdateJurisdictionProfileInput; readonly serviceId?: string }>;

export interface JurisdictionRepository {
  dailyPricing(tenantId: string): Promise<DailyPricing>;
  createProfile(input: CreateJurisdictionProfileInput, decide?: DecideDailyLink): Promise<JurisdictionProfile>;
  listProfiles(input: ListJurisdictionProfileInput): Promise<ListJurisdictionProfileResult>;
  findProfileById(tenantId: string, profileId: string): Promise<JurisdictionProfile | undefined>;
  updateProfile(input: UpdateJurisdictionProfileInput, prepare?: PrepareProfileUpdate): Promise<ProfileUpdateResult | undefined>;

  reset?(): void;
}

export class InMemoryJurisdictionRepository implements JurisdictionRepository {
  private readonly profiles = new Map<string, JurisdictionProfile>();

  dailyPricing(tenantId: string): Promise<DailyPricing> {
    return loadMemoryDailyPricing(tenantId);
  }

  profilesUsingDaily(tenantId: string, serviceId: string): ProfileUsingDailyService[] {
    return [...this.profiles.values()]
      .filter((profile) => profile.tenantId === tenantId && profile.dailyServiceCatalogId === serviceId)
      .map(({ name, active, appliesToAllYards, yardIds }) => ({ name, active, appliesToAllYards, yardIds }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async createProfile(input: CreateJurisdictionProfileInput, decide?: DecideDailyLink): Promise<JurisdictionProfile> {
    return getMemoryServiceCatalogRepositoryForTests().withTenantLock(input.tenantId, () => this.createLocked(input, decide));
  }

  private async createLocked(input: CreateJurisdictionProfileInput, decide?: DecideDailyLink): Promise<JurisdictionProfile> {
    // Chave natural (D-Ω5P-JUR-01): nome único por tenant. Guard app-level espelha o índice do Postgres.
    if (this.hasName(input.tenantId, input.name)) {
      throw new JurisdictionError(409, "JURISDICTION_CONFLICT", "duplicate_name", "A jurisdiction profile with this name already exists.");
    }
    const link = await decide?.(() => this.dailyPricing(input.tenantId)) ?? {};
    const now = new Date();
    const profile: JurisdictionProfile = {
      appliesToAllYards: input.appliesToAllYards ?? true,
      yardIds: input.yardIds ?? [],
      id: randomUUID(),
      dailyServiceCatalogId: link.serviceId,
      tenantId: input.tenantId,
      name: input.name,
      scope: input.scope,
      ownerNotifDays: input.ownerNotifDays,
      noticeEdictDay: input.noticeEdictDay,
      auctionEligibleDay: input.auctionEligibleDay,
      auctionEdictBusinessDays: input.auctionEdictBusinessDays,
      dailyModel: input.dailyModel,
      dailyCap: input.dailyCap,
      dailyDateMidnightRule: input.dailyDateMidnightRule ?? false,
      dailyDateOvernightRule: input.dailyDateOvernightRule ?? false,
      entryCompositionRequired: input.entryCompositionRequired ?? false,
      releaseRequirements: input.releaseRequirements,
      notes: input.notes,
      active: input.active ?? true,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.profiles.set(profile.id, profile);
    return profile;
  }

  async listProfiles(input: ListJurisdictionProfileInput): Promise<ListJurisdictionProfileResult> {
    const filtered = [...this.profiles.values()]
      .filter((profile) => profile.tenantId === input.tenantId)
      .filter((profile) => input.accessibleYardIds === undefined || (input.accessibleYardIds.length > 0 && (profile.appliesToAllYards || profile.yardIds.some((id) => input.accessibleYardIds!.includes(id)))))
      .filter((profile) => input.scope === undefined || profile.scope === input.scope)
      .filter((profile) => input.active === undefined || profile.active === input.active)
      .filter((profile) => matchesSearch(profile, input.search))
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findProfileById(tenantId: string, profileId: string): Promise<JurisdictionProfile | undefined> {
    const profile = this.profiles.get(profileId);
    return profile?.tenantId === tenantId ? profile : undefined;
  }

  async updateProfile(input: UpdateJurisdictionProfileInput, prepare?: PrepareProfileUpdate): Promise<ProfileUpdateResult | undefined> {
    return getMemoryServiceCatalogRepositoryForTests().withTenantLock(input.tenantId, () => this.updateLocked(input, prepare));
  }

  private async updateLocked(target: UpdateJurisdictionProfileInput, prepare?: PrepareProfileUpdate): Promise<ProfileUpdateResult | undefined> {
    const current = await this.findProfileById(target.tenantId, target.profileId);
    if (!current) return undefined;
    const prepared = await prepare?.(current, () => this.dailyPricing(target.tenantId));
    const input = prepared?.input ?? target;

    if (input.name !== undefined && input.name !== current.name) {
      if (this.hasName(current.tenantId, input.name)) {
        throw new JurisdictionError(409, "JURISDICTION_CONFLICT", "duplicate_name", "A jurisdiction profile with this name already exists.");
      }
    }

    const updated: JurisdictionProfile = {
      ...current,
      dailyServiceCatalogId: prepared?.serviceId ?? current.dailyServiceCatalogId,
      appliesToAllYards: input.appliesToAllYards ?? current.appliesToAllYards,
      yardIds: input.yardIds ?? current.yardIds,
      name: input.name ?? current.name,
      scope: input.scope ?? current.scope,
      ownerNotifDays: input.ownerNotifDays ?? current.ownerNotifDays,
      noticeEdictDay: input.noticeEdictDay ?? current.noticeEdictDay,
      auctionEligibleDay: input.auctionEligibleDay ?? current.auctionEligibleDay,
      auctionEdictBusinessDays: input.auctionEdictBusinessDays ?? current.auctionEdictBusinessDays,
      dailyModel: input.dailyModel ?? current.dailyModel,
      dailyCap: input.dailyCap ?? current.dailyCap,
      dailyDateMidnightRule: input.dailyDateMidnightRule ?? current.dailyDateMidnightRule,
      dailyDateOvernightRule: input.dailyDateOvernightRule ?? current.dailyDateOvernightRule,
      entryCompositionRequired: input.entryCompositionRequired ?? current.entryCompositionRequired,
      releaseRequirements: input.releaseRequirements ?? current.releaseRequirements,
      notes: input.notes === undefined ? current.notes : input.notes ?? undefined,
      active: input.active ?? current.active,
      updatedBy: input.updatedBy ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.profiles.set(updated.id, updated);
    return { profile: updated, ...computeProfileChanges(current, updated) };
  }

  reset(): void {
    this.profiles.clear();
  }

  private hasName(tenantId: string, name: string): boolean {
    return [...this.profiles.values()].some(
      (profile) => profile.tenantId === tenantId && profile.name === name,
    );
  }
}

function matchesSearch(profile: JurisdictionProfile, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [profile.name, profile.notes ?? ""].some((value) => value.toLowerCase().includes(normalized));
}
