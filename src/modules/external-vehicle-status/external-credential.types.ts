export type ExternalCredentialActor = {
  readonly tenantId: string;
  readonly userId: string;
};

export type ExternalCredential = {
  readonly id: string;
  readonly partnerName: string;
  readonly partnerCnpj: string;
  readonly createdAt: Date;
  readonly revokedAt: Date | null;
  readonly revokeReason: string | null;
};

export type ExternalCredentialIssue = {
  readonly actor: ExternalCredentialActor;
  readonly partnerName: string;
  readonly partnerCnpj: string;
  readonly secretHash: string;
};

export type ExternalCredentialRevocation = {
  readonly actor: ExternalCredentialActor;
  readonly credentialId: string;
  readonly reason: string;
};

export type RevokeExternalCredentialResult = ExternalCredential | "not_found" | "already_revoked";
