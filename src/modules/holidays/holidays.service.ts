import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { env } from "../../config/env.js";
import {
  InMemoryHolidayRepository,
  type HolidayRepository,
} from "./holidays.repository.js";
import type {
  HolidayDate,
  HolidayActorContext,
  ListHolidayInput,
  ListHolidayResult,
  UpdateHolidayInput,
} from "./holidays.types.js";
import { HolidayError } from "./holidays.types.js";
import {
  parseLimit,
  parseMonthDay,
  parseName,
  parseOffset,
  parseOptionalScope,
  parseRequiredUuid,
  parseTenantScope,
  readOptionalBoolean,
} from "./holidays.validators.js";

type RawRecord = Record<string, unknown>;

export class HolidayService {
  constructor(private readonly repository: HolidayRepository) {}

  async list(actor: HolidayActorContext, query: RawRecord): Promise<ListHolidayResult> {
    const input: ListHolidayInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      scope: parseOptionalScope(query.scope),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: HolidayActorContext, body: RawRecord): Promise<HolidayDate> {
    const { month, day } = parseMonthDay(body.month, body.day);
    const scope = parseTenantScope(body.scope);
    const isActive = readOptionalBoolean(body.is_active ?? body.isActive) ?? true;
    const name = parseName(body.name);
    assertCreationRequirements("holidayDate", { name, month, day });
    if (isActive) await this.assertDateAvailable(actor.tenantId, scope, month, day);
    return this.repository.create({
      tenantId: actor.tenantId,
      month,
      day,
      name,
      scope,
      isActive,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async get(actor: HolidayActorContext, holidayId: string): Promise<HolidayDate> {
    const item = await this.repository.findById(actor.tenantId, parseRequiredUuid(holidayId, "holidayId"));
    if (!item) {
      throw new HolidayError(404, "HOLIDAY_NOT_FOUND", "not_found", "Holiday was not found.");
    }
    return item;
  }

  async update(actor: HolidayActorContext, holidayId: string, body: RawRecord): Promise<HolidayDate> {
    const monthDay = body.month === undefined && body.day === undefined
      ? undefined
      : parseMonthDay(body.month, body.day);
    const input: UpdateHolidayInput = {
      tenantId: actor.tenantId,
      holidayId: parseRequiredUuid(holidayId, "holidayId"),
      month: monthDay?.month,
      day: monthDay?.day,
      name: body.name === undefined ? undefined : parseName(body.name),
      scope: body.scope === undefined ? undefined : parseTenantScope(body.scope),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const current = await this.repository.findById(actor.tenantId, input.holidayId);
    if (!current || current.tenantId !== actor.tenantId) throw new HolidayError(404, "HOLIDAY_NOT_FOUND", "not_found", "Holiday was not found.");
    if (input.isActive ?? current.isActive) await this.assertDateAvailable(actor.tenantId, input.scope ?? current.scope, input.month ?? current.month, input.day ?? current.day, current.id);
    const updated = await this.repository.update(input);
    if (!updated) {
      throw new HolidayError(404, "HOLIDAY_NOT_FOUND", "not_found", "Holiday was not found.");
    }
    return updated;
  }
  private async assertDateAvailable(tenantId: string, scope: HolidayDate["scope"], month: number, day: number, exceptId?: string): Promise<void> {
    let offset = 0;
    for (;;) {
      const page = await this.repository.list({ tenantId, scope, isActive: true, limit: 100, offset });
      if (page.items.some(item => item.tenantId === tenantId && item.scope === scope && item.month === month && item.day === day && item.id !== exceptId)) throw new HolidayError(409, "HOLIDAY_CONFLICT", "holiday_exists", "Já existe feriado ativo nesta data e abrangência.");
      offset += page.items.length;
      if (!page.items.length || offset >= page.total) return;
    }
  }
}

const memoryRepository = new InMemoryHolidayRepository();
let defaultServicePromise: Promise<HolidayService> | undefined;

export function createMemoryHolidayService(): HolidayService {
  return new HolidayService(memoryRepository);
}

export function getMemoryHolidayRepositoryForTests(): InMemoryHolidayRepository {
  return memoryRepository;
}

export async function createDefaultHolidayService(): Promise<HolidayService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryHolidayService();
  }
  defaultServicePromise ??= createPrismaHolidayService();
  return defaultServicePromise;
}

export function resetHolidayRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaHolidayService(): Promise<HolidayService> {
  const { createPrismaHolidayRepository } = await import("./holidays-prisma.repository.js");
  const repository = await createPrismaHolidayRepository();
  return new HolidayService(repository);
}