import type { Branch } from "../branches/branch.types.js";
import type { PartyRepository } from "../parties/party.repository.js";
import type { NotificationChannel, NotificationKind } from "./impound.notifications.types.js";

export const DISPATCH_RESULTS = [
  "DELIVERED",
  "REFUSED",
  "ABSENT",
  "WRONG_ADDRESS",
  "OTHER",
] as const;
export type DispatchResult = (typeof DISPATCH_RESULTS)[number];

export type NotificationDispatch = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly notificationId: string;
  readonly sequence: number;
  readonly channel: NotificationChannel;
  readonly recipientPartyId?: string;
  readonly recipientRole?: string;
  readonly recipientContactId?: string;
  readonly recipientLabel?: string;
  readonly addressIsCurrent?: boolean;
  readonly arNumber?: string;
  readonly sentAt: Date;
  readonly returnedAt?: Date;
  readonly result?: DispatchResult;
  readonly resultNote?: string;
  readonly returnedBy?: string;
  readonly voidedAt?: Date;
  readonly voidedBy?: string;
  readonly voidReason?: string;
  readonly clientActionId?: string;
  readonly createdBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type DeliverySummary = {
  readonly dispatchCount: number;
  readonly openDispatches: number;
  readonly firstSentAt?: Date;
  readonly lastSentAt?: Date;
  readonly lastReturnedAt?: Date;
  readonly lastResult?: DispatchResult;
  readonly returnedUndelivered: boolean;
  readonly detailed: boolean;
};

export type OwnerArSummary = {
  readonly source: "dispatch" | "issue_without_dispatch" | "none";
  readonly firstSentAt?: Date;
  readonly lastSentAt?: Date;
  readonly lastReturnedAt?: Date;
  readonly lastResult?: DispatchResult;
  readonly arNumber?: string;
  /** Marco jurídico do último AR postal/SNE devolvido; nunca deriva de envio, emissão ou contato. */
  readonly deliveryOrAttemptAt?: Date;
};

// `notificationKind` (E4.3): o tipo da notificação entra na carga do evento `dispatched`; não é coluna do envio.
export type CreateDispatchInput = Omit<
  NotificationDispatch,
  | "id"
  | "sequence"
  | "addressIsCurrent"
  | "createdAt"
  | "updatedAt"
  | "returnedAt"
  | "result"
  | "resultNote"
  | "returnedBy"
  | "voidedAt"
  | "voidedBy"
  | "voidReason"
> & { readonly notificationKind: NotificationKind };

// B-LEG-M08-05 (E4.21 + E4.22 + R1 + R2, fatia 21A) — a carta ao proprietário no molde do sistema velho. A p.1 é
// SEMPRE do proprietário (OWNER ativo) e a p.2 do comprador (BUYER ativo), qualquer que seja o destinatário do envio;
// o envio só decide o endereço do envelope (o contato do envio vale na página da própria destinatária). Dado pessoal
// só no modo completo (`parties:read_personal`), auditado por pessoa aberta. Nada do que depende do B-LEG-M08-05C
// (órgão, leiloeiro, assinaturas, brasão) entra aqui.
export type LetterPerson = {
  readonly roleLabel?: string;
  readonly name: string | null;
  readonly address: LetterAddress | null;
  readonly documentType: "CPF" | "CNPJ" | null;
  readonly documentNumber: string | null;
};

export type LetterIssuer = {
  readonly organizationName: string | null;
  readonly branchCity: string | null;
  readonly branchAddress: string | null;
  readonly branchPhone: string | null;
  readonly branchEmail: string | null;
  /** Rodapé de sede (D-DONO-0512-CARTA-RODAPE-B3-B4-A): a pessoa jurídica da organização do ator; "" quando falta. */
  readonly footer: { readonly address: string; readonly phone: string; readonly email: string };
};

export type NotificationLetter = {
  readonly deliveryMode: "MANUAL";
  readonly source: "dispatch" | "preview";
  readonly restricted: boolean;
  readonly recipient: LetterPerson & {
    readonly label: string;
    readonly hasAddress: boolean;
    readonly phone: string | null;
  };
  readonly buyer: LetterPerson | null;
  readonly issuer: LetterIssuer;
  readonly marks: {
    readonly primaryLogoAvailable: boolean;
    readonly authoritySeal?: { readonly attachmentId: string; readonly roleTitle: string | null };
  };
  readonly restrictedReason?: "personal_data_permission_required";
};

/** Filial emissora do pátio do processo, lida pela porta oficial (tenant do ator + processo). */
export type LetterIssuerBranch = Pick<
  Branch,
  "name" | "tradeName" | "city" | "street" | "number" | "complement" | "district" | "state" | "postalCode" | "phone" | "companyEmail" | "logoAttachmentId"
>;
export type LetterAuthoritySealPort = Pick<
  import("../letter-cadastros/letter-cadastros.service.js").LetterCadastrosService, "loadAuthoritySeal" | "downloadAuthoritySeal"
>;

export interface LetterIssuerPort {
  loadForProcess(tenantId: string, processId: string): Promise<LetterIssuerBranch | undefined>;
}
/** Sede: a pessoa jurídica da organização (Tenant.legal_party_id), pela porta já existente do cadastro de pessoas. */
export type LetterLegalPartyPort = Pick<PartyRepository, "findLegalParty">;

export type LetterAddress = {
  readonly street: string;
  readonly number?: string;
  readonly complement?: string;
  readonly neighborhood?: string;
  readonly city?: string;
  readonly state?: string;
  readonly postalCode?: string;
};

export class NotificationDispatchError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "NotificationDispatchError";
  }
}
