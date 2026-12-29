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

export type AdditionalServiceRequest = Pick<AdditionalServiceDto, "code" | "label" | "unitPrice"> & {
  readonly id: string;
  readonly createdAt: string;
};

export type AdditionalServiceRequestInput = {
  readonly tenantId: string;
  readonly userId: string;
  readonly code: string;
  readonly clientActionId: string;
};

export type AdditionalServiceRequestResult =
  | { readonly kind: "created" | "replayed"; readonly request: AdditionalServiceRequest }
  | { readonly kind: "unavailable" | "conflict" };
