export type AdditionalServiceDto = {
  readonly code: string;
  readonly label: string;
  readonly description: string;
  readonly unitPrice: string;
};

export type AdditionalServiceCatalogItem = AdditionalServiceDto & {
  readonly active: boolean;
};

export type AdditionalServicePatch = Partial<Omit<AdditionalServiceCatalogItem, "code">>;
