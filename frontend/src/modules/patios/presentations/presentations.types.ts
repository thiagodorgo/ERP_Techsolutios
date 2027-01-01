import type { IssuingLetterhead } from "../../registry/branches/branches.types";

export type PresentationState = "OPEN" | "OVERDUE" | "NOTIFIED" | "PRESENTED" | "VOIDED";
export type PresentationNotificationStatus = "DUE" | "ISSUED" | "WAIVED" | "FAILED";
export type PresentationChannel = "POSTAL" | "SNE" | "EDICT" | "IN_PERSON";
export type PresentationVehicle = { readonly plate: string | null; readonly brand: string | null; readonly model: string | null; readonly color: string | null };
export type PresentationNotification = { readonly id: string; readonly status: PresentationNotificationStatus; readonly issuedAt: string | null; readonly channel: PresentationChannel | null; readonly note: string | null };
export type PresentationItem = { readonly id: string; readonly processId: string; readonly releaseId: string | null; readonly dueAt: string; readonly version: number | null; readonly presentedAt: string | null; readonly voidedAt: string | null; readonly voidReason: string | null; readonly state: PresentationState; readonly overdue: boolean; readonly vehicle: PresentationVehicle; readonly notification: PresentationNotification | null };
export type PresentationList = { readonly items: readonly PresentationItem[]; readonly total: number; /** Hora do servidor nesta leitura; ausente ou nula, a tela não conta dias. */ readonly serverNow?: string | null; /** Ausente quando o servidor não mandou a série: a tela diz "Sem dados". */ readonly monthly?: readonly PresentationMonth[] };
export type PresentationMonth = { readonly month: string; readonly onTime: number; readonly late: number };
export type PresentationTarget = "vencidas" | "no-prazo" | "sem-notificacao" | "apresentados" | "anuladas";
export type PresentationCounts = Readonly<Record<PresentationTarget, number>>;
export type PresentationEventKind = "CREATED" | "IMPORTED" | "CORRECTED" | "NOTIFIED" | "PRESENTED" | "VOIDED";
export type PresentationEvent = { readonly kind: PresentationEventKind; readonly at: string | null; readonly reason: string | null; readonly dueAt: string | null; readonly version: number | null; readonly proofId: string | null; readonly authorName?: string; readonly snapshot?: Readonly<Record<string, string | null>>; /** "importado do sistema antigo", quando o servidor diz; ausente no registro feito no sistema. */ readonly originLabel?: string };
export type RepairPhoto = { readonly id: string; readonly fileUrl: string; readonly createdAt: string | null; readonly uploadedByName: string | null };
export type RepairTermPrintSnapshot = {
  readonly vehicle: PresentationVehicle;
  readonly issuer: Pick<IssuingLetterhead, "displayName" | "cnpj" | "phone" | "address"> | null;
  readonly originLabel: string | null;
};

export type RepairTerm = { readonly printSnapshot?: RepairTermPrintSnapshot; readonly documentId: string; readonly presentationId: string | null; readonly presentationVersion: number | null; readonly dueAt: string; readonly presentedAt: string | null; readonly issuedAt: string };
export type LoadStatus = "loading" | "ready" | "error" | "forbidden";
export type PresentationsApiContext = { readonly token?: string; readonly tenantId?: string; readonly branchId?: string; readonly role?: string; readonly permissions?: string[] };
