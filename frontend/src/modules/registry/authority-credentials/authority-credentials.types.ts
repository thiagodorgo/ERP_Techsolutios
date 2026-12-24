export type AuthorityCredentialStatus = "ACTIVE" | "SUSPENDED" | "REVOKED";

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
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type YardOption = { readonly id: string; readonly name: string };

export type AuthorityUnitOption = {
  readonly id: string;
  readonly name: string;
  readonly defaultYardId: string | null;
  readonly isActive: boolean;
};

export type CreateAuthorityCredentialInput = {
  readonly authorityName: string;
  readonly username: string;
  readonly password?: string;
  readonly agentName?: string;
  readonly registrationNumber?: string;
  readonly functionalCard?: string;
  readonly authorityUnitId: string;
  readonly canUploadPhotos: boolean;
};

export type AuthorityCredentialApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type ProvisionedAuthorityCredential = {
  readonly credential: AuthorityCredentialItem;
  readonly generatedPassword: string | null;
};

export type PhotoToggleOutcome =
  | { readonly ok: true; readonly credential: AuthorityCredentialItem }
  | { readonly ok: false; readonly message: string };
