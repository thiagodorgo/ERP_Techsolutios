import { readScreenGrantPolicy } from "../permissions/individual-grant-policy.js";
import { deriveScreenPermissions } from "../../navigation/screen-access.registry.js";
import { applyFleetProfileDefaults, existingFleetActionsForScreen, restrictFleetToReach } from "../permissions/fleet-profile-policy.js";
import {
  applyFinancialEntriesReverseBornBlock,
  applySettlementReverseBornBlock,
  applyCashOutBornBlock,
  applyLegacyMediaUploadBornBlock,
  applyM01AdminBornBlock,
  applyPresentationBornBlock,
  ADMIN_ROLE_PERMISSIONS_UNGATED,
  isAdminPermissionAllowedForRole,
  isAdminRole,
  isPlatformRole,
  canonicalizePermission,
  isValidPermission,
  isValidRole,
  orgRoleSourceOnlyViolations,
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
  readonly access_policy?: unknown;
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

// M-01 (B-TELAS-PERMISSAO-POR-USUARIO-a) — fonte dos módulos ativos da organização, para derivar o
// padrão de tela (`screen:*`) de papéis modernos que hoje não recebem essas chaves por SQL. Aceita
// valor já resolvido ou Promise. OPCIONAL: ausente = sem derivação (compatível com o construtor
// posicional de 5 argumentos já exercitado pelos testes.)
export type TenantModuleSourceLike = (
  tenantId: string,
) => Promise<readonly string[]> | readonly string[];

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
  readonly targetState?: "active" | "inactive" | "pending_password";
};

// B-SEG-PERM-NOVA-BLOQUEADA (E6) — portão de fonte admin:
//   - passesAdminSourceGate: papel não-admin passa sempre; papel admin só passa a chave que a
//     baseline congelada ou a aprovação nominal (isAdminPermissionAllowedForRole) deixar.
//   - isAllowBlockedForAdmin: o ator tem algum papel admin que herdaria esta chave e de quem o filtro a
//     RETIROU (hoje: reverse × super/platform) — nesse caso o allow individual não reabre a chave. Chave que o
//     papel admin nunca herdou (tela delegated-only) segue o canal individual (EMENDA R7.13-ALLOW).
function passesAdminSourceGate(role: Role, permission: Permission): boolean {
  return !isAdminRole(role) || isAdminPermissionAllowedForRole(role, permission);
}

// Uma grafia persistida divergente não ganha poder por normalização nem chega ao ator como chave inerte.
function isCanonicalPersistedPermission(permission: string): permission is Permission {
  return canonicalizePermission(permission) === permission;
}

const ADMIN_UNGATED_SETS: Readonly<Record<keyof typeof ADMIN_ROLE_PERMISSIONS_UNGATED, ReadonlySet<string>>> = {
  super_admin: new Set(ADMIN_ROLE_PERMISSIONS_UNGATED.super_admin),
  tenant_admin: new Set(ADMIN_ROLE_PERMISSIONS_UNGATED.tenant_admin),
  platform_admin: new Set(ADMIN_ROLE_PERMISSIONS_UNGATED.platform_admin),
};

function isAllowBlockedForAdmin(
  validRoles: readonly Role[],
  permission: Permission,
): boolean {
  return validRoles.some(
    (role) =>
      isAdminRole(role) &&
      ADMIN_UNGATED_SETS[role].has(permission) &&
      !isAdminPermissionAllowedForRole(role, permission),
  );
}

// Tela derivada de módulo e ação também passa pelo portão: chave pós-marco sem aprovação nominal não nasce na conta da
// plataforma. Os perfis da organização seguem derivando (a tela abre para quem tem as ações dela).
function isBornBlockedForPlatform(validRoles: readonly Role[], permission: Permission): boolean {
  return validRoles.some((role) => isPlatformRole(role) && isAdminRole(role) && !isAdminPermissionAllowedForRole(role, permission));
}

export class PersistentAuthorizationService {
  constructor(
    private readonly userRoles: UserRoleRepositoryLike,
    private readonly roles: RoleRepositoryLike,
    private readonly users: UserStatusLookupLike,
    private readonly grants?: UserPermissionGrantRepositoryLike,
    private readonly now: () => Date = () => new Date(),
    private readonly tenantModules?: TenantModuleSourceLike,
    private readonly fleetScope?: (actor: ResolvePersistentAuthorizationInput) => Promise<{ readonly organizationWide: boolean }>,
  ) {}

  async resolveForActor(
    input: ResolvePersistentAuthorizationInput,
    { includeTargetState = false }: { readonly includeTargetState?: boolean } = {},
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
        ...(includeTargetState ? { targetState: user?.status === "active" ? "pending_password" : "inactive" } as const : {}),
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
    const permissionRecords = await Promise.all(
      [...roleEntries.values()].map(async (role) => ({
        role: role.key,
        records: await this.roles.listPermissionsByRoleId(role.id),
      })),
    );
    const basePermissions = uniquePermissions(
      permissionRecords
        .flatMap(({ role, records }) =>
          records
            .map((entry) => entry.permission.key)
            .filter(isCanonicalPersistedPermission)
            .map(
              (key): { role: Role; key: Permission } => ({
                role: role as Role,
                key,
              }),
            ),
        )
        .filter((entry) => passesAdminSourceGate(entry.role, entry.key))
        .map((entry) => entry.key),
    );
    // B-PERM-LEILAO-ENVIO-ADMIN R2 — fonte papel da ORGANIZAÇÃO: só papéis que não são de plataforma.
    const orgRoleSourcePermissions = new Set<string>(
      [...roleEntries.values()].flatMap((role, index) =>
        isPlatformRole(role.key) ? [] : (permissionRecords[index]?.records ?? []).map((entry) => entry.permission.key),
      ),
    );
    // O padrão vale também nas organizações antigas. A fonte de cada papel permanece separada dos complementos.
    const profilePermissions = permissionRecords.flatMap(({ role, records }) => {
      const recorded = records.map(entry => entry.permission.key).filter(isCanonicalPersistedPermission)
        .filter(key => passesAdminSourceGate(role as Role, key));
      return applyFleetProfileDefaults(recorded, [role]).filter(isValidPermission)
        .filter(key => passesAdminSourceGate(role as Role, key));
    });
    const effective = new Set<Permission>(profilePermissions);
    const vigenteDenials = new Set<Permission>();
    const denied = new Set<Permission>();

    if (this.grants) {
      const now = this.now();
      const grants = await this.grants.listByUserForTenant(input.userId, input.tenantId);
      const allowed = new Set<Permission>();

      for (const grant of grants) {
        if (
          grant.revoked_at !== null ||
          grant.starts_at > now ||
          (grant.expires_at !== null && grant.expires_at <= now) ||
          !isCanonicalPersistedPermission(grant.permission.key)
        ) {
          continue;
        }

        const permission = grant.permission.key as Permission;
        const policy = readScreenGrantPolicy(grant.access_policy);
        if (grant.effect === "allow" && !isAllowBlockedForAdmin(validRoles, permission)) {
          allowed.add(permission);
          if (policy) {
            for (const key of policy.allow) if (!isAllowBlockedForAdmin(validRoles, key)) allowed.add(key);
            for (const key of policy.deny) denied.add(key);
          }
        }
        if (grant.effect === "deny") {
          denied.add(permission);
          for (const key of policy?.deny ?? []) denied.add(key);
        }
      }

      for (const permission of allowed) {
        effective.add(permission);
        for (const action of existingFleetActionsForScreen(permission, basePermissions, validRoles)) {
          if (isValidPermission(action)) effective.add(action);
        }
      }
    }

    // B-LEG-M05-08a (EMENDA 2): born-block ABSOLUTO sobre o efetivo FINAL (papéis + união + grants allow), uma
    // única aplicação, antes do laço de deny. Papel misto não contorna; o deny individual continua vencendo.
    const unblocked = new Set<string>(
      applyM01AdminBornBlock(
        applyLegacyMediaUploadBornBlock(
          applyCashOutBornBlock(
            applySettlementReverseBornBlock(
              applyFinancialEntriesReverseBornBlock(applyPresentationBornBlock([...effective], validRoles), validRoles),
              validRoles,
            ),
            validRoles,
          ),
          validRoles,
        ),
        validRoles,
      ),
    );
    for (const permission of [...effective]) {
      if (!unblocked.has(permission)) effective.delete(permission);
    }
    // B-PERM-LEILAO-ENVIO-ADMIN R2 — plataforma só envia lote pela fonte papel da organização (Q-LEILAO-2).
    for (const permission of orgRoleSourceOnlyViolations([...effective], validRoles, orgRoleSourcePermissions)) effective.delete(permission as Permission);
    // Negação individual sempre vence categoria, complemento e concessão individual.
    for (const permission of denied) {
      effective.delete(permission);
      vigenteDenials.add(permission);
    }

    // M-01 (B-TELAS-PERMISSAO-POR-USUARIO-a) — padrão de tela derivado de módulo ativo + ação do
    // papel, aplicado DEPOIS do laço de deny: deriva sobre o conjunto de AÇÕES já limpo e descarta
    // qualquer chave de tela que esteja negada individualmente. `allow` de tela não entra aqui (ação
    // e módulo não são concedidos por derivação).
    if (this.tenantModules) {
      const activeModules = await this.tenantModules(input.tenantId);
      for (const key of deriveScreenPermissions([...effective], activeModules)) {
        if (isValidPermission(key) && !denied.has(key) && !isBornBlockedForPlatform(validRoles, key as Permission)) {
          effective.add(key as Permission);
        }
      }
    }

    // O alcance é o persistido da mesma organização, depois dos grants e da derivação. Ausência fecha as áreas sem pátio.
    const scope = this.fleetScope ? await this.fleetScope(input) : { organizationWide: false };
    const scopedPermissions = restrictFleetToReach([...effective], scope.organizationWide).filter(isValidPermission);
    return {
      roles: [...new Set(validRoles)],
      permissions: scopedPermissions.sort(),
      deniedPermissions: [...vigenteDenials].sort(),
      source: "persistent_rbac",
      ...(includeTargetState ? { targetState: "active" } as const : {}),
    };
  }
}
