import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type YardPriceSheetActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// B-LEG-M01-10 — Planilha de custos do pátio (paridade com patios_planilha do velho): por pátio e tipo de
// veículo, itens com Valor OU Percentual. Só DADO cadastral — o motor de preços que consome estes itens é M03.
export const PRICING_MODES = ["VALUE", "PERCENT"] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

export type YardPriceSheet = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string;
  readonly vehicleCategory: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type YardPriceSheetItem = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardPriceSheetId: string;
  readonly name: string;
  readonly pricingMode: PricingMode;
  readonly value: number;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListYardPriceSheetInput = {
  readonly tenantId: string;
  readonly yardId?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListYardPriceSheetResult = {
  readonly items: readonly YardPriceSheet[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export type CreateYardPriceSheetInput = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly vehicleCategory: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type CreateYardPriceSheetItemInput = {
  readonly tenantId: string;
  readonly yardPriceSheetId: string;
  readonly name: string;
  readonly pricingMode: PricingMode;
  readonly value: number;
  readonly createdBy?: string;
  readonly updatedBy?: string;
};

export type UpdateYardPriceSheetItemInput = {
  readonly tenantId: string;
  readonly itemId: string;
  readonly name?: string;
  readonly pricingMode?: PricingMode;
  readonly value?: number;
  readonly updatedBy?: string;
};

export class YardPriceSheetError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "YardPriceSheetError";
  }
}