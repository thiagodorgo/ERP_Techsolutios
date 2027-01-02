import type { Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "../../../database/prisma.js";
import { setTenantRlsContext, withTenantRls, withTenantRlsBudget } from "../../../database/rls.js";
import { AuthSessionRepository } from "../../auth/repositories/auth-session.repository.js";
import { IdentityLinkEventRepository } from "../../auth/repositories/identity-link-event.repository.js";
import { IdentityLinkRepository } from "../../auth/repositories/identity-link.repository.js";
import {
  LocalAuthCredentialRepository,
  type ShareableLocalAuthCredential,
} from "../../auth/repositories/local-auth-credential.repository.js";
import {
  liveMarks, lockEconomicGroup, lockGroupTenants, resolveManagerOrigin, resolvePlatformTenantId,
} from "../../subscription-billing/economic-groups/economic-group-manager-origin.js";
import { GroupManagerRepositoryError } from "../../subscription-billing/economic-groups/economic-group-managers.repository.js";
import { revokeTrustedBrowsers } from "../../auth/repositories/trusted-browser-revocation.js";
import { normalizePairIdentity } from "../../auth/services/identity-resolver.js";
import { EnterpriseAuditLogService } from "../audit/audit-log.service.js";
import {
  AuditLogRepository,
  RoleRepository,
  TenantRepository,
  UserRepository,
  UserRoleRepository,
} from "../repositories/index.js";
import { hasRecordedAccessScope, resolveCanonicalUserAccessScopes } from "../repositories/user-access-scope.repository.js";
import {
  assertWriterCoversTarget,
  assertWriterMayGrant,
  assertWriterMayTouchTarget,
  assertWriterSeesTarget,
  readWriterAndTargetReach,
} from "../access-scope/effective-reach.js";
import { hasYardModule, provisionYardChecklistTemplates, type YardProvisioner } from "../../checklists/yard-checklist.provisioning.js";
import { canManageUserTarget, isSamePerson, type UserAccessScopeRequest } from "../access-scope/user-access-scope.js";
import { assertNotLiveGroupManager } from "../services/group-manager-guard.js";
import { toPersistedScopeRow } from "../services/user-access-scope.service.js";
import { ORGANIZATION_VIEW_ROLE, assertAssignableRole, isValidRole, validateRole, type Role } from "../permissions/catalog.js";
import {
  TENANT_ADMIN_ROLE,
  assertOrganizationViewTargetBelowActor,
  assertRoleAssignmentWithinHierarchy,
  assertRoleSnapshot,
  hasSameRoleKeys,
  assertSelfChangeAllowed,
  assertScheduledExitAdminCoverage,
  assertTargetBelowActor,
  assertTenantAdminAssignmentAllowed,
  lastTenantAdminError,
  lastOrgWideAdminError,
  countOtherActiveOrgWideAdmins,
  permissionKeysByRole,
  removesActiveTenantAdmin,
} from "../services/tenant-admin-guard.js";
import { toUserAuditSnapshot } from "../services/user-audit-snapshot.js";
import {
  confirmAccessGrant,
  confirmCreation,
  insertCancelledCreation,
  openCreationLog,
} from "../services/user-creation-log.js";
import {
  EmailInGroupError,
  LoginAmbiguousInGroupError,
  LoginNotFoundInGroupError,
  loginOriginsOf,
  probeGroupPeers,
} from "../services/group-peer-probe.js";
import { isGrantOutsideGroup as checkGrantOutsideGroup } from "../services/grant-group-guard.js";
import {
  CoreSaasError,
  type AuditEvent,
  type CreateTenantInput,
  type CreateUserInput,
  type GrantedUserAccess,
  type GrantUserAccessInput,
  type InternalGroupManagerAccessInput,
  type InitialCredentialInput,
  type ListTenantOptions,
  type Tenant,
  type TenantStatus,
  type User,
  type UserStatus,
} from "../types/core-saas.types.js";
import type {
  AsyncCoreSaasStore,
  CreatePersistentAuditEventInput,
  SetOrganizationViewPersistenceInput,
  UpdateUserPersistenceInput,
} from "./async-core-saas.store.js";

type PrismaTenant = Awaited<ReturnType<TenantRepository["create"]>>;
type PrismaUser = NonNullable<Awaited<ReturnType<UserRepository["findByIdForTenant"]>>>;
type PrismaAuditLog = Awaited<ReturnType<AuditLogRepository["create"]>>;

// B-APP-ORG-2S (S1) — orcamento da transacao da criacao: espera por conexao, duracao da transacao
// e timeouts locais de trava/statement. Estourar o lock (a outra criacao do mesmo e-mail segurando
// a linha 'em_curso') vira 503 `creation_unavailable` (K14) e nada muda.
export const USER_CREATION_BUDGET = {
  maxWait: 5_000,
  timeout: 15_000,
  lockTimeoutMs: 2_000,
  statementTimeoutMs: 5_000,
} as const;

// -----------------------------------------------------------------------------------------------
// B-USUARIOS-POR-PATIO F2 — o alcance gravado na criação e no "dar acesso". Só empresa inteira, filial e pátio (equipe
// e autoridade ficam para a edição); recursos de outra organização ou inexistentes respondem 422 scope_not_available,
// sem dizer qual dos dois. Todo acesso fica dentro do próprio callback de `withTenantRlsBudget` — nenhuma chave T13.
// -----------------------------------------------------------------------------------------------
const CREATION_SCOPE_TYPES = new Set<"ORGANIZATION" | "BRANCH" | "YARD" | "YARD_GROUP">(["ORGANIZATION", "BRANCH", "YARD", "YARD_GROUP"]);

function scopeTypeNotAllowed(): CoreSaasError {
  return new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "scope_type_not_allowed", "Na criação, o alcance aceita somente empresa inteira, filial, pátio ou grupo de pátios.");
}

function scopeNotAvailableError(): CoreSaasError {
  return new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "scope_not_available", "O pátio, a filial ou o grupo de pátios indicado não está disponível nesta organização.");
}

function accessScopeRequiredError(): CoreSaasError {
  return new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "access_scope_required", "A pessoa precisa ter onde trabalhar: empresa inteira, filial ou pátio.");
}

async function prepareInitialAccessScopeRows(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  scopes: readonly UserAccessScopeRequest[],
): Promise<Prisma.UserAccessScopeCreateManyInput[]> {
  const rows: Prisma.UserAccessScopeCreateManyInput[] = [];
  const yardIds = new Set<string>();
  const branchIds = new Set<string>();
  const yardGroupIds = new Set<string>();
  for (const scope of scopes) {
    if (!CREATION_SCOPE_TYPES.has(scope.scopeType as "ORGANIZATION" | "BRANCH" | "YARD" | "YARD_GROUP")) throw scopeTypeNotAllowed();
    rows.push({
      tenant_id: tenantId,
      user_id: userId,
      ...toPersistedScopeRow(scope),
      created_by: userId,
      updated_by: userId,
    });
    if (scope.scopeType === "YARD" && scope.resourceId) yardIds.add(scope.resourceId);
    if (scope.scopeType === "BRANCH" && scope.resourceId) branchIds.add(scope.resourceId);
    if (scope.scopeType === "YARD_GROUP" && scope.resourceId) yardGroupIds.add(scope.resourceId);
  }
  if (yardIds.size > 0) {
    const found = await tx.yard.count({ where: { tenant_id: tenantId, id: { in: [...yardIds] } } });
    if (found < yardIds.size) throw scopeNotAvailableError();
  }
  if (branchIds.size > 0) {
    const found = await tx.branch.count({ where: { tenant_id: tenantId, id: { in: [...branchIds] } } });
    if (found < branchIds.size) throw scopeNotAvailableError();
  }
  // F8 — grupo inexistente, de outra organização ou desativado nunca concede nada (falha fechada): a MESMA recusa
  // do pátio/filial, contada pelo tenant e pelo `active`. Sem FOR SHARE (leitura típica, dentro de withTenantRls).
  if (yardGroupIds.size > 0) {
    const found = await tx.yardGroup.count({ where: { tenant_id: tenantId, id: { in: [...yardGroupIds] }, active: true } });
    if (found < yardGroupIds.size) throw scopeNotAvailableError();
  }
  return rows;
}

export class PrismaCoreSaasStore implements AsyncCoreSaasStore {
  constructor(
    private readonly prismaClient: PrismaClient = prisma,
    private readonly tenants = new TenantRepository(),
    private readonly users = new UserRepository(),
    private readonly roles = new RoleRepository(),
    private readonly userRoles = new UserRoleRepository(),
    private readonly auditLogs = new AuditLogRepository(),
    private readonly provisionYardChecklists: YardProvisioner = provisionYardChecklistTemplates,
  ) {}

  async createTenant(input: CreateTenantInput): Promise<Tenant> {
    return this.prismaClient.$transaction(async (tx) => {
      const txTenants = new TenantRepository(tx);
      const txAudit = new AuditLogRepository(tx);

      const tenant = await txTenants.create({
        name: input.name,
        slug: createTenantSlug(input.name),
        status: input.status ?? "active",
        // Ω-ACESSO — persiste os módulos provisionados (antes ficavam só em memória; prisma perdia).
        modules: input.modules ?? [],
      });

      await setTenantRlsContext(tx, tenant.id);

      // Audit recorded inside the same transaction — if audit fails, tenant creation rolls back.
      // actor_user_id is null because tenant creation precedes any user-based auth.
      await new EnterpriseAuditLogService(txAudit).record({
        tenantId: tenant.id,
        actorId: null,
        actorType: "system",
        action: "tenant.created",
        resourceType: "tenant",
        resourceId: tenant.id,
        outcome: "success",
        severity: "info",
      });

      if (hasYardModule(input.modules)) await this.provisionYardChecklists(tx, { tenantId: tenant.id, actorUserId: null, trigger: "organization_created" }); // PROV-GANCHO-CRIACAO

      return mapTenantFromPrisma(tenant);
    });
  }

  async findTenantById(tenantId: string): Promise<Tenant | undefined> {
    const tenant = await this.tenants.findById(tenantId);

    return tenant ? mapTenantFromPrisma(tenant) : undefined;
  }

  async listTenants(options: ListTenantOptions = {}): Promise<Tenant[]> {
    const tenants = options.status
      ? await this.tenants.listByStatus(options.status)
      : await this.tenants.listAll();

    return tenants.map(mapTenantFromPrisma);
  }

  async listTenantsForTenant(
    tenantId: string,
    options: ListTenantOptions = {},
  ): Promise<Tenant[]> {
    const tenants = await this.tenants.listForTenant(tenantId);

    return tenants
      .filter((tenant) => !options.status || tenant.status === options.status)
      .map(mapTenantFromPrisma);
  }

  async createUser(input: CreateUserInput, credential?: InitialCredentialInput): Promise<User> {
    if (input.firstManagerScope && !input.roles.includes(TENANT_ADMIN_ROLE)) {
      throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "first_manager_scope_requires_admin", "Organization-wide scope at creation requires the administrator role.");
    }

    return withTenantRlsBudget(this.prismaClient, input.tenantId, USER_CREATION_BUDGET, async (tx) => {
      const txUsers = new UserRepository(tx);
      const txRoles = new RoleRepository(tx);
      const txUserRoles = new UserRoleRepository(tx);
      const txAudit = new AuditLogRepository(tx);

      // Step 0 (B-SEG-ADMIN-ESCOPO): a TRAVA DA ORGANIZAÇÃO, a mesma linha e o mesmo modo de `updateUser` (FOR NO KEY
      // UPDATE não segura as inserções que referenciam a organização). Vem antes de qualquer gravação, na ordem de
      // `updateUser`: quem espera aqui ainda não segura nada da organização.
      if (input.firstManagerScope) {
        await tx.$queryRaw`SELECT id FROM "tenants" WHERE id = ${input.tenantId}::uuid FOR NO KEY UPDATE`;
      }

      // B-APP-ORG-2S (S1) — a trava do e-mail unico no grupo: primeira gravacao e a linha 'em_curso'
      // (o indice unico parcial segura a outra criacao do mesmo e-mail), depois a volta patio a patio.
      const creationSeq = await openCreationLog(tx, input);
      const peers = await probeGroupPeers(tx, input);

      if (peers.users > 0) throw new EmailInGroupError();

      // Step 1: create user record
      const user = await txUsers.createWithRoleAssignments({
        tenant_id: input.tenantId,
        branch_id: input.branchIds?.[0] ?? null,
        name: input.name,
        email: input.email,
        status: input.status ?? "active",
        ...(input.cpf !== undefined ? { document_key: input.cpf } : {}), // USR-PATIO:cpf-na-criacao
      });
      await confirmCreation(tx, input, creationSeq, user.id);

      // Step 2: assign roles — if any fail, the whole transaction rolls back (no orphaned user)
      for (const role of input.roles.map((value) => validateRole(value))) {
        const roleRecord = await txRoles.findByKeyForTenant(role, input.tenantId);

        if (!roleRecord) {
          throw new Error(`Role is not assignable to tenant: ${role}`);
        }

        await txUserRoles.assignRole({
          tenant_id: input.tenantId,
          user_id: user.id,
          role_id: roleRecord.id,
          branch_id: input.branchIds?.[0] ?? null,
        });
      }

      // Step 2a (B-SEG-ADMIN-ESCOPO): o primeiro administrador da organização nasce com alcance na organização inteira.
      // A trava do passo 0 enfileira duas criações simultâneas: a segunda só conta depois que a primeira confirmou.
      // `created_by`/`updated_by` são o próprio usuário novo, porque a chave estrangeira exige alguém da organização;
      // quem criou de fato, na plataforma, vai na auditoria abaixo. (Do 2º administrador em diante, o console exige a
      // escolha explícita `accessScope` e a linha nasce no passo 2a-ter, por `input.scopes`, na mesma transação; a
      // leitura "sem linha vale empresa inteira" fica só para conta antiga, até a trava de subida da emenda D-DONO-2312.)
      let grantedOrganizationScope = false;
      if (input.firstManagerScope) {
        const activeOrganizationManagers = await tx.userAccessScope.count({
          where: { tenant_id: input.tenantId, scope_type: "ORGANIZATION", user: { status: "active" } },
        });

        if (activeOrganizationManagers === 0) {
          await tx.userAccessScope.create({
            data: {
              tenant_id: input.tenantId,
              user_id: user.id,
              scope_type: "ORGANIZATION",
              created_by: user.id,
              updated_by: user.id,
            },
          });
          grantedOrganizationScope = true;
        }
      }

      // Step 2a-ter (B-USUARIOS-POR-PATIO F2): o alcance pedido na criação é conferido e gravado na MESMA transação.
      // A exigência se confere pela LINHA GRAVADA (não pelo alcance calculado): sem empresa inteira, filial nem pátio,
      // a pessoa não nasce — vale para todo autor, inclusive o administrador (emenda D-DONO-2312-ADMINISTRADOR-SO-NASCE-COM-CRITERIO).
      const initialScopeRows = await prepareInitialAccessScopeRows(tx, input.tenantId, user.id, input.scopes ?? []);
      await txUsers.createInitialAccessScopes(initialScopeRows); // USR-PATIO:grava-alcance-inicial
      const recordedScopeCount = await tx.userAccessScope.count({ where: { tenant_id: input.tenantId, user_id: user.id } }); // USR-PATIO:nasce-com-alcance

      // Step 2a-bis (B-DEPLOY-ACESSOS-INICIAIS F6): administrador sem alcance vale empresa inteira, e filial dá os pátios
      // dela. Quem é restrito não cria pessoa que alcance mais que ele; a recusa desfaz a criação.
      await assertWriterCoversTarget(tx, { tenantId: input.tenantId, actorUserId: input.actorUserId, targetUserId: user.id });
      // F8 — grupo de pátios na criação: só quem vê a empresa inteira concede (o grupo cresce com pátios futuros, e o
      // restrito nunca alcança o grupo inteiro). A recusa é a de sempre, e nada do que o passo acima gravou fica.
      const groupAtCreation = (input.scopes ?? []).filter((scope) => scope.scopeType === "YARD_GROUP");
      if (groupAtCreation.length > 0) {
        const groupReach = await readWriterAndTargetReach(tx, { tenantId: input.tenantId, actorUserId: input.actorUserId, targetUserId: user.id });
        assertWriterMayGrant(groupReach, groupAtCreation);
      }
      // Só depois da conferência de quem cria: o restrito recebe a recusa de permissão, não a de dado que faltou.
      if (recordedScopeCount === 0 && !input.firstManagerScope) throw accessScopeRequiredError();

      // Step 2b (B-O6R-01 §3.4): identidade global + vínculo explícito + evento 'backfill' na
      // MESMA transação da criação do usuário. O create() do vínculo é seguro aqui porque o
      // store roda dentro de withTenantRls (GUC de tenant posto quando o RETURNING é avaliado);
      // os INSERTs de identidade e de evento vão pelo caminho SEM RETURNING (§3.1).
      await normalizePairIdentity(tx, input.tenantId, user.id);

      // Step 2c (B-USERS-ACESSO-SEG, S2 — Achado 1): a credencial local do usuário novo, na MESMA transação
      // (falhou a criação, não sobra credencial; falhou a credencial, não sobra usuário). Só o hash da senha
      // PROVISÓRIA chega aqui, com a marca "trocar no próximo acesso" (P1) ligada; o GUC da organização já
      // está posto (withTenantRls).
      if (credential) {
        await new LocalAuthCredentialRepository(tx).upsertTemporaryPassword({
          tenant_id: input.tenantId,
          user_id: user.id,
          email: input.email,
          password_hash: credential.passwordHash,
          password_algorithm: credential.passwordAlgorithm,
        });
      }

      // Step 3: resolve actor within the same transaction (sees the user created above)
      const actorId = isUuid(input.actorUserId ?? "")
        ? (
            await tx.user.findFirst({
              where: { id: input.actorUserId!, tenant_id: input.tenantId },
              select: { id: true },
            })
          )?.id ?? null
        : null;

      // Step 4: audit inside the transaction — if audit fails, user and roles roll back
      await new EnterpriseAuditLogService(txAudit).record({
        tenantId: input.tenantId,
        actorId,
        actorType: actorId ? "user" : "system",
        action: "user.created",
        resourceType: "user",
        resourceId: user.id,
        outcome: "success",
        severity: "info",
        metadata: {
          email: user.email,
          roleCount: input.roles.length,
          branchCount: input.branchIds?.length ?? 0,
          // S2/S8: só o FATO de que nasceu uma credencial provisória — nunca a senha nem o hash.
          temporaryCredential: credential !== undefined,
          // B-SEG-ADMIN-ESCOPO — o alcance total que nasceu aqui e quem, na plataforma, criou o administrador.
          accessScope: grantedOrganizationScope || (input.platformActorUserId && initialScopeRows.some((scope) => scope.scope_type === "ORGANIZATION")) ? "ORGANIZATION" : undefined,
          platformActorUserId: input.platformActorUserId,
        },
      });

      const savedUser = await txUsers.findByIdForTenant(user.id, input.tenantId);

      return mapUserFromPrisma(savedUser ?? user);
    });
  }

  async grantAccess(input: GrantUserAccessInput): Promise<GrantedUserAccess> {
    return withTenantRlsBudget(this.prismaClient, input.tenantId, USER_CREATION_BUDGET, (tx) =>
      grantAccessInTransaction(tx, { ...input, asGroupManager: false }));
  }

  // B-APP-ORG-2S (S1) — o registro do perdedor, em transacao curta propria: linha 'cancelado' com
  // numero maior que o do vencedor e a auditoria do patio que tentou. Nunca guarda o patio vencedor.
  async recordCancelledCreation(tenantId: string, email: string, actorUserId?: string): Promise<void> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      await insertCancelledCreation(tx, { tenantId, email, actorUserId }, "email_in_group");

      const actorId = isUuid(actorUserId ?? "")
        ? (
            await tx.user.findFirst({
              where: { id: actorUserId!, tenant_id: tenantId },
              select: { id: true },
            })
          )?.id ?? null
        : null;

      await new EnterpriseAuditLogService(new AuditLogRepository(tx)).record({
        tenantId,
        actorId,
        actorType: actorId ? "user" : "system",
        action: "user.created",
        resourceType: "user",
        resourceId: null,
        outcome: "denied",
        severity: "warning",
        metadata: { email },
      });
    });
  }

  // B-APP-ORG-2S-c (SC, X6) — o par `concessao` cuja origem saiu do grupo, lido sob o contexto do
  // próprio pátio. Só leitura: o desfecho (inativar, revogar, auditar) acontece na guarda, no uso.
  async isGrantOutsideGroup(tenantId: string, userId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      return checkGrantOutsideGroup(tx, tenantId, userId);
    });
  }

  async updateUser(input: UpdateUserPersistenceInput): Promise<User> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const txUsers = new UserRepository(tx);
      const txRoles = new RoleRepository(tx);
      const txUserRoles = new UserRoleRepository(tx);
      const txAudit = new AuditLogRepository(tx);

      // Step 0 (B-USERS-ACESSO-SEG, S3/S5): a TRAVA DA ORGANIZAÇÃO. Toda mudança de status ou de papéis
      // passa pela linha da organização em `tenants` (FOR NO KEY UPDATE, o mesmo mutex do
      // cycle-count-prisma.repository.ts: não conflita com o KEY SHARE das FKs para `tenants`, e
      // `tenants` não tem RLS). Dois rebaixamentos, ou uma desativação e um rebaixamento, da mesma
      // organização ficam em fila: quem chega depois relê o estado JÁ gravado pelo primeiro. Uma trava
      // sobre as linhas de `user_role_assignments` não bastaria (Achado 4 da crítica): o rebaixamento
      // apaga e recria o vínculo, e a linha recriada não estaria travada nem visível ao statement que
      // contasse junto com a trava.
      // B-HIER-SUPERIOR: renomear também entra na fila, porque a posição do alvo decide os três atos.
      await tx.$queryRaw`SELECT id FROM "tenants" WHERE id = ${input.tenantId}::uuid FOR NO KEY UPDATE`;
      // B-DEPLOY-ACESSOS-INICIAIS (F6) — a mesma linha que a troca de alcance trava: dar perfil e esvaziar o alcance da
      // mesma pessoa, ao mesmo tempo, ficam em fila, e o segundo já mede o que o primeiro gravou.
      await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.userId}::uuid FOR NO KEY UPDATE`;

      // O estado ATUAL, lido DEPOIS da trava e num statement próprio (em READ COMMITTED, snapshot
      // novo: enxerga o commit de quem estava na frente da fila). Também é o "antes" da auditoria.
      const current = await tx.user.findFirst({
        where: { id: input.userId, tenant_id: input.tenantId },
        select: {
          name: true,
          status: true,
          role_assignments: {
            select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } },
          },
          permission_grants: { where: { effect: "allow", revoked_at: null }, select: { permission: { select: { key: true } } } },
          // Quem age, na mesma leitura: o que os perfis dele dão nesta organização e o que lhe foi negado.
          tenant: {
            select: {
              users: {
                where: { id: { in: isUuid(input.actorUserId ?? "") ? [input.actorUserId!] : [] } },
                select: {
                  role_assignments: { select: { role: { select: { role_permissions: { select: { permission: { select: { key: true } } } } } } } },
                  permission_grants: { where: { effect: "deny", revoked_at: null }, select: { permission: { select: { key: true } } } },
                },
              },
            },
          },
        },
      });

      if (!current) {
        throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", `User not found: ${input.userId}`);
      }

      const currentRoles = mapRoleAssignmentsFromPrisma(current.role_assignments);
      const currentState = { status: current.status, isTenantAdmin: currentRoles.includes(TENANT_ADMIN_ROLE) };
      const nextState = {
        status: input.status ?? current.status,
        isTenantAdmin:
          input.roles !== undefined ? input.roles.includes(TENANT_ADMIN_ROLE) : currentState.isTenantAdmin,
      };

      assertSelfChangeAllowed({
        isSelf: isSamePerson(input.actorUserId, input.userId),
        requestedStatus: input.status,
        current: currentState,
        next: nextState,
      });

      assertTenantAdminAssignmentAllowed({ actorRoles: input.actorRoles, currentRoles, nextRoles: input.roles });
      assertRoleAssignmentWithinHierarchy({ actorRoles: input.actorRoles, currentRoles, nextRoles: input.roles });

      // B-HIER-SUPERIOR — o poder do alvo pelas mesmas duas fontes da redefinição de senha: as permissões dos perfis
      // dele nesta organização e as concessões individuais não revogadas (vencida ou negada ainda conta). As chaves
      // de perfil vão CRUAS, como na senha: perfil fora do catálogo vale como administrador, em vez de sumir da conta.
      const targetPermissionKeys = [
        ...current.role_assignments.flatMap(({ role }) => role.role_permissions.map(({ permission }) => permission.key)),
        ...current.permission_grants.map(({ permission }) => permission.key),
      ];
      // O alcance de quem age e o da pessoa, lidos uma vez sob a trava: decidem a exceção do cargo, logo abaixo, e se a
      // pessoa cabe no alcance de quem age.
      const writerAndTarget = { tenantId: input.tenantId, actorUserId: input.actorUserId, targetUserId: input.userId };
      const reach = await readWriterAndTargetReach(tx, writerAndTarget);
      const targetWithinActorReach = reach !== undefined && canManageUserTarget(reach.writer, reach.target, reach.sameUser);
      // B-DEVADMUNICO-2412 (item 6) — quem saiu da vista de quem escreve responde como o inexistente (404) ANTES de
      // qualquer recusa de cargo, de último administrador ou de escrita: o alcance é lido uma vez sob a trava e não
      // muda dentro da transação.
      assertWriterSeesTarget(reach, input.userId);
      assertTargetBelowActor({ actorHeldPermissionKeys: permissionKeysByRole(current.tenant.users), targetWithinActorReach, actorRoles: input.actorRoles, isSelf: isSamePerson(input.actorUserId, input.userId), currentRoles: current.role_assignments.map(({ role }) => role.key), heldPermissionKeys: targetPermissionKeys, changesName: input.name !== undefined && input.name !== current.name, changesStatus: nextState.status !== current.status, nextRoles: input.roles });

      if (removesActiveTenantAdmin(currentState, nextState)) {
        // Os OUTROS administradores ATIVOS, contados num statement próprio DEPOIS da trava (nunca junto
        // com ela: o EvalPlanQual reavaliaria com o snapshot antigo e não veria a linha recriada por quem
        // estava na frente). Papel por CHAVE (`tenant_admin`), qualquer que seja a linha (global ou da
        // organização). Sob o GUC desta transação, `users` e `user_role_assignments` só mostram a
        // organização do ator.
        const [admins] = await tx.$queryRaw<Array<{ count: number }>>`
          SELECT count(DISTINCT u.id)::int AS count
          FROM users u
          JOIN user_role_assignments ura ON ura.tenant_id = u.tenant_id AND ura.user_id = u.id
          JOIN roles r ON r.id = ura.role_id
          WHERE u.tenant_id = ${input.tenantId}::uuid
            AND u.status = 'active'
            AND r.key = ${TENANT_ADMIN_ROLE}
            AND u.id <> ${input.userId}::uuid
        `;

        if ((admins?.count ?? 0) === 0) {
          throw lastTenantAdminError();
        }
      }

      // B-DEVADMUNICO-2412 (item 1-2) — tirar o perfil ou desativar a última pessoa que administra a empresa inteira
      // também é recusa, mesmo quando sobram administradores restritos a pátios. Roda sob a mesma trava da organização.
      const removesOrgWideAdmin =
        currentState.status === "active" &&
        currentState.isTenantAdmin &&
        (reach?.target.organizationWide ?? false) &&
        (nextState.status !== "active" || !nextState.isTenantAdmin);
      if (removesOrgWideAdmin && (await countOtherActiveOrgWideAdmins(tx, input.tenantId, input.userId)) === 0) {
        throw lastOrgWideAdminError();
      }

      // B-DEPLOY-ACESSOS-INICIAIS (F6) — renomear, desativar, reativar ou trocar o perfil só de quem não alcança mais que o
      // autor. Vem depois das recusas por cargo e da recusa do último administrador, que têm motivo próprio.
      assertWriterMayTouchTarget(reach, input.userId); // USR-PATIO:cabe
      if (removesOrgWideAdmin) {
        await assertScheduledExitAdminCoverage(tx, input.tenantId, [input.userId]);
      }

      const rolesChanged = input.roles !== undefined && !hasSameRoleKeys(currentRoles, input.roles);
      const changesProfile = rolesChanged || nextState.status !== current.status ||
        (input.name !== undefined && input.name !== current.name);
      if (changesProfile || input.actor === undefined) {
        const writer = { ...writerAndTarget, actor: input.actor, actorRoles: input.actorRoles };
        await assertNotLiveGroupManager(tx, writer);
      }

      if (!currentState.isTenantAdmin && nextState.isTenantAdmin) {
        const scopes = await resolveCanonicalUserAccessScopes(tx, input.userId, input.tenantId);
        if (!hasRecordedAccessScope(scopes)) throw accessScopeRequiredError();
      }

      assertRoleSnapshot(input.expectedRoles, currentRoles);

      // Step 1: update scalar profile fields (name/status) when provided.
      if (input.name !== undefined || input.status !== undefined) {
        await txUsers.updateProfile(input.userId, {
          name: input.name,
          status: input.status,
        });
      }

      // Step 1b (B-USERS-ACESSO-SEG, Achado 3): desativar revoga, NA MESMA transação, todas as
      // sessões ativas do par (organização, usuário). O GUC de tenant já está na organização do par
      // (withTenantRls acima), a condição que o repositório exige para não afetar zero linhas sem
      // erro. A renovação passa a recusar por revogação, e a sessão some da lista de ativas.
      // B-USERS-SEG-DESATIVADO (P2 = a, A6): trocar o CONJUNTO de papéis também revoga — a pessoa entra de novo
      // e recebe o perfil novo, e o portão recusa o token antigo na próxima requisição. Renomear, ou mandar os
      // mesmos papéis em outra ordem (o formulário da web manda `roles` sempre), não revoga.
      // B-MFA-CONFIAR-30 — só a desativação cancela os navegadores de confiança; trocar de perfil, não.
      if (input.status === "inactive") {
        await revokeTrustedBrowsers(tx, { tenantId: input.tenantId, userId: input.userId, reason: "user_deactivated", now: new Date() });
      }
      const revokedSessions =
        input.status === "inactive" || rolesChanged
          ? (await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(input.userId, input.tenantId))
              .count
          : undefined;

      // Step 2: replace role assignments when roles were provided. Clearing then
      // reassigning keeps the set exactly equal to the requested roles.
      if (input.roles !== undefined) {
        await txUserRoles.removeAllForUser(input.userId, input.tenantId);

        for (const role of input.roles) {
          const roleRecord = await txRoles.findByKeyForTenant(role, input.tenantId);

          if (!roleRecord) {
            throw new Error(`Role is not assignable to tenant: ${role}`);
          }

          await txUserRoles.assignRole({
            tenant_id: input.tenantId,
            user_id: input.userId,
            role_id: roleRecord.id,
            branch_id: null,
          });
        }
      }

      // Step 2-bis (B-DEPLOY-ACESSOS-INICIAIS F6): dar perfil não deixa a pessoa alcançar mais que quem gravou. Nome e
      // situação não mudam o alcance: para eles basta a conta feita antes. Tirar perfil também não aumenta o de ninguém.
      const addsRole = input.roles?.some((role) => !currentRoles.includes(role)) ?? false; // USR-PATIO:so-se-acrescenta
      if (addsRole || (input.status === "active" && current.status !== "active")) await assertWriterCoversTarget(tx, writerAndTarget);
      assertWriterSeesTarget(reach, input.userId); // USR-PATIO:ainda-ve

      // Step 3: audit inside the transaction — if audit fails, the update rolls back.
      const actorId = isUuid(input.actorUserId ?? "")
        ? (
            await tx.user.findFirst({
              where: { id: input.actorUserId!, tenant_id: input.tenantId },
              select: { id: true },
            })
          )?.id ?? null
        : null;

      const savedUser = await txUsers.findByIdForTenant(input.userId, input.tenantId);

      if (!savedUser) {
        throw new Error(`User not found after update: ${input.userId}`);
      }

      const updatedUser = mapUserFromPrisma(savedUser);

      // B-USERS-ACESSO-SEG (S8) — antes/depois por LISTA PERMITIDA (nome, status, papéis), mais a
      // contagem de sessões revogadas quando houve desativação. Nada de e-mail nem de credencial.
      await new EnterpriseAuditLogService(txAudit).record({
        tenantId: input.tenantId,
        actorId,
        actorType: actorId ? "user" : "system",
        action: "user.updated",
        resourceType: "user",
        resourceId: input.userId,
        outcome: "success",
        severity: "info",
        metadata: {
          before: toUserAuditSnapshot({ name: current.name, status: current.status, roles: currentRoles }),
          after: toUserAuditSnapshot(updatedUser),
          ...(revokedSessions !== undefined ? { revoked_sessions: revokedSessions } : {}),
        },
      });

      return updatedUser;
    });
  }

  // B-USERS-CONCESSAO-PAINEL (§2.3) — a concessão ESTREITA: acrescenta ou retira UM vínculo, o do papel
  // `organization_view`, e nada mais. Não chama `updateUser`: aquele caminho regrava o conjunto inteiro, e um conjunto
  // lido fora da trava poderia devolver um papel acabado de retirar por outro superior (escalada por corrida).
  async setOrganizationView(input: SetOrganizationViewPersistenceInput): Promise<User> {
    return withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const txUsers = new UserRepository(tx);
      const txRoles = new RoleRepository(tx);
      const txUserRoles = new UserRoleRepository(tx);
      const txAudit = new AuditLogRepository(tx);

      // Passo 2: a MESMA trava da organização do `updateUser` (FOR NO KEY UPDATE em `tenants`). Uma concessão e um PATCH
      // de papéis da mesma organização ficam em fila, e quem chega depois relê o que o primeiro gravou.
      await tx.$queryRaw`SELECT id FROM "tenants" WHERE id = ${input.tenantId}::uuid FOR NO KEY UPDATE`; // B-USERS-CONCESSAO:trava

      // Passo 3: o usuário, lido DEPOIS da trava, por (organização, id) e sob a RLS da organização do claim. Id que não é
      // uuid, inexistente ou de outra organização: o MESMO 404.
      const current = isUuid(input.userId) ? await txUsers.findByIdForTenant(input.userId, input.tenantId) : null;

      if (!current) {
        throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", `User not found: ${input.userId}`);
      }

      const writer = {
        tenantId: input.tenantId,
        actor: input.actor,
        actorUserId: input.actorUserId,
        actorRoles: input.actorRoles,
        targetUserId: current.id,
      };
      assertWriterSeesTarget(await readWriterAndTargetReach(tx, writer), current.id);

      // Passo 3-bis: a hierarquia, com o poder do alvo pelas mesmas duas fontes da redefinição de senha (as permissões dos
      // perfis dele e as concessões individuais não revogadas). As chaves de perfil vão CRUAS: a desconhecida falha fechada.
      const power = await tx.user.findFirst({
        where: { id: input.userId, tenant_id: input.tenantId },
        select: {
          role_assignments: { select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } } },
          permission_grants: { where: { effect: "allow", revoked_at: null }, select: { permission: { select: { key: true } } } },
        },
      });
      assertOrganizationViewTargetBelowActor({
        actorRoles: input.actorRoles,
        isSelf: isSamePerson(input.actorUserId, input.userId),
        targetRoles: (power?.role_assignments ?? []).map(({ role }) => role.key),
        targetPermissionKeys: [
          ...(power?.role_assignments ?? []).flatMap(({ role }) => role.role_permissions.map(({ permission }) => permission.key)),
          ...(power?.permission_grants ?? []).map(({ permission }) => permission.key),
        ],
      });

      const currentRoles = mapRoleAssignmentsFromPrisma(current.role_assignments);
      const has = currentRoles.includes(ORGANIZATION_VIEW_ROLE);

      // Passo 4: idempotente — nada grava, nada audita (não houve ato).
      if (has === input.granted) return mapUserFromPrisma(current); // B-USERS-CONCESSAO:idempotente

      // Passo 5: retirar a visão de quem só tem ela deixaria o usuário sem papel.
      if (!input.granted && currentRoles.length === 1) {
        throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "user_role_required", "User must have at least one role."); // B-USERS-CONCESSAO:ultimo-papel
      }

      // Passo 6: defesa (papel de plataforma nunca se atribui por aqui) e o papel global pela chave. Banco sem o papel
      // provisionado → 503, fail-closed, nunca o 500 genérico.
      assertAssignableRole(ORGANIZATION_VIEW_ROLE);
      await assertNotLiveGroupManager(tx, writer);

      if (input.granted) {
        const roleRecord = await txRoles.findByKeyForTenant(ORGANIZATION_VIEW_ROLE, input.tenantId);

        if (!roleRecord) {
          throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "role_not_provisioned", "Role organization_view is not provisioned."); // B-USERS-CONCESSAO:nao-provisionado
        }

        // Passo 7: UMA linha só; os outros vínculos não são tocados.
        await txUserRoles.assignRole({ tenant_id: input.tenantId, user_id: input.userId, role_id: roleRecord.id, branch_id: null }); // B-USERS-CONCESSAO:uma-linha
      } else {
        for (const assignment of current.role_assignments) {
          if (assignment.role.key === ORGANIZATION_VIEW_ROLE) {
            await txUserRoles.removeAssignment(assignment.id, input.tenantId); // B-USERS-CONCESSAO:retira-uma-linha
          }
        }
      }

      // Passo 8 — Q1 respondida pelo dono (20/11, `D-DONO-2011-RESPOSTAS`, Q1 = (a)): dar ou tirar a visão NÃO encerra as
      // sessões. O middleware persistente relê os papéis do banco a cada pedido, então o efeito vale no próximo pedido e a
      // pessoa segue logada (o técnico no campo não cai). Nenhuma sessão é tocada aqui. // B-USERS-CONCESSAO:sessoes

      const actorId = isUuid(input.actorUserId ?? "")
        ? (
            await tx.user.findFirst({
              where: { id: input.actorUserId!, tenant_id: input.tenantId },
              select: { id: true },
            })
          )?.id ?? null
        : null;

      const savedUser = await txUsers.findByIdForTenant(input.userId, input.tenantId);

      if (!savedUser) {
        throw new Error(`User not found after organization view change: ${input.userId}`);
      }

      const updatedUser = mapUserFromPrisma(savedUser);

      // Passo 9: auditoria na MESMA transação — se ela falhar, a concessão se desfaz. Só a lista permitida (nome, status,
      // papéis) e o `change`; nada de e-mail, tenant_id nem token.
      await new EnterpriseAuditLogService(txAudit).record({
        tenantId: input.tenantId,
        actorId,
        actorType: actorId ? "user" : "system",
        action: "user.updated",
        resourceType: "user",
        resourceId: input.userId,
        outcome: "success",
        severity: "info",
        metadata: {
          before: toUserAuditSnapshot({ name: current.name, status: current.status, roles: currentRoles }),
          after: toUserAuditSnapshot(updatedUser),
          change: input.granted ? "organization_view.granted" : "organization_view.revoked",
        },
      });

      return updatedUser;
    });
  }

  async findUserByIdForTenant(
    userId: string,
    tenantId: string,
  ): Promise<User | undefined> {
    const user = await withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const txUsers = new UserRepository(tx);

      return txUsers.findByIdForTenant(userId, tenantId);
    });

    return user ? mapUserFromPrisma(user) : undefined;
  }

  async listUsersByTenant(tenantId: string): Promise<User[]> {
    const users = await withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const txUsers = new UserRepository(tx);

      return txUsers.listByTenant(tenantId);
    });

    return users.map(mapUserFromPrisma);
  }

  async listRolesByUserForTenant(userId: string, tenantId: string): Promise<Role[]> {
    const assignments = await withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const txUserRoles = new UserRoleRepository(tx);

      return txUserRoles.listByUserForTenant(userId, tenantId);
    });

    return mapRoleAssignmentsFromPrisma(assignments);
  }

  async assignRoleToUser(input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly role: Role;
    readonly branchId?: string | null;
  }): Promise<void> {
    // B-O6R-01 (Ω6R-SEC-001) — o ESCRITOR SEM ROTA também valida a allowlist: nenhum caminho de
    // código atribui papel de plataforma por fluxo de tenant, com ou sem rota na frente.
    assertAssignableRole(input.role);

    await withTenantRls(this.prismaClient, input.tenantId, async (tx) => {
      const txRoles = new RoleRepository(tx);
      const txUserRoles = new UserRoleRepository(tx);
      const role = await txRoles.findByKeyForTenant(input.role, input.tenantId);

      if (!role) {
        throw new Error(`Role is not assignable to tenant: ${input.role}`);
      }

      await txUserRoles.assignRole({
        tenant_id: input.tenantId,
        user_id: input.userId,
        role_id: role.id,
        branch_id: input.branchId ?? null,
      });
    });
  }

  async saveAuditEvent(input: CreatePersistentAuditEventInput): Promise<AuditEvent> {
    const event = await withTenantRls(this.prismaClient, input.tenant_id, async (tx) => {
      const txUsers = new UserRepository(tx);
      const txAuditLogs = new AuditLogRepository(tx);
      const actorUserId = await this.resolveActorUserId(
        txUsers,
        input.actor_user_id,
        input.tenant_id,
      );

      return new EnterpriseAuditLogService(txAuditLogs).record({
        tenantId: input.tenant_id,
        actorId: actorUserId,
        action: input.action,
        resourceType: String(input.metadata?.entity ?? "core_saas"),
        resourceId: readOptionalString(input.metadata?.entity_id),
        outcome: readAuditOutcome(input.metadata?.outcome),
        severity: readAuditSeverity(input.metadata?.severity),
        metadata: toJsonObject(input.metadata),
      });
    });

    return {
      id: event.id,
      action: event.action,
      actor_user_id: event.actorId ?? input.actor_user_id,
      tenant_id: event.tenantId,
      timestamp: event.createdAt,
      metadata: input.metadata,
    };
  }

  async listAuditEventsByTenant(tenantId: string): Promise<AuditEvent[]> {
    const events = await withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const txAuditLogs = new AuditLogRepository(tx);

      return txAuditLogs.listByTenant(tenantId);
    });

    return events.map((event) => mapAuditLogFromPrisma(event));
  }

  private async resolveActorUserId(
    users: UserRepository,
    actorUserId: string,
    tenantId: string,
  ): Promise<string | null> {
    if (!isUuid(actorUserId)) {
      return null;
    }

    const actor = await users.findByIdForTenant(actorUserId, tenantId);

    return actor ? actor.id : null;
  }
}

export function mapTenantFromPrisma(tenant: PrismaTenant): Tenant {
  return {
    id: tenant.id,
    name: tenant.name,
    status: mapTenantStatus(tenant.status),
    // Ω-ACESSO — módulos provisionados de verdade (antes era [] hardcoded → menu vazio p/ todos).
    modules: tenant.modules ?? [],
    createdAt: tenant.created_at,
  };
}

export function mapUserFromPrisma(user: PrismaUser): User {
  return {
    id: user.id,
    tenantId: user.tenant_id,
    name: user.name,
    email: user.email,
    roles: mapRoleAssignmentsFromPrisma(user.role_assignments ?? []),
    branchIds: uniqueStrings([
      user.branch_id,
      ...(user.role_assignments ?? []).map((assignment) => assignment.branch_id),
    ]),
    teams: mapUserTeamsFromPrisma(user.team_memberships ?? []),
    status: mapUserStatus(user.status),
    createdAt: user.created_at,
  };
}

export function mapAuditLogFromPrisma(
  event: PrismaAuditLog,
  actorUserId = event.actor_user_id ?? "system",
): AuditEvent {
  return {
    id: event.id,
    action: event.action,
    actor_user_id: actorUserId,
    tenant_id: event.tenant_id,
    timestamp: event.created_at,
    metadata: isRecord(event.metadata) ? event.metadata : undefined,
  };
}

export function mapUserTeamsFromPrisma(
  members: ReadonlyArray<{ readonly team: { readonly id: string; readonly name: string; readonly type: string } }>,
): { id: string; name: string; type: string }[] {
  return members.map((member) => ({
    id: member.team.id,
    name: member.team.name,
    type: member.team.type,
  }));
}

export function mapRoleAssignmentsFromPrisma(
  assignments: ReadonlyArray<{ readonly role: { readonly key: string } }>,
): Role[] {
  return uniqueRoles(
    assignments
      .map((assignment) => assignment.role.key)
      .filter(isValidRole)
      .map((role) => validateRole(role)),
  );
}

export function createTenantSlug(name: string): string {
  const baseSlug = name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

  return `${baseSlug || "tenant"}-${Date.now().toString(36)}`;
}

function mapTenantStatus(status: string): TenantStatus {
  return status === "active" ? "active" : "inactive";
}

function mapUserStatus(status: string): UserStatus {
  return status === "inactive" ? "inactive" : "active";
}

function uniqueStrings(values: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))];
}

function uniqueRoles(values: readonly Role[]): Role[] {
  return [...new Set(values)];
}

function readOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function readAuditOutcome(value: unknown): "success" | "failure" | "denied" | undefined {
  if (value === "success" || value === "failure" || value === "denied") {
    return value;
  }

  return undefined;
}

function readAuditSeverity(value: unknown): "info" | "warning" | "critical" | undefined {
  if (value === "info" || value === "warning" || value === "critical") {
    return value;
  }

  return undefined;
}

function toJsonObject(
  value: Readonly<Record<string, unknown>> | undefined,
): Prisma.InputJsonObject | undefined {
  if (!value) {
    return undefined;
  }

  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as Prisma.InputJsonObject;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

type AccessGrantInput = (GrantUserAccessInput & { readonly asGroupManager: false }) | InternalGroupManagerAccessInput;

export async function grantAccessInTransaction(
  tx: Prisma.TransactionClient,
  input: AccessGrantInput,
): Promise<GrantedUserAccess> {
  const destinationTenantId = input.tenantId;
  const txUsers = new UserRepository(tx);
  const txRoles = new RoleRepository(tx);
  const txUserRoles = new UserRoleRepository(tx);
  const credentials = new LocalAuthCredentialRepository(tx);
  // B-APP-ORG-2S (S2a) — a concessao passa pela MESMA linha 'em_curso' e pela MESMA volta da criacao
  // (1.8.1 §3): quem chega depois espera, e a volta le a vigencia do grupo na hora.
  const managerOrigin = input.asGroupManager ? await resolveOriginFromManagerMark(tx, input) : undefined;
  const email = managerOrigin?.credential.email ?? input.email;
  const creationSeq = await openCreationLog(tx, { tenantId: destinationTenantId, email, ...(input.actorUserId ? { actorUserId: input.actorUserId } : {}) });
  const commonPeers = input.asGroupManager ? undefined : await findGrantPeers(tx, input);
  const user = await txUsers.createWithRoleAssignments({
    tenant_id: input.tenantId,
    branch_id: null,
    name: managerOrigin?.name ?? input.name,
    email,
    status: "active",
    ...(input.cpf !== undefined ? { document_key: input.cpf } : {}), // USR-PATIO:cpf-no-dar-acesso
  });

  const origin = managerOrigin ?? await resolveOriginByEmail(tx, input, commonPeers);
  const { identityId, tenantId: originTenantId } = origin;
  const roleKey = input.asGroupManager ? "tenant_admin" : "field_technician";
  const role = await txRoles.findByKeyForTenant(roleKey, destinationTenantId);
  if (!role) throw new Error(`Role is not assignable to tenant: ${roleKey}`);
  await txUserRoles.assignRole({
    tenant_id: input.tenantId,
    user_id: user.id,
    role_id: role.id,
    branch_id: null,
  });

  // B-USUARIOS-POR-PATIO F2 — "dar acesso" grava o alcance na mesma transação, com a mesma régua da criação.
  const grantScopeRows = await prepareInitialAccessScopeRows(tx, input.tenantId, user.id, input.asGroupManager ? [{ scopeType: "ORGANIZATION", resourceId: null }] : input.scopes ?? []);
  await txUsers.createInitialAccessScopes(grantScopeRows); // USR-PATIO:dar-acesso-grava-alcance
  const grantScopeCount = await tx.userAccessScope.count({ where: { tenant_id: input.tenantId, user_id: user.id } });
  if (grantScopeCount === 0) throw accessScopeRequiredError();
  await assertWriterCoversTarget(tx, { tenantId: input.tenantId, actorUserId: input.actorUserId, targetUserId: user.id });

  const actorId = isUuid(input.actorUserId ?? "")
    ? (
        await tx.user.findFirst({
          where: { id: input.actorUserId!, tenant_id: input.tenantId },
          select: { id: true },
        })
      )?.id ?? null
    : null;

  const link = await new IdentityLinkRepository(tx).createForPair({
    identity_id: identityId,
    tenant_id: input.tenantId,
    user_id: user.id,
    attached_via: "concessao",
  });
  await new IdentityLinkEventRepository(tx).append({
    link_id: link.id,
    from_identity_id: null,
    to_identity_id: identityId,
    event: "concessao",
    tenant_id: input.tenantId,
    user_id: user.id,
    actor_tenant_id: input.tenantId,
    actor_user_id: actorId,
  });
  await credentials.insertCopy(input.tenantId, user.id, origin.credential);
  if (input.asGroupManager) {
    await confirmAccessGrant(tx, input, creationSeq, user.id, origin.tenantId);
  } else {
    await confirmAccessGrant(tx, { tenantId: input.tenantId, email: input.email }, creationSeq, user.id, originTenantId);
  }

  await new EnterpriseAuditLogService(new AuditLogRepository(tx)).record({
    tenantId: input.tenantId,
    actorId,
    actorType: actorId ? "user" : "system",
    action: "user.access_granted",
    resourceType: "user",
    resourceId: user.id,
    outcome: "success",
    severity: "info",
    metadata: {
      email: user.email,
      role: roleKey,
      temporary_credential_pending: origin.credential.must_change_password,
    },
  });

  const savedUser = await txUsers.findByIdForTenant(user.id, input.tenantId);

  // Uso interno do processo: a identidade e o patio de origem nunca saem pela rota (G1, MS9).
  return { user: mapUserFromPrisma(savedUser ?? user), identityId, originTenantId };
}

async function resolveOriginFromManagerMark(tx: Prisma.TransactionClient, input: InternalGroupManagerAccessInput) {
  const destinationTenantId = input.tenantId;
  if (!isUuid(input.groupManagerGrantId)) throw new GroupManagerRepositoryError("group_manager_origin_invalid");
  await lockEconomicGroup(tx, input.groupId);
  let originFailed = false;
  try {
    const platformTenantId = await resolvePlatformTenantId(tx);
    const liveManagers = await liveMarks(tx, platformTenantId, input.groupId);
    if (liveManagers.length > 1) throw new GroupManagerRepositoryError("group_manager_origin_ambiguous");
    const row = liveManagers.find(({ id }) => id === input.groupManagerGrantId);
    if (!row) throw new GroupManagerRepositoryError("group_manager_origin_invalid");
    await lockGroupTenants(tx, [destinationTenantId, ...(row.origin_tenant_id ? [row.origin_tenant_id] : [])]);
    const manager = { ...row, today: input.today, destinationTenantId };
    const origin = await resolveManagerOrigin(tx, manager);
    return origin;
  } catch (error) {
    originFailed = true;
    throw error;
  } finally {
    await setTenantRlsContext(tx, destinationTenantId).catch((error) => {
      if (!originFailed) throw error;
    });
  }
}

async function findGrantPeers(tx: Prisma.TransactionClient, input: GrantUserAccessInput) {
  const peers = await probeGroupPeers(tx, input);
  const [identityId, otherIdentity] = peers.identityIds;
  if (!identityId) throw new LoginNotFoundInGroupError();
  if (otherIdentity) throw new LoginAmbiguousInGroupError();
  return { identityId, origins: peers.origins };
}

async function resolveOriginByEmail(
  tx: Prisma.TransactionClient,
  input: GrantUserAccessInput,
  knownPeers?: Awaited<ReturnType<typeof findGrantPeers>>,
) {
  const peers = knownPeers ?? await findGrantPeers(tx, input);
  const { identityId } = peers;
  const loginOrigins = loginOriginsOf(peers.origins, identityId);
  if (loginOrigins.length === 0) throw new LoginNotFoundInGroupError();
  if (loginOrigins.length > 1) throw new LoginAmbiguousInGroupError();
  const originTenantId = loginOrigins[0]!.tenantId;
  let credential: ShareableLocalAuthCredential | null;
  try {
    await setTenantRlsContext(tx, originTenantId);
    credential = await new LocalAuthCredentialRepository(tx).findForShareByEmailForTenant(input.email, originTenantId);
  } catch (error) {
    await setTenantRlsContext(tx, input.tenantId).catch(() => undefined);
    throw error;
  }
  await setTenantRlsContext(tx, input.tenantId);
  if (!credential) throw new LoginNotFoundInGroupError();
  return { tenantId: originTenantId, identityId, name: input.name, credential };
}
