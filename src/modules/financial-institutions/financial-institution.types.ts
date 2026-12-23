import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type FinancialInstitutionActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type FinancialInstitution = {
  readonly id: string;
  readonly tenantId?: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly aliases?: readonly string[];
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly processCount?: number;
  readonly createdByName?: string;
};

export type ListFinancialInstitutionsInput = {
  readonly tenantId: string;
  readonly isActive?: boolean;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListFinancialInstitutionsResult = {
  readonly items: readonly FinancialInstitution[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateFinancialInstitutionInput = {
  readonly tenantId: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly isActive?: boolean;
  readonly createdBy?: string;
};

export type UpdateFinancialInstitutionInput = {
  readonly tenantId: string;
  readonly financialInstitutionId: string;
  readonly name?: string;
  readonly aliases?: readonly string[];
  readonly isActive?: boolean;
  readonly updatedBy?: string;
};

export class FinancialInstitutionError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialInstitutionError";
  }
}
