import {
  isAdminPermissionAllowedForRole,
  isAdminRole,
  isValidPermission,
  isValidRole,
  uniquePermissions,
  type Permission,
  type Role,
} from "../permissions/catalog.js";

type RoleAssignmentRecord = {
  readonly role: {
    readonly id: string;
    readonly key: string;
  };
};

type RolePermissionRecord = {
  readonly permission: {
    readonly key: string;
  };
};

type UserRoleRepositoryLike = {
  listByUserForTenant(
    userId: string,
    tenantId: string,
  ): Promise<readonly RoleAssignmentRecord[]>;
};

type RoleRepositoryLike = {
  listPermissionsByRoleId(roleId: string): Promise<readonly RolePermissionRecord[]>;
};

type UserPermissionGrantRecord = {
  readonly effect: string;
  readonly starts_at: Date;
  readonly expires_at: Date | null;
  readonly revoked_at: Date | null;
  readonly permission: { readonly key: string };
};

type UserPermissionGrantRepositoryLike = {
  listByUserForTenant(
    userId: string,
    tenantId: string,
  ): Promise<readonly UserPermissionGrantRecord[]>;
};

// B-USERS-ACESSO-SEG (S4, ajuste 2 da crítica, D-USERS-3) — a leitura do STATUS do usuário na
// organização. Obrigatória no construtor (fail-closed por tipo): nenhum caminho monta este serviço
// sem dizer de onde vem o status. P-SEG-2 (Emenda 1): a mesma leitura traz a marca da senha
// provisória (`local_auth_credentials.must_change_password`).
export type UserStatusLookupLike = {
  findStatusForTenant(
    userId: string,
    tenantId: string,
  ): Promise<{ readonly status: string; readonly mustChangePassword?: boolean } | null>;
};

export type ResolvePersistentAuthorizationInput = {
  readonly tenantId: string;
  readonly userId: string;
};

export type PersistentAuthorizationResult = {
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
  // B-LEG-M04-02a (§3.1) — as negações individuais VIGENTES, ordenadas. A lista efetiva acima já vem
  // sem elas; este campo existe para a regra por lado do Financeiro (negar só um lado a quem tem a geral).
  // OPCIONAL: ausente = nenhuma negação (o fail-closed do usuário inativo mantém a forma de sempre).
  readonly deniedPermissions?: readonly Permission[];
  readonly source: "persistent_rbac";
};

export class PersistentAuthorizationService {
  constructor(
    private readonly userRoles: UserRoleRepositoryLike,
    private readonly roles: RoleRepositoryLike,
    private readonly users: UserStatusLookupLike,
    private readonly grants?: UserPermissionGrantRepositoryLike,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async resolveForActor(
    input: ResolvePersistentAuthorizationInput,
  ): Promise<PersistentAuthorizationResult> {
    // B-USERS-ACESSO-SEG (S4) — usuário desativado, ou fora da organização, não tem papel nem
    // permissão. Este caminho já consulta o banco em toda requisição (o middleware persistente),
    // então a desativação corta as permissões na PRÓXIMA requisição, mesmo com o token de acesso
    // ainda válido: os até 15 min do D-USERS-2 valem para a identidade do token, não para o que
    // ela pode fazer. Nenhuma consulta nova no caminho do token (authenticated-actor fica intocado).
    // P-SEG-2 (Emenda 1, opção a) — com a senha provisória ainda não trocada, a sessão não executa
    // nada que passe por requirePermission: a única ação dela é POST /auth/password (só JWT).
    const user = await this.users.findStatusForTenant(input.userId, input.tenantId);

    if (!user || user.status !== "active" || user.mustChangePassword === true) {
      return {
        roles: [],
        permissions: [],
        source: "persistent_rbac",
      };
    }

    const assignments = await this.userRoles.listByUserForTenant(
      input.userId,
      input.tenantId,
    );
    const roleEntries = new Map<string, RoleAssignmentRecord["role"]>();

    for (const assignment of assignments) {
      roleEntries.set(assignment.role.id, assignment.role);
    }

    const validRoles = [...roleEntries.values()]
      .map((role) => role.key)
      .filter(isValidRole)
      .map((role) => role as Role);
    const assignedRoles = [...roleEntries.values()];
    const permissionRecords = await Promise.all(
      assignedRoles.map((role) =>
        this.roles.listPermissionsByRoleId(role.id),
      ),
    );
    const basePermissions = uniquePermissions(
      permissionRecords
        .flatMap((records, index) => records
          .map((entry) => entry.permission.key)
          .filter((permission) =>
            !isAdminRole(assignedRoles[index]!.key) ||
            isAdminPermissionAllowedForRole(assignedRoles[index]!.key as Extract<Role, "super_admin" | "platform_admin" | "tenant_admin">, permission),
          ))
        .filter(isValidPermission)
        .map((permission) => permission as Permission),
    );
    const effective = new Set<Permission>(basePermissions);
    const vigenteDenials = new Set<Permission>();

    if (this.grants) {
      const now = this.now();
      const grants = await this.grants.listByUserForTenant(input.userId, input.tenantId);
      const allowed = new Set<Permission>();
      const denied = new Set<Permission>();

      for (const grant of grants) {
        if (
          grant.revoked_at !== null ||
          grant.starts_at > now ||
          (grant.expires_at !== null && grant.expires_at <= now) ||
          !isValidPermission(grant.permission.key)
        ) {
          continue;
        }

        const permission = grant.permission.key as Permission;
        if (grant.effect === "allow") allowed.add(permission);
        if (grant.effect === "deny") denied.add(permission);
      }

      for (const permission of allowed) {
        // O allow individual não reabre uma chave nova bloqueada da fonte admin.
        // Uma concessão independente de outro papel já está em effective.
        const blockedByAdmin = validRoles.some((role) =>
          isAdminRole(role) && !isAdminPermissionAllowedForRole(role, permission),
        );
        if (blockedByAdmin && !effective.has(permission)) continue;
        effective.add(permission);
      }
      // Negação individual sempre vence categoria, complemento e concessão individual.
      for (const permission of denied) {
        effective.delete(permission);
        vigenteDenials.add(permission);
      }
    }

    return {
      roles: [...new Set(validRoles)],
      permissions: [...effective].sort(),
      deniedPermissions: [...vigenteDenials].sort(),
      source: "persistent_rbac",
    };
  }
}
