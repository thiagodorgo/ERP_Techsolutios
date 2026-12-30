import type { AuthenticatedActor } from "../../auth/types/auth.types.js";
import type { Role } from "../permissions/catalog.js";
import type {
  AuditEvent,
  CreateTenantInput,
  CreateUserInput,
  GrantedUserAccess,
  GrantUserAccessInput,
  InitialCredentialInput,
  ListTenantOptions,
  Tenant,
  User,
  UserStatus,
} from "../types/core-saas.types.js";

export type CreatePersistentAuditEventInput = Omit<AuditEvent, "id" | "timestamp">;

// Persistence-facing shape: the service already validated fields and resolved the
// user tenant-scoped, so roles arrive as canonical Role values and status as the union.
export type UpdateUserPersistenceInput = {
  readonly userId: string;
  readonly tenantId: string;
  readonly name?: string;
  readonly roles?: readonly Role[];
  readonly expectedRoles?: readonly string[] | null;
  readonly status?: UserStatus;
  readonly actor?: AuthenticatedActor;
  readonly actorUserId?: string;
  readonly actorRoles?: readonly string[];
};

// B-USERS-CONCESSAO-PAINEL (§2.3) — a variante de persistência da concessão estreita.
export type SetOrganizationViewPersistenceInput = {
  readonly userId: string;
  readonly tenantId: string;
  readonly granted: boolean;
  readonly actor?: AuthenticatedActor;
  readonly actorUserId?: string;
  readonly actorRoles?: readonly string[];
};

export type AsyncCoreSaasStore = {
  createTenant(input: CreateTenantInput): Promise<Tenant>;
  findTenantById(tenantId: string): Promise<Tenant | undefined>;
  listTenants(options?: ListTenantOptions): Promise<Tenant[]>;
  listTenantsForTenant(tenantId: string, options?: ListTenantOptions): Promise<Tenant[]>;
  // B-USERS-ACESSO-SEG (S2) — com `credential`, a credencial local nasce na MESMA transação da criação (só o hash).
  createUser(input: CreateUserInput, credential?: InitialCredentialInput): Promise<User>;
  grantAccess(input: GrantUserAccessInput): Promise<GrantedUserAccess>;
  recordCancelledCreation(tenantId: string, email: string, actorUserId?: string): Promise<void>;
  // B-APP-ORG-2S-c (SC) — o par `concessao` cuja origem saiu do grupo (X6, reativar = 409).
  isGrantOutsideGroup(tenantId: string, userId: string): Promise<boolean>;
  updateUser(input: UpdateUserPersistenceInput): Promise<User>;
  setOrganizationView(input: SetOrganizationViewPersistenceInput): Promise<User>;
  findUserByIdForTenant(userId: string, tenantId: string): Promise<User | undefined>;
  listUsersByTenant(tenantId: string): Promise<User[]>;
  listRolesByUserForTenant(userId: string, tenantId: string): Promise<Role[]>;
  assignRoleToUser(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly role: Role;
    readonly branchId?: string | null;
  }): Promise<void>;
  saveAuditEvent(input: CreatePersistentAuditEventInput): Promise<AuditEvent>;
  listAuditEventsByTenant(tenantId: string): Promise<AuditEvent[]>;
};
