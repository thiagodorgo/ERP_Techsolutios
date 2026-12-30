// B-LEG-M08-06b — documentos de saída do veículo (Autorização de Transporte, Termo do Condutor e Termo da Oficina).
// Espelha o contrato `exit_documents@2026-12-12.b-leg-m08-06b` (API_CONTRACTS.md): os três documentos saem SEM pessoa
// (decisão do dono de 12/12 — os campos de pessoa ficam em branco no papel, como no sistema velho), e o envelope
// `print` traz o que a folha imprime: emitente, timbre, pátio, tipo do veículo, data por extenso e Ouvidoria (vazia
// até o cadastro próprio existir).

export type ExitDocumentType = "TRANSPORT_AUTHORIZATION" | "DRIVER_TERM" | "REPAIR_SHOP_TERM";

/** Documentos que o servidor guarda ao emitir: a folha sai sempre do retrato guardado. */
export type VersionedExitDocumentType = ExitDocumentType;

/** Segmento da rota de cada documento. */
export type ExitDocumentSlug = "transport-authorization" | "driver-term" | "repair-shop-term";

export type ExitDocumentProcess = {
  readonly id: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly vehiclePlate: string;
  readonly vehicleChassis: string;
  readonly vehicleRenavam: string;
  readonly vehicleBrand: string;
  readonly vehicleModel: string;
  readonly vehicleColor: string;
  /** Ano do veículo como texto ("" quando não há). */
  readonly vehicleYear: string;
  /** Número do procedimento da ficha ("" quando não há). */
  readonly authorityCaseNumber: string;
  readonly yardId: string | null;
};

export type ExitDocumentPrintEnvelope = {
  readonly issuer: { readonly legalName: string; readonly document: string };
  readonly letterhead: {
    readonly branchId: string | null;
    readonly hasLogo: boolean;
    readonly logoAttachmentId?: string | null;
    readonly address: string;
    readonly phone: string;
    readonly email: string;
  };
  readonly yard: {
    readonly name: string;
    readonly street: string;
    readonly number: string;
    readonly neighborhood: string;
    readonly city: string;
    readonly state: string;
    readonly timezone: string;
  };
  readonly vehicleTypeName: string;
  /** "D de Mês de AAAA", já no fuso do pátio. */
  readonly issuedDateLong: string;
  readonly ombudsman: { readonly phone: string; readonly email: string };
};

export type ExitDocumentPayload = {
  readonly documentType: ExitDocumentType;
  readonly documentTypeLabel: string;
  readonly issuedAt: string;
  /** Sempre false: nenhum dos três documentos traz dado pessoal. */
  readonly personalData: false;
  readonly process: ExitDocumentProcess;
  /** Sempre null: a tela nunca recebe pessoa para estes documentos. */
  readonly party: null;
  readonly print: ExitDocumentPrintEnvelope;
};

export type ExitDocumentPrintRecord = {
  readonly hasSnapshot?: boolean;
  readonly id: string;
  readonly processId: string;
  readonly documentType: ExitDocumentType;
  readonly documentTypeLabel: string;
  readonly withPersonalData: boolean;
  readonly printedBy: string;
  readonly printedAt: string;
  readonly term?: { readonly documentId: string; readonly version: number };
};

/** Uma emissão no histórico. O transporte é listado só com metadados. */
export type ExitDocumentIssue = {
  readonly documentId: string;
  readonly documentType: VersionedExitDocumentType;
  readonly version?: number;
  readonly qrCode?: string;
  readonly issuedAt: string;
  readonly payload: ExitDocumentPayload | null;
};

export type IssuedExitDocument = {
  readonly issue: ExitDocumentIssue & { readonly payload: ExitDocumentPayload };
  readonly record: ExitDocumentPrintRecord;
};

export type ExitDocumentPrintList = {
  readonly items: readonly ExitDocumentPrintRecord[];
  readonly nextBefore: string | null;
};

export type ExitDocumentsApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};
