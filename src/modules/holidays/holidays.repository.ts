import { randomUUID } from "node:crypto";

import type {
  HolidayDate,
  CreateHolidayInput,
  ListHolidayInput,
  ListHolidayResult,
  UpdateHolidayInput,
} from "./holidays.types.js";
import { HolidayError } from "./holidays.types.js";

export interface HolidayRepository {
  create(input: CreateHolidayInput): Promise<HolidayDate>;
  list(input: ListHolidayInput): Promise<ListHolidayResult>;
  findById(tenantId: string, holidayId: string): Promise<HolidayDate | undefined>;
  update(input: UpdateHolidayInput): Promise<HolidayDate | undefined>;
  reset?(): void;
}

export class InMemoryHolidayRepository implements HolidayRepository {
  private readonly holidays = new Map<string, HolidayDate>();

  async create(input: CreateHolidayInput): Promise<HolidayDate> {
    if (this.hasMonthDay(input.tenantId, input.month, input.day)) {
      throw new HolidayError(409, "HOLIDAY_CONFLICT", "duplicate_month_day", "A holiday for this month/day already exists.");
    }

    const now = new Date();
    const holiday: HolidayDate = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.holidays.set(holiday.id, holiday);
    return holiday;
  }

  async list(input: ListHolidayInput): Promise<ListHolidayResult> {
    const filtered = this.sorted()
      .filter((item) => item.tenantId === null || item.tenantId === input.tenantId)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => input.scope === undefined || item.scope === input.scope);

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, holidayId: string): Promise<HolidayDate | undefined> {
    const holiday = this.holidays.get(holidayId);
    if (!holiday) return undefined;
    return holiday.tenantId === null || holiday.tenantId === tenantId ? holiday : undefined;
  }

  async update(input: UpdateHolidayInput): Promise<HolidayDate | undefined> {
    const current = this.holidays.get(input.holidayId);
    // Feriado global (tenant_id null) não é editável pela organização.
    if (!current || current.tenantId !== input.tenantId) return undefined;

    if (
      input.month !== undefined &&
      input.day !== undefined &&
      (input.month !== current.month || input.day !== current.day) &&
      this.hasMonthDay(input.tenantId, input.month, input.day)
    ) {
      throw new HolidayError(409, "HOLIDAY_CONFLICT", "duplicate_month_day", "A holiday for this month/day already exists.");
    }

    const updated: HolidayDate = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.holidays.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.holidays.clear();
  }

  private hasMonthDay(tenantId: string, month: number, day: number): boolean {
    return [...this.holidays.values()].some(
      (item) => item.tenantId === tenantId && item.month === month && item.day === day,
    );
  }

  private sorted(): HolidayDate[] {
    return [...this.holidays.values()].sort((left, right) => {
      if (left.month !== right.month) return left.month - right.month;
      if (left.day !== right.day) return left.day - right.day;
      return right.createdAt.getTime() - left.createdAt.getTime();
    });
  }
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}