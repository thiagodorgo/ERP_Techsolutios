import type { Permission, Role } from "../../core-saas/permissions/catalog.js";

export type FaqActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type FaqItem = {
  readonly id: string;
  // null = item GLOBAL (espelho do dv_empresa=1 do velho; visível a todas as organizações).
  readonly tenantId: string | null;
  readonly topic: string;
  readonly subject: string;
  readonly answer: string;
  readonly isActive: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListFaqInput = {
  readonly tenantId: string;
  readonly search?: string;
  readonly topic?: string;
  readonly isActive?: boolean;
  readonly limit: number;
  readonly offset: number;
};

export type ListFaqResult = {
  readonly items: readonly FaqItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateFaqInput = {
  readonly tenantId: string | null;
  readonly topic: string;
  readonly subject: string;
  readonly answer: string;
  readonly isActive?: boolean;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateFaqInput = {
  readonly faqId: string;
  readonly tenantId: string;
  readonly topic?: string;
  readonly subject?: string;
  readonly answer?: string;
  readonly isActive?: boolean;
  readonly updatedBy?: string;
};

export class FaqError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FaqError";
  }
}