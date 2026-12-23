import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type HolidayActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// B-LEG-M12-02 (M12 §"Feriados") — escopo do feriado. NATIONAL vive no catálogo global (tenant_id
// NULL, escrito pelo importador M14); MUNICIPAL é cadastro da organização (tenant_id preenchido).
export const HOLIDAY_SCOPES = ["NATIONAL", "MUNICIPAL"] as const;
export type HolidayScope = (typeof HOLIDAY_SCOPES)[number];

export const HOLIDAY_SCOPE_LABELS: Readonly<Record<HolidayScope, string>> = {
  NATIONAL: "Nacional",
  MUNICIPAL: "Municipal",
};

export function isHolidayScope(value: unknown): value is HolidayScope {
  return typeof value === "string" && (HOLIDAY_SCOPES as readonly string[]).includes(value);
}

// Recorrência DD/MM (sem ano), como o velho guarda em feriados_nacionais.fn_dia. `tenantId` é null
// para o catálogo global (nacional) e o uuid da organização para o feriado municipal.
export type HolidayDate = {
  readonly id: string;
  readonly tenantId: string | null;
  readonly month: number; // 1-based
  readonly day: number; // 1-based
  readonly name: string;
  readonly scope: HolidayScope;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListHolidayInput = {
  readonly tenantId: string;
  readonly isActive?: boolean;
  readonly scope?: HolidayScope;
  readonly limit: number;
  readonly offset: number;
};

export type ListHolidayResult = {
  readonly items: readonly HolidayDate[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateHolidayInput = {
  readonly tenantId: string;
  readonly month: number;
  readonly day: number;
  readonly name: string;
  readonly scope: HolidayScope;
  readonly isActive?: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateHolidayInput = Partial<
  Pick<HolidayDate, "month" | "day" | "name" | "scope" | "isActive" | "updatedBy">
> & {
  readonly tenantId: string;
  readonly holidayId: string;
};

export class HolidayError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "HolidayError";
  }
}