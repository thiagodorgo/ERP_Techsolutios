import type { SealedSecret } from "../subscription-billing/vault/vault.crypto.js";
import type { VaultSecret } from "../subscription-billing/vault/vault-secret.js";
import type { ProviderAssignmentReach } from "./provider-assignments.repository.js";
import type { ProviderChangeTrail } from "./provider-connection-writes.js";
import type { ConfirmerIndependence, ProviderDesignationReader } from "./provider-authority.js";

export const PROVIDER_CHANGE_OPERATIONS = [
  "activate_connection", "set_default", "rotate_credential", "assign_yards", "end_assignments",
] as const;
export const PROVIDER_CHANGE_STATUSES = ["pending", "applied", "cancelled", "expired", "stale"] as const;

export type ProviderChangeOperation = (typeof PROVIDER_CHANGE_OPERATIONS)[number];
export type ProviderChangeStatus = (typeof PROVIDER_CHANGE_STATUSES)[number];
export type ProviderCredentialKind = "api_token" | "webhook_secret";
export type ProviderApprovalBasis = ProviderChangeTrail["approvalBasis"];

/** Só pagamento em produção exige pedido; o banco repete a regra em CHECK. */
export const PROTECTED_CONTEXT = { kind: "payment", environment: "production" } as const;

export interface ProviderChangeActor {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly string[];
}

/** O alvo da mudança, sem o valor da credencial. */
export interface ProviderChangeTarget {
  readonly operation: ProviderChangeOperation;
  readonly connectionId: string | null;
  readonly yardIds: readonly string[];
  readonly credentialKind: ProviderCredentialKind | null;
}

export type ProviderChangeState = Readonly<Record<string, unknown>>;

export interface ProviderChangeRequest extends ProviderChangeTarget {
  readonly id: string;
  readonly kind: "payment";
  readonly environment: "production";
  readonly pendingValue: SealedSecret | null;
  readonly valueMac: Uint8Array | null;
  readonly valueMacKeyVersion: number | null;
  readonly stateHash: string;
  readonly requestDigest: string;
  readonly reason: string;
  readonly proposedBy: string;
  readonly proposedAt: Date;
  readonly expiresAt: Date;
  readonly status: ProviderChangeStatus;
  readonly approvalBasis: ProviderApprovalBasis | null;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly decisionReason: string | null;
  readonly confirmerDesignationId?: string | null;
  readonly confirmedVia?: ConfirmerIndependence["via"] | null;
}

export interface NewProviderChangeRequest extends ProviderChangeTarget {
  readonly id: string;
  readonly clientActionId: string;
  readonly pendingValue: SealedSecret | null;
  readonly valueMac: Buffer | null;
  readonly valueMacKeyVersion: number | null;
  readonly expectedState: ProviderChangeState;
  readonly stateHash: string;
  readonly requestDigest: string;
  readonly reason: string;
  readonly proposedBy: string;
}

export type ProviderChangeClosing =
  | { readonly status: "applied"; readonly approvalBasis: ProviderApprovalBasis; readonly decidedBy: string; readonly decisionReason: string; readonly confirmerDesignationId: string | null }
  | { readonly status: "cancelled"; readonly decidedBy: string; readonly decisionReason: string }
  | { readonly status: "stale" }
  | { readonly status: "expired" };

export interface ChangeTargetConnection {
  readonly id: string;
  readonly kind: string;
  readonly provider: string;
  readonly environment: string;
  readonly status: string;
  /** Texto em UTC com microssegundos: `Date` perderia a diferença entre duas escritas no mesmo milissegundo. */
  readonly updatedAt: string;
}

export interface ProviderChangeAudit {
  readonly requestId: string;
  readonly action: string;
  /** Nulo quando o próprio prazo encerrou o pedido. */
  readonly actorUserId: string | null;
  readonly metadata: Record<string, unknown>;
}

export interface ProviderChangeNotice {
  readonly recipientUserId: string;
  readonly type: string;
  readonly title: string;
  readonly message: string;
  readonly requestId: string;
  readonly metadata: Record<string, unknown>;
  readonly idempotencyKey: string;
}

/** Leitura do alvo. Com `lock`, as linhas lidas ficam travadas até o fim da transação. */
export interface ProviderChangeTargetReader {
  /** Serializa retratos que dependem do padrão, inclusive quando ainda não há linha padrão. */
  lockDefaultSelection(): Promise<void>;
  readConnection(id: string, lock: boolean): Promise<ChangeTargetConnection | null>;
  readLiveCredentials(connectionId: string, lock: boolean): Promise<readonly { id: string; kind: string }[]>;
  readCurrentDefaultId(lock: boolean): Promise<string | null>;
  readLiveAssignments(yardIds: readonly string[], lock: boolean):
    Promise<readonly { id: string; yardId: string; connectionId: string }[]>;
}

/** As escritas no alvo. Só o aplicador as chama. */
export interface ProviderChangeWrites {
  activate(connectionId: string, trail: ProviderChangeTrail): Promise<void>;
  setDefault(connectionId: string, trail: ProviderChangeTrail): Promise<void>;
  replaceCredential(connectionId: string, kind: ProviderCredentialKind, value: VaultSecret, trail: ProviderChangeTrail): Promise<void>;
  assignYards(connectionId: string, yardIds: readonly string[], reason: string, trail: ProviderChangeTrail): Promise<void>;
  endAssignments(yardIds: readonly string[], reason: string, trail: ProviderChangeTrail): Promise<void>;
}

/** Tudo o que uma rota de pedido lê e grava, sempre na mesma transação e na mesma organização. */
export interface ProviderChangeTransaction extends ProviderChangeTargetReader, ProviderChangeWrites, ProviderDesignationReader {
  listConfirmationCandidates(): Promise<readonly { userId: string }[]>;
  readUserManagementReach(userId: string): Promise<ProviderAssignmentReach | null>;
  /** Encerra os pendentes vencidos pelo relógio do banco e apaga o segredo deles. */
  expireOverdue(exceptId?: string): Promise<readonly ProviderChangeRequest[]>;
  findByAction(proposedBy: string, clientActionId: string): Promise<ProviderChangeRequest | null>;
  /** Nulo quando outra chamada da mesma ação já gravou o pedido. */
  insertRequest(row: NewProviderChangeRequest): Promise<ProviderChangeRequest | null>;
  lockRequest(id: string): Promise<(ProviderChangeRequest & { readonly overdue: boolean }) | null>;
  listRequests(status: ProviderChangeStatus | null): Promise<readonly ProviderChangeRequest[]>;
  closeRequest(id: string, closing: ProviderChangeClosing): Promise<boolean>;
  readActorYardScope(): Promise<ProviderAssignmentReach>;
  readYards(yardIds: readonly string[]): Promise<readonly { id: string; active: boolean }[]>;
  /** Abre a chave viva da API: recusa sem credencial (422) ou sem cofre (503). */
  readLiveApiToken(connectionId: string): Promise<VaultSecret>;
  appendRequestAudit(entry: ProviderChangeAudit): Promise<void>;
  listActiveAdministratorIds(): Promise<readonly string[]>;
  insertNotices(notices: readonly ProviderChangeNotice[]): Promise<number>;
}
