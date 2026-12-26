export type AuthorityCredentialStatus = "ACTIVE" | "SUSPENDED" | "REVOKED";

/** AWAITING_SEND: o e-mail não saiu. LINK_SENT: saiu e a senha não foi criada. PASSWORD_SET: o agente já tem senha. */
export type AuthorityCredentialAccessStatus = "AWAITING_SEND" | "LINK_SENT" | "PASSWORD_SET";

export type AuthorityUnitYard = { readonly name: string; readonly active: boolean };

export type AuthorityCredentialItem = {
  readonly id: string;
  readonly authorityName: string;
  readonly username: string;
  readonly agentName: string | null;
  readonly registrationNumber: string | null;
  readonly functionalCard: string | null;
  readonly authorityUnitId: string | null;
  readonly authorityUnitName: string | null;
  readonly authorityUnitYard: AuthorityUnitYard | null;
  readonly status: AuthorityCredentialStatus;
  readonly canUploadPhotos: boolean;
  readonly agentPhone: string | null;
  readonly agentEmail: string | null;
  readonly accessStatus: AuthorityCredentialAccessStatus;
  readonly accessLinkExpiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type YardOption = { readonly id: string; readonly name: string };

export type CreateAuthorityCredentialInput = {
  readonly authorityName: string;
  readonly authorityUnitName: string;
  readonly yardId: string;
  readonly agentPhone: string;
  readonly agentEmail: string;
  readonly username: string;
  readonly agentName?: string;
  readonly registrationNumber?: string;
  readonly functionalCard?: string;
  readonly canUploadPhotos: boolean;
};

export type AuthorityCredentialApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type PhotoToggleOutcome =
  | { readonly ok: true; readonly credential: AuthorityCredentialItem }
  | { readonly ok: false; readonly message: string };
