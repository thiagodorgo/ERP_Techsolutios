import type { ImpoundStatus } from "../impound/impound.types.js";

// B-LEG-M08-06 — documentos de saída do veículo (item de paridade patio-entrada-saida-040).
// Os três documentos que o sistema velho imprimia pelo menu do veículo: a Autorização de Transporte
// (o veículo sai rebocado por um transportador autorizado), o Termo do Condutor (entregue a quem o
// conduzia) e o Termo da Oficina (o veículo sai para reparo). Nenhum tipo novo de ato na cadeia de
// custódia: o registro de impressão é trilha própria e append-only, como party_data_access_logs.
export const EXIT_DOCUMENT_TYPES = ["TRANSPORT_AUTHORIZATION", "DRIVER_TERM", "REPAIR_SHOP_TERM"] as const;
export type ExitDocumentType = (typeof EXIT_DOCUMENT_TYPES)[number];

// Segmento kebab da URL → enum gravado no banco (§4 do plano).
export const EXIT_DOCUMENT_PATH_SEGMENTS: Readonly<Record<string, ExitDocumentType>> = {
  "transport-authorization": "TRANSPORT_AUTHORIZATION",
  "driver-term": "DRIVER_TERM",
  "repair-shop-term": "REPAIR_SHOP_TERM",
};

// Rótulos PT-BR (white-label: "transportador autorizado", "oficina"; nunca termo técnico nem "polícia").
export const EXIT_DOCUMENT_LABELS: Record<ExitDocumentType, string> = {
  TRANSPORT_AUTHORIZATION: "Autorização de Transporte",
  DRIVER_TERM: "Termo do Condutor",
  REPAIR_SHOP_TERM: "Termo da Oficina",
};

// Papéis que podem aparecer no registro de impressão (CHECK process_document_prints_role_chk).
export const DOCUMENT_PRINT_PARTY_ROLES = ["DRIVER", "REPAIR_SHOP_CONTACT", "TRANSPORTER"] as const;
export type DocumentPrintPartyRole = (typeof DOCUMENT_PRINT_PARTY_ROLES)[number];

export const DOCUMENT_PRINT_ROLE_LABELS: Record<DocumentPrintPartyRole, string> = {
  DRIVER: "Condutor",
  REPAIR_SHOP_CONTACT: "Responsável pela oficina",
  TRANSPORTER: "Transportador",
};

// Propósito da trilha de acesso a dado pessoal (§3.4) — distinto do propósito do cartão de pessoas.
export const EXIT_DOCUMENT_ACCESS_PURPOSE = "exit_document";

export type ExitDocumentContact = {
  readonly kind: "ADDRESS" | "PHONE" | "EMAIL";
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly neighborhood: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly postalCode: string | null;
  readonly phone: string | null;
  readonly email: string | null;
};

// A pessoa do documento. Quando vem de um papel do processo, os contatos são os do RETRATO (a prova
// imutável do que foi informado naquela entrada); quando vem do cadastro de transportadores autorizados,
// são os contatos vigentes da pessoa.
export type ExitDocumentParty = {
  readonly id: string;
  readonly role: DocumentPrintPartyRole | null;
  readonly partyRoleId: string | null;
  readonly displayName: string | null;
  readonly tradeName: string | null;
  readonly documentType: string;
  readonly document: string | null;
  readonly documentCountry: string | null;
  readonly contacts: readonly ExitDocumentContact[];
};

export type ExitDocumentProcess = {
  readonly id: string;
  readonly status: ImpoundStatus;
  readonly vehiclePlate: string | null;
  readonly vehicleUnidentified: boolean;
  readonly unidentifiedReason: string | null;
  readonly vehicleChassis: string | null;
  readonly vehicleRenavam: string | null;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly vehicleYear: number | null;
  readonly vehicleCategory: string | null;
  readonly originAuthority: string;
  readonly authorityCaseNumber: string | null;
  readonly incidentReportNumber: string | null;
  readonly legalBasis: string | null;
  readonly yardId: string | null;
  readonly enteredAt: string | null;
};

export type ExitDocumentRelease = {
  readonly kind: string;
  readonly releasedAt: string | null;
  readonly repairDeadline: string | null;
};

// B-LEG-M08-06b — envelope do IMPRESSO (ERRATA-R2 2): só o que o papel do sistema velho imprime, lido do
// mesmo tenant depois do portão. Nenhuma URL, path, base64 ou binário: `branchId`/`hasLogo` só orientam a
// busca do logo pela rota autenticada que já existe. Ouvidoria sai vazia até o B-EMPRESA-OUVIDORIA.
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
  readonly vehicleTypeName: string | null;
  readonly issuedDateLong: string;
  readonly ombudsman: { readonly phone: string; readonly email: string };
};

// B-LEG-M08-06b (decisoes-dono.md:1197) — os três documentos saem SEM pessoa: `party` é sempre null e
// `personalData` sempre false; o papel deixa as linhas de pessoa/oficina/transportador em branco.
export type ExitDocumentPayload = {
  readonly documentType: ExitDocumentType;
  readonly issuedAt: string;
  readonly personalData: false;
  readonly process: ExitDocumentProcess;
  readonly party: null;
  readonly release: ExitDocumentRelease | null;
  readonly print: ExitDocumentPrintEnvelope;
};

// Registro de impressão — SEM dado pessoal (§2.8): só ids, o código do papel, quem imprimiu e quando.
export type ProcessDocumentPrint = {
  readonly versionedDocumentId?: string | null;
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: ExitDocumentType;
  // B-LEG-M08-06b — NULL quando o documento sai sem pessoa (CHECK process_document_prints_party_required_chk).
  readonly partyId: string | null;
  readonly partyRole: DocumentPrintPartyRole | null;
  readonly partyRoleId: string | null;
  readonly withPersonalData: boolean;
  readonly printedBy: string;
  readonly printedAt: Date;
  readonly term?: { readonly documentId: string; readonly version: number };
};

export type RegisterProcessDocumentPrintInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentType: ExitDocumentType;
  readonly partyId: string | null;
  readonly partyRole: DocumentPrintPartyRole | null;
  readonly partyRoleId: string | null;
  readonly withPersonalData: boolean;
  readonly printedBy: string;
};

// Cursor composto da paginação (NG-2 da junta do PR #828): (printed_at, id). O printed_at carrega a
// precisão INTEIRA do timestamptz(6) como texto ISO-8601 UTC (até 6 decimais) — o Date de JS só guarda
// milissegundos e esconderia impressões do mesmo milissegundo entre páginas.
export type ProcessDocumentPrintCursor = {
  readonly printedAt: string;
  readonly id: string;
};

export type ListProcessDocumentPrintsInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly limit: number;
  readonly before?: ProcessDocumentPrintCursor;
};

export type ListProcessDocumentPrintsResult = {
  readonly rows: readonly ProcessDocumentPrint[];
  readonly nextBefore: ProcessDocumentPrintCursor | null;
};
