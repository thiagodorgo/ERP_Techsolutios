// Pedidos das autoridades (contrato `authority_removal_triage`): o que o servidor entrega. Origem e campos que o servidor
// pode esconder de quem não alcança o pátio do conteúdo (`mergedIntoId`, pedidos juntados) são opcionais.

export type RemovalStatus = "OPEN" | "RECEIVED" | "DISPATCHED" | "CANCELLED";
export type PendingField = "owner_name" | "plate" | "vehicle_model" | "vehicle_color" | "yard" | "service" | "location";

export type RemovalItem = {
  readonly id: string;
  readonly plate: string | null;
  readonly ownerName: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly status: RemovalStatus;
  readonly pendingFields: readonly PendingField[];
  readonly hasNewInfo: boolean;
  readonly joinedCount: number;
  readonly requestedAt: string;
  readonly receivedAt: string | null;
  readonly updatedAt: string;
  readonly authorityName: string | null;
  readonly authorityUnitName: string | null;
  readonly towType: string | null;
  readonly occurrenceType: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly address: string | null;
  readonly vehicleQuantity: number | null;
  readonly workOrderId: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  /** Distância até a entrega gravada na ordem de serviço, em km. */
  readonly towKmToDelivery: number | null;
};

export type RemovalContent = {
  readonly fields: Readonly<Record<string, string>>;
  readonly truncatedFields: readonly string[];
};

export type JoinedContent = RemovalContent & {
  readonly id: string;
  readonly receivedAt: string | null;
  readonly authorityName: string | null;
};

export type RemovalDetail = RemovalItem & {
  readonly locationNote: string | null;
  readonly legalBasis: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly serviceCatalogId: string | null;
  readonly serviceName: string | null;
  readonly mergedIntoId?: string | null;
  readonly requester: { readonly authorityName: string | null; readonly agentName: string | null; readonly registrationNumber: string | null };
  readonly original: RemovalContent | null;
  readonly joined: readonly JoinedContent[];
  readonly joinedHiddenCount: number;
};

export type RemovalOptions = {
  readonly yards: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly services: ReadonlyArray<{ readonly id: string; readonly name: string }>;
};

export type RemovalListQuery = { readonly status?: RemovalStatus; readonly pending?: boolean };

export type RemovalPage = { readonly items: readonly RemovalItem[]; readonly total: number };

/** Os campos da triagem que a tela edita. Vazio ("") = sem valor. */
export type TriageForm = {
  readonly yardId: string;
  readonly serviceCatalogId: string;
  readonly ownerName: string;
  readonly plate: string;
  readonly vehicleModel: string;
  readonly vehicleColor: string;
  readonly address: string;
  readonly city: string;
  readonly state: string;
};

export type TriagePatch = { readonly expectedUpdatedAt: string } & { readonly [K in keyof TriageForm]?: string | null };

export type RequestsApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};
