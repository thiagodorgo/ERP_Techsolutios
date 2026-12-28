import type { SnapshotContact } from "../parties/process-party.types.js";

export type OwnerPortalPayer = {
  readonly displayName: string;
  readonly documentType: "CPF" | "CNPJ";
  readonly documentKey: string;
  readonly contact: SnapshotContact;
};

export type RecordOwnerPortalPayer = {
  readonly tenantId: string;
  readonly processId: string;
  readonly payer: OwnerPortalPayer;
  readonly ipHash: string;
  readonly userAgent?: string;
};

export type OwnerPortalPayerWriteResult = "received" | "refused";

export interface OwnerPortalPartyRepository {
  record(input: RecordOwnerPortalPayer): Promise<OwnerPortalPayerWriteResult>;
}
