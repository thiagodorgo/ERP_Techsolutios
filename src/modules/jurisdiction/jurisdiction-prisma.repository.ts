import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { acquirePricingLock } from "../price-tables/pricing-lock.js";
import { loadDailyPricing, type DailyPricing } from "../tariffs/daily-coverage.js";
import type { DecideDailyLink, JurisdictionRepository, PrepareProfileUpdate } from "./jurisdiction.repository.js";
import type {
  CreateJurisdictionProfileInput,
  DailyCap,
  DailyModel,
  JurisdictionProfile,
  ListJurisdictionProfileInput,
  ListJurisdictionProfileResult,
  ProfileScope,
  ReleaseRequirement,
  UpdateJurisdictionProfileInput,
} from "./jurisdiction.types.js";
import { JurisdictionError } from "./jurisdiction.types.js";
import { computeProfileChanges } from "./jurisdiction.audit.js";
import type { ProfileUpdateResult } from "./jurisdiction.repository.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export class PrismaJurisdictionRepository implements JurisdictionRepository {
  constructor(private readonly client: PrismaExecutor) {}

  dailyPricing(tenantId: string): Promise<DailyPricing> {
    return loadDailyPricing(this.client, tenantId);
  }

  private async lockDailyServices(tenantId: string): Promise<void> {
    await acquirePricingLock(this.client, tenantId, "shared");
    // A trava compartilhada de preço impede uma nova tarifa elegível durante a decisão.
    await this.client.$queryRaw`
      SELECT id FROM service_catalog
      WHERE tenant_id = ${tenantId}::uuid
      ORDER BY id FOR SHARE
    `;
  }

  async createProfile(input: CreateJurisdictionProfileInput, decide?: DecideDailyLink): Promise<JurisdictionProfile> {
    try {
      if (decide) await this.lockDailyServices(input.tenantId);
      const link = await decide?.(() => this.dailyPricing(input.tenantId)) ?? {};
      const created = await this.client.jurisdictionProfile.create({
        data: {
          tenant_id: input.tenantId,
          daily_service_catalog_id: link.serviceId, // vínculo na criação
          name: input.name,
          scope: input.scope,
          owner_notif_days: input.ownerNotifDays,
          notice_edict_day: input.noticeEdictDay,
          auction_eligible_day: input.auctionEligibleDay,
          auction_edict_business_days: input.auctionEdictBusinessDays,
          daily_model: input.dailyModel,
          daily_cap: input.dailyCap,
          daily_date_midnight_rule: input.dailyDateMidnightRule ?? false,
          daily_date_overnight_rule: input.dailyDateOvernightRule ?? false,
          entry_composition_required: input.entryCompositionRequired ?? false,
          release_requirements: input.releaseRequirements as unknown as Prisma.InputJsonValue,
          notes: input.notes ?? null,
          active: input.active ?? true,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
      await this.writeApplication(input.tenantId, created.id, input.appliesToAllYards ?? true, input.yardIds ?? []);
      return this.withApplication(mapProfile(created));
    } catch (error) {
      throw translateJurisdictionError(error);
    }
  }

  async listProfiles(input: ListJurisdictionProfileInput): Promise<ListJurisdictionProfileResult> {
    const where = buildProfileWhere(input);
    if (input.accessibleYardIds !== undefined) {
      const ids = await this.client.$queryRaw<Array<{ id: string }>>`
        SELECT DISTINCT p.id::text FROM jurisdiction_profiles p
        LEFT JOIN jurisdiction_profile_yards y ON y.tenant_id = p.tenant_id AND y.profile_id = p.id
        WHERE p.tenant_id = ${input.tenantId}::uuid AND cardinality(${input.accessibleYardIds}::text[]) > 0
          AND (p.applies_to_all_yards OR y.yard_id::text = ANY(${input.accessibleYardIds}::text[]))
      `;
      where.id = { in: ids.map((row) => row.id) };
    }
    const [items, total] = await Promise.all([
      this.client.jurisdictionProfile.findMany({ where, orderBy: [{ created_at: "desc" }, { id: "desc" }], take: input.limit, skip: input.offset }),
      this.client.jurisdictionProfile.count({ where }),
    ]);
    return { items: await Promise.all(items.map((item) => this.withApplication(mapProfile(item)))), total, limit: input.limit, offset: input.offset };
  }

  async findProfileById(tenantId: string, profileId: string): Promise<JurisdictionProfile | undefined> {
    const profile = await this.client.jurisdictionProfile.findFirst({ where: { tenant_id: tenantId, id: profileId } });
    return profile ? this.withApplication(mapProfile(profile)) : undefined;
  }

  async updateProfile(target: UpdateJurisdictionProfileInput, prepare?: PrepareProfileUpdate): Promise<ProfileUpdateResult | undefined> {
    try {
      if (prepare) await this.lockDailyServices(target.tenantId);
      const locked = await this.client.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM jurisdiction_profiles
        WHERE tenant_id = ${target.tenantId}::uuid AND id = ${target.profileId}::uuid
        FOR NO KEY UPDATE
      `;
      if (!locked[0]) return undefined;
      const beforeRecord = await this.client.jurisdictionProfile.findFirst({ where: { tenant_id: target.tenantId, id: target.profileId } });
      if (!beforeRecord) return undefined;
      const before = await this.withApplication(mapProfile(beforeRecord));
      const prepared = await prepare?.(before, () => this.dailyPricing(target.tenantId));
      const input = prepared?.input ?? target;
      const all = input.appliesToAllYards ?? before.appliesToAllYards;
      const yards = input.yardIds ?? before.yardIds;
      if (!all && yards.length === 0) throw new JurisdictionError(422, "JURISDICTION_INVALID", "jurisdiction_scope_required", "Selecione os pátios de aplicação ou marque todos os pátios.");
      const updated = await this.client.jurisdictionProfile.updateManyAndReturn({
        where: { tenant_id: input.tenantId, id: input.profileId },
        data: compact({
          daily_service_catalog_id: prepared?.serviceId,
          name: input.name,
          scope: input.scope,
          owner_notif_days: input.ownerNotifDays,
          notice_edict_day: input.noticeEdictDay,
          auction_eligible_day: input.auctionEligibleDay,
          auction_edict_business_days: input.auctionEdictBusinessDays,
          daily_model: input.dailyModel,
          daily_cap: input.dailyCap,
          daily_date_midnight_rule: input.dailyDateMidnightRule,
          daily_date_overnight_rule: input.dailyDateOvernightRule,
          entry_composition_required: input.entryCompositionRequired,
          release_requirements:
            input.releaseRequirements === undefined
              ? undefined
              : (input.releaseRequirements as unknown as Prisma.InputJsonValue),
          notes: input.notes,
          active: input.active,
          updated_by: input.updatedBy,
        }),
      });
      if (!updated[0]) return undefined;
      if (input.appliesToAllYards !== undefined || input.yardIds !== undefined) await this.writeApplication(input.tenantId, input.profileId, all, yards);
      const profile = await this.withApplication(mapProfile(updated[0]));
      return { profile, ...computeProfileChanges(before, profile) };
    } catch (error) {
      throw translateJurisdictionError(error);
    }
  }

  private async withApplication(profile: JurisdictionProfile): Promise<JurisdictionProfile> {
    const rows = await this.client.$queryRaw<Array<{ applies_to_all_yards: boolean; yard_ids: string[] }>>`
      SELECT p.applies_to_all_yards, ARRAY(SELECT y.yard_id::text FROM jurisdiction_profile_yards y
        WHERE y.tenant_id = p.tenant_id AND y.profile_id = p.id ORDER BY y.yard_id) AS yard_ids
      FROM jurisdiction_profiles p WHERE p.tenant_id = ${profile.tenantId}::uuid AND p.id = ${profile.id}::uuid
    `;
    if (!rows[0]) throw new Error("jurisdiction_profile_not_found");
    return { ...profile, appliesToAllYards: rows[0].applies_to_all_yards, yardIds: rows[0].yard_ids };
  }

  private async writeApplication(tenantId: string, profileId: string, all: boolean, yardIds: readonly string[]): Promise<void> {
    await this.client.$executeRaw`UPDATE jurisdiction_profiles SET applies_to_all_yards = ${all} WHERE tenant_id = ${tenantId}::uuid AND id = ${profileId}::uuid`;
    await this.client.$executeRaw`DELETE FROM jurisdiction_profile_yards WHERE tenant_id = ${tenantId}::uuid AND profile_id = ${profileId}::uuid`;
    if (!all) for (const yardId of yardIds) {
      await this.client.$executeRaw`INSERT INTO jurisdiction_profile_yards (tenant_id, profile_id, yard_id) VALUES (${tenantId}::uuid, ${profileId}::uuid, ${yardId}::uuid)`;
    }
  }
}

// Wrapper RLS: cada método abre uma transação com o contexto app.current_tenant_id (setTenantRlsContext).
export class RlsPrismaJurisdictionRepository implements JurisdictionRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  dailyPricing(tenantId: string): Promise<DailyPricing> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => loadDailyPricing(tx, tenantId));
  }

  createProfile(input: CreateJurisdictionProfileInput, decide?: DecideDailyLink): Promise<JurisdictionProfile> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaJurisdictionRepository(tx).createProfile(input, decide));
  }

  listProfiles(input: ListJurisdictionProfileInput): Promise<ListJurisdictionProfileResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaJurisdictionRepository(tx).listProfiles(input));
  }

  findProfileById(tenantId: string, profileId: string): Promise<JurisdictionProfile | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaJurisdictionRepository(tx).findProfileById(tenantId, profileId));
  }

  updateProfile(input: UpdateJurisdictionProfileInput, prepare?: PrepareProfileUpdate): Promise<ProfileUpdateResult | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaJurisdictionRepository(tx).updateProfile(input, prepare));
  }
}

export function createPrismaJurisdictionRepository(client: PrismaClient): RlsPrismaJurisdictionRepository {
  return new RlsPrismaJurisdictionRepository(client);
}

function buildProfileWhere(input: ListJurisdictionProfileInput): Prisma.JurisdictionProfileWhereInput {
  return {
    tenant_id: input.tenantId,
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
    ...(input.active !== undefined ? { active: input.active } : {}),
    ...(input.search
      ? {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { notes: { contains: input.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

function mapProfile(record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly name: string;
  readonly daily_service_catalog_id: string | null;
  readonly scope: string;
  readonly owner_notif_days: number;
  readonly notice_edict_day: number;
  readonly auction_eligible_day: number;
  readonly auction_edict_business_days: number;
  readonly daily_model: string;
  readonly daily_cap: string;
  readonly daily_date_midnight_rule: boolean;
  readonly daily_date_overnight_rule: boolean;
  readonly entry_composition_required: boolean;
  readonly release_requirements: Prisma.JsonValue;
  readonly notes: string | null;
  readonly active: boolean;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}): JurisdictionProfile {
  return {
    appliesToAllYards: true,
    yardIds: [],
    id: record.id,
    tenantId: record.tenant_id,
    name: record.name,
    dailyServiceCatalogId: record.daily_service_catalog_id ?? undefined,
    scope: record.scope as ProfileScope,
    ownerNotifDays: record.owner_notif_days,
    noticeEdictDay: record.notice_edict_day,
    auctionEligibleDay: record.auction_eligible_day,
    auctionEdictBusinessDays: record.auction_edict_business_days,
    dailyModel: record.daily_model as DailyModel,
    dailyCap: record.daily_cap as DailyCap,
    dailyDateMidnightRule: record.daily_date_midnight_rule === true,
    dailyDateOvernightRule: record.daily_date_overnight_rule === true,
    entryCompositionRequired: record.entry_composition_required === true,
    releaseRequirements: mapReleaseRequirements(record.release_requirements),
    notes: record.notes ?? undefined,
    active: record.active,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// A coluna é validada na escrita (parseReleaseRequirements). Na leitura, coerção defensiva: só objetos com
// {code,label} entram; required default true.
function mapReleaseRequirements(value: Prisma.JsonValue): ReleaseRequirement[] {
  if (!Array.isArray(value)) return [];
  const items: ReleaseRequirement[] = [];
  for (const raw of value) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.code !== "string" || typeof item.label !== "string") continue;
    items.push({ code: item.code, label: item.label, required: item.required !== false });
  }
  return items;
}

// P2002 (unique) → 409 JURISDICTION_CONFLICT (chave natural (tenant, name)).
function translateJurisdictionError(error: unknown): unknown {
  if (error instanceof Error && error.message.includes("23503") && error.message.includes("jurisdiction_profile_yards_tenant_id_yard_id_fkey")) {
    return new JurisdictionError(422, "JURISDICTION_INVALID", "invalid_yard_reference", "Um pátio informado não existe nesta organização.");
  }
  if (isPrismaError(error, "P2002")) {
    return new JurisdictionError(409, "JURISDICTION_CONFLICT", "duplicate_name", "A jurisdiction profile with this name already exists.");
  }
  if (isPrismaError(error, "P2003")) {
    return new JurisdictionError(400, "JURISDICTION_INVALID", "invalid_reference", "A referenced record does not exist for this tenant.");
  }
  return error;
}

function isPrismaError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code;
}

function compact<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
