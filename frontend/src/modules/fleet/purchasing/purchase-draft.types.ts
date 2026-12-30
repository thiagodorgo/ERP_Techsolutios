export type DraftPurchase = {
  readonly id: string;
  readonly title: string;
  readonly supplierId?: string;
  readonly supplierName: string | null;
  readonly yardId?: string | null;
  readonly notes?: string | null;
  readonly items: readonly { id: string; description: string; partNumber?: string | null; inventoryItemId?: string | null; quantity: string; unitValue: string | null }[];
};

export type PurchaseDraftPayload = {
  readonly title?: string;
  readonly supplierId?: string;
  readonly yardId?: string | null;
  readonly notes?: string | null;
  readonly items?: readonly {
    id?: string; description: string; partNumber: string | null; inventoryItemId: string | null; quantity: string; unitValue?: string;
  }[];
};

