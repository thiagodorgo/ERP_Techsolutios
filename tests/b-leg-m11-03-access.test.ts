import { addIndividualGrantWriterFixture } from "./helpers/individual-grant-writer-fixture.js";
import { jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_ROLES,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
  TENANT_ASSIGNABLE_ROLES,
} from "../src/modules/core-saas/permissions/catalog.js";
import {
  LEGACY_ACCESS_PERMISSION_KEYS,
  LEGACY_ACCESS_ROLE_KEYS,
  LEGACY_FIXED_ACCESS_PROFILES,
  LEGACY_NOTIFICATION_STATUSES,
  LEGACY_PRINCIPAL_CATEGORIES,
} from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { PrismaCoreSaasService } from "../src/modules/core-saas/services/prisma-core-saas.service.js";
import { CoreSaasError } from "../src/modules/core-saas/types/core-saas.types.js";

const NOW = new Date("2026-12-01T12:00:00.000Z");

test("B-LEG-M11-03 publica catálogo fixo: 10 categorias, 10 complementos e domínio de notificação fechado", () => {
  assert.equal(LEGACY_PRINCIPAL_CATEGORIES.length, 10);
  assert.equal(LEGACY_FIXED_ACCESS_PROFILES.filter((profile) => profile.kind === "principal").length, 8);
  assert.equal(LEGACY_FIXED_ACCESS_PROFILES.filter((profile) => profile.kind === "complement").length, 10);
  assert.deepEqual(LEGACY_NOTIFICATION_STATUSES, ["due", "issued", "waived", "failed"]);
  assert.equal(new Set(LEGACY_PRINCIPAL_CATEGORIES.map((category) => category.id)).size, 10);
  assert.ok(LEGACY_ACCESS_ROLE_KEYS.every((role) => DEFAULT_ROLES.includes(role)));
  assert.ok(LEGACY_ACCESS_ROLE_KEYS.every((role) => TENANT_ASSIGNABLE_ROLES.includes(role)));
  assert.ok(LEGACY_ACCESS_PERMISSION_KEYS.every((permission) => PERMISSION_CATALOG.includes(permission)));
});

test("categoria e complemento concedem somente as ações declaradas", () => {
  assert.ok(ROLE_PERMISSIONS.legacy_release_operator.includes("charging:settle"));
  assert.ok(ROLE_PERMISSIONS.legacy_yard_supervisor.includes("charging:settle"));
  assert.ok(ROLE_PERMISSIONS.legacy_unit_manager.includes("charging:settle"));
  assert.ok(!ROLE_PERMISSIONS.legacy_unit_authority_manager.includes("charging:settle"));
  // D-DONO-0101-FINANCEIRO-RESPONSAVEL-PELO-CAIXA.
  assert.ok(ROLE_PERMISSIONS.legacy_finance.includes("charging:settle"));
  assert.ok(!ROLE_PERMISSIONS.legacy_unit_authority_manager.includes("charging:online_payment"));
  assert.deepEqual(ROLE_PERMISSIONS.legacy_complement_void_impound, ["impound:void"]);
  assert.ok(!ROLE_PERMISSIONS.legacy_consultation.includes("impound:update"));
  assert.ok(!ROLE_PERMISSIONS.legacy_consultation.includes("users.manage"));
  assert.equal(LEGACY_PRINCIPAL_CATEGORIES.at(-1)?.role, null, "portal não ganha papel/token ERP");
});

test("ajuste individual válido compõe com categoria e deny vence allow e papel", async () => {
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: "role-1", key: "legacy_release_operator" } }] },
    { listPermissionsByRoleId: async () => [
      { permission: { key: "charging:settle" } },
      { permission: { key: "impound:read" } },
    ] },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => [
      grant("reports:billing", "allow"),
      grant("charging:settle", "allow"),
      grant("charging:settle", "deny"),
      grant("users.manage", "allow", { starts_at: new Date("2026-12-02T00:00:00Z") }),
      grant("impound:read", "deny", { expires_at: NOW }),
      grant("audit.read", "deny", { revoked_at: NOW }),
    ] },
    () => NOW,
  );

  const result = await service.resolveForActor({ tenantId: "tenant-a", userId: "user-a" });
  assert.deepEqual(result.roles, ["legacy_release_operator"]);
  assert.deepEqual(result.permissions, ["impound:read", "reports:billing"]);
});

test("usuário inativo falha fechado antes de ler papéis ou grants", async () => {
  let touched = false;
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => { touched = true; return []; } },
    { listPermissionsByRoleId: async () => [] },
    { findStatusForTenant: async () => ({ status: "inactive" }) },
    { listByUserForTenant: async () => { touched = true; return []; } },
  );
  assert.deepEqual(await service.resolveForActor({ tenantId: "tenant-a", userId: "user-a" }), {
    roles: [], permissions: [], source: "persistent_rbac",
  });
  assert.equal(touched, false);
});

test("ajuste individual é tenant-scoped, validado e auditado no adaptador de memória", () => {
  const core = new CoreSaasRegistry();
  const tenantA = core.createTenant({ name: "Organização A" });
  const tenantB = core.createTenant({ name: "Organização B" });
  const admin = core.createUser({
    tenantId: tenantA.id, name: "Admin", email: "admin@example.test", roles: ["tenant_admin"],
  });
  const subject = core.createUser({
    tenantId: tenantA.id, name: "Operação", email: "operacao@example.test", roles: ["legacy_consultation"],
  });
  const actor = {
    tenantId: tenantA.id,
    userId: admin.id,
    roles: ["tenant_admin"],
    permissions: [...ROLE_PERMISSIONS.tenant_admin, "mobile:tow:intake", "auction:pickup_authorization_revoke"],
    explicitPermissions: false,
  } as const;
  const saved = core.upsertUserPermissionGrant({
    tenantId: tenantA.id,
    userId: subject.id,
    permission: "reports:billing",
    effect: "allow",
    startsAt: NOW,
    expiresAt: new Date("2026-12-02T12:00:00.000Z"),
    reason: "atribuição operacional",
  }, actor);
  assert.equal(core.listUserPermissionGrants(subject.id, tenantA.id)[0]?.id, saved.id);
  assert.equal(core.getAuditEventsForTenant(tenantA.id).at(-1)?.action, "user_permission_grant.upserted");
  assert.throws(() => core.listUserPermissionGrants(subject.id, tenantB.id));
  assert.throws(
    () => core.upsertUserPermissionGrant({
      tenantId: tenantA.id,
      userId: subject.id,
      permission: "permission:inexistente",
      effect: "allow",
      reason: "teste",
    }, actor),
    /Unknown permission/,
  );
  core.revokeUserPermissionGrant(saved.id, tenantA.id, actor, subject.id);
  assert.ok(core.listUserPermissionGrants(subject.id, tenantA.id)[0]?.revokedAt);
  assert.equal(core.getAuditEventsForTenant(tenantA.id).at(-1)?.action, "user_permission_grant.revoked");
});

test("concessão individual allow exige início e fim explícitos", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Organização" });
  const admin = core.createUser({
    tenantId: tenant.id, name: "Admin", email: "admin-expira@example.test", roles: ["tenant_admin"],
  });
  const subject = core.createUser({
    tenantId: tenant.id, name: "Operação", email: "operacao-expira@example.test", roles: ["legacy_consultation"],
  });
  const actor = {
    tenantId: tenant.id,
    userId: admin.id,
    roles: ["tenant_admin"],
    permissions: [...ROLE_PERMISSIONS.tenant_admin, "mobile:tow:intake", "auction:pickup_authorization_revoke"],
    explicitPermissions: false,
  } as const;

  assert.throws(
    () => core.upsertUserPermissionGrant({
      tenantId: tenant.id,
      userId: subject.id,
      permission: "reports:billing",
      effect: "allow",
      startsAt: NOW,
      expiresAt: null,
      reason: "acesso temporário",
    }, actor),
    (error: unknown) => error instanceof CoreSaasError && error.reason === "allow_expiration_required",
  );
});

test("T-03A-10P: grant permanente de tow intake vale até a revogação (ramo A, memória)", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Organização" });
  const admin = core.createUser({
    tenantId: tenant.id, name: "Admin", email: "admin-intake@example.test", roles: ["tenant_admin"],
  });
  const subject = core.createUser({
    tenantId: tenant.id, name: "Guincho", email: "guincho-intake@example.test", roles: ["legacy_consultation"],
  });
  const actor = {
    tenantId: tenant.id,
    userId: admin.id,
    roles: ["tenant_admin"],
    permissions: [...ROLE_PERMISSIONS.tenant_admin, "mobile:tow:intake", "auction:pickup_authorization_revoke"],
    explicitPermissions: false,
  } as const;

  const saved = core.upsertUserPermissionGrant({
    tenantId: tenant.id,
    userId: subject.id,
    permission: "mobile:tow:intake",
    effect: "allow",
    startsAt: NOW,
    expiresAt: null,
    reason: "liberação nominal do guincho",
  }, actor);

  assert.equal(saved.effect, "allow");
  assert.equal(saved.expiresAt, null);
  assert.equal(saved.revokedAt, null);
  assert.ok(
    core.listUserPermissionGrants(subject.id, tenant.id).some(
      (grant) => grant.permission === "mobile:tow:intake" && grant.revokedAt === null,
    ),
  );
});

test("M06-02 P8: concessão de correção de retirada sem data final pode ser revogada", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Organização" });
  const admin = core.createUser({
    tenantId: tenant.id, name: "Admin", email: "admin-retirada@example.test", roles: ["tenant_admin"],
  });
  const subject = core.createUser({
    tenantId: tenant.id, name: "Gestor", email: "gestor-retirada@example.test", roles: ["legacy_unit_manager"],
  });
  const actor = {
    tenantId: tenant.id,
    userId: admin.id,
    roles: ["tenant_admin"],
    permissions: [...ROLE_PERMISSIONS.tenant_admin, "mobile:tow:intake", "auction:pickup_authorization_revoke"],
    explicitPermissions: false,
  } as const;

  const saved = core.upsertUserPermissionGrant({
    tenantId: tenant.id,
    userId: subject.id,
    permission: "auction:pickup_authorization_revoke",
    effect: "allow",
    startsAt: NOW,
    expiresAt: null,
    reason: "Corrigir autorização de retirada",
  }, actor);

  assert.equal(saved.expiresAt, null);
  assert.equal(saved.revokedAt, null);
  core.revokeUserPermissionGrant(saved.id, tenant.id, actor, subject.id);
  assert.ok(core.listUserPermissionGrants(subject.id, tenant.id).find((grant) => grant.id === saved.id)?.revokedAt);
});

test("T-03A-10R: revogar grant permanente remove intake e preserva o item de concessão (revogação lógica)", () => {
  const core = new CoreSaasRegistry();
  const tenant = core.createTenant({ name: "Organização" });
  const admin = core.createUser({
    tenantId: tenant.id, name: "Admin", email: "admin-intake-rev@example.test", roles: ["tenant_admin"],
  });
  const subject = core.createUser({
    tenantId: tenant.id, name: "Guincho", email: "guincho-intake-rev@example.test", roles: ["legacy_consultation"],
  });
  const actor = {
    tenantId: tenant.id,
    userId: admin.id,
    roles: ["tenant_admin"],
    permissions: [...ROLE_PERMISSIONS.tenant_admin, "mobile:tow:intake", "auction:pickup_authorization_revoke"],
    explicitPermissions: false,
  } as const;

  const saved = core.upsertUserPermissionGrant({
    tenantId: tenant.id,
    userId: subject.id,
    permission: "mobile:tow:intake",
    effect: "allow",
    startsAt: NOW,
    expiresAt: null,
    reason: "liberação nominal do guincho",
  }, actor);

  core.revokeUserPermissionGrant(saved.id, tenant.id, actor, subject.id);

  const remaining = core.listUserPermissionGrants(subject.id, tenant.id);
  // O item é preservado (revogação lógica, não DELETE), mas a permissão não vale mais.
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].permission, "mobile:tow:intake");
  assert.ok(remaining[0].revokedAt);
  assert.equal(
    remaining.some((grant) => grant.permission === "mobile:tow:intake" && grant.revokedAt === null),
    false,
    "nenhum grant de intake permanece ativo após a revogação",
  );
  assert.equal(core.getAuditEventsForTenant(tenant.id).at(-1)?.action, "user_permission_grant.revoked");
});

test("outra allow sem expiração continua 400 no adaptador Prisma (regressão ramo A)", async () => {
  // A validação falha ANTES de tocar o cliente de identidade; o client degreado nunca é alcançado.
  const service = new PrismaCoreSaasService(
    {} as ConstructorParameters<typeof PrismaCoreSaasService>[0],
    {} as unknown as ConstructorParameters<typeof PrismaCoreSaasService>[1],
  );

  await assert.rejects(
    service.upsertUserPermissionGrant({
      tenantId: "00000000-0000-4000-8000-000000000001",
      userId: "00000000-0000-4000-8000-000000000002",
      permission: "reports:billing",
      effect: "allow",
      startsAt: NOW,
      expiresAt: null,
      reason: "acesso temporário",
    }, {
      tenantId: "00000000-0000-4000-8000-000000000001",
      userId: "00000000-0000-4000-8000-000000000003",
      roles: ["tenant_admin"],
      permissions: [...ROLE_PERMISSIONS.tenant_admin, "mobile:tow:intake", "auction:pickup_authorization_revoke"],
      explicitPermissions: false,
    }),
    (error: unknown) => error instanceof CoreSaasError && error.reason === "allow_expiration_required",
  );
});

async function assertGrantRevokesSessions(permission: string, expiresAt: Date | null) {
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const actorUserId = "00000000-0000-4000-8000-000000000002";
  const subjectUserId = "00000000-0000-4000-8000-000000000003";
  let revokedWhere: unknown;
  const row = {
    id: "00000000-0000-4000-8000-000000000004",
    tenant_id: tenantId,
    user_id: subjectUserId,
    permission_id: "00000000-0000-4000-8000-000000000005",
    effect: "allow",
    starts_at: NOW,
    expires_at: expiresAt,
    revoked_at: null,
    reason: "acesso temporário",
    created_by: actorUserId,
    updated_by: actorUserId,
    created_at: NOW,
    updated_at: NOW,
    permission: { key: permission },
  };
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => sql[0]?.includes("economic_group_members") ? [] : [{ id: subjectUserId }],
    $executeRaw: async () => 1,
    permission: { findUnique: async () => ({ id: row.permission_id }) },
    user: { findFirst: async () => ({ id: subjectUserId, branch_id: null }) },
    userAccessScope: { findMany: async () => [] },
    userRoleAssignment: { count: async ({ where }: { where: { user_id: string } }) => where.user_id === actorUserId ? 1 : 0 },
    userPermissionGrant: {
      findUnique: async () => null,
      upsert: async ({ create, update }: { create: { expires_at: Date | null }; update: { expires_at: Date | null } }) => {
        assert.equal(create.expires_at, expiresAt);
        assert.equal(update.expires_at, expiresAt);
        return row;
      },
    },
    authSession: {
      updateMany: async ({ where }: { where: unknown }) => {
        revokedWhere = where;
        return { count: 2 };
      },
    },
    auditLog: { create: async () => ({ id: "audit" }) },
  };
  addIndividualGrantWriterFixture(tx, [...ROLE_PERMISSIONS.tenant_admin, permission]);
  const prisma = {
    $transaction: async <T>(work: (client: typeof tx) => Promise<T>) => work(tx),
  };
  const service = new PrismaCoreSaasService(
    {} as ConstructorParameters<typeof PrismaCoreSaasService>[0],
    prisma as unknown as ConstructorParameters<typeof PrismaCoreSaasService>[1],
  );

  const saved = await service.upsertUserPermissionGrant({
    tenantId,
    userId: subjectUserId,
    permission,
    effect: "allow",
    startsAt: NOW,
    expiresAt: row.expires_at,
    reason: row.reason,
  }, {
    tenantId,
    userId: actorUserId,
    authenticatedActor: jwtFixtureActor(tenantId, actorUserId),
    roles: ["tenant_admin"],
    permissions: [...ROLE_PERMISSIONS.tenant_admin, "mobile:tow:intake", "auction:pickup_authorization_revoke"],
    explicitPermissions: false,
  });

  assert.equal(saved.expiresAt, expiresAt);
  assert.deepEqual(revokedWhere, {
    tenant_id: tenantId,
    user_id: subjectUserId,
    revoked_at: null,
  });
}

test("alterar concessão encerra todas as sessões do usuário na mesma organização", async () => {
  await assertGrantRevokesSessions("reports:billing", new Date("2026-12-02T12:00:00.000Z"));
});

test("M06-02 P8: Prisma grava validade nula e invalida as sessões", async () => {
  await assertGrantRevokesSessions("auction:pickup_authorization_revoke", null);
});

function grant(
  permission: string,
  effect: "allow" | "deny",
  overrides: Partial<{ starts_at: Date; expires_at: Date | null; revoked_at: Date | null }> = {},
) {
  return {
    effect,
    starts_at: new Date("2026-11-30T00:00:00Z"),
    expires_at: null,
    revoked_at: null,
    permission: { key: permission },
    ...overrides,
  };
}
