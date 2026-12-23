export interface AuthorityCustodyDocumentScopeRepository {
  hasProcessAccess(tenantId: string, credentialId: string, processId: string): Promise<boolean>;
}

export class AuthorityCustodyDocumentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthorityCustodyDocumentError";
  }
}
