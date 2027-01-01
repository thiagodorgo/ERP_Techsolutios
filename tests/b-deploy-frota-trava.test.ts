import express from "express";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { tenantContextMiddleware } from "../src/modules/core-saas/middleware/tenant-context.middleware.js";
import { createPersistentRbacContextMiddleware } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { createUsersRouter } from "../src/modules/core-saas/routes/users.routes.js";
import { addIndividualGrantWriterFixture } from "./helpers/individual-grant-writer-fixture.js";
// D01-PESSOA · decisões de 01/01: quem concede precisa possuir a tela. O administrador da
// organização sem a tela pode fechar/revogar; abrir ou reabrir exige posse. Sem banco: a rota usa sessão (Bearer) sobre o serviço em
// memória, e o serviço Prisma recebe um cliente de teste que registra toda abertura de transação e toda escrita.
import { jwtFixtureActor } from "./helpers/auth-identity-fixture.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { PERMISSION_CATALOG, ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { PrismaCoreSaasService } from "../src/modules/core-saas/services/prisma-core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import {
  CoreSaasError,
  type AuthenticatedActor,
  type UpsertUserPermissionGrantInput,
  type UserPermissionGrant,
} from "../src/modules/core-saas/types/core-saas.types.js";

// Escritas à mão, sem importar a lista do código: tirar uma chave de lá tem de ficar vermelho aqui.
const PLATFORM_ONLY_KEYS = [
  "screen:registry.vehicles",
  "screen:fleet.fuel",
  "screen:fleet.maintenance",
  "screen:fleet.purchase-orders",
  "screen:fleet.purchase-quotes",
  "screen:fleet.fines",
  "screen:fleet.insurance",
  "screen:fleet.damages",
  "screen:fleet.statement",
  "screen:fleet.statementDetail",
  "screen:telemetry.rastreamento",
  "screen:telemetry.quilometragem",
] as const;
const OTHER_SCREEN = "screen:registry.customers";
const REASON = "individual_grant_permission_missing";
const MESSAGE = "Você não possui este acesso. Peça ao gestor do grupo.";
const DAY = 86_400_000;

const isMissingAccessRefusal = (error: unknown): boolean =>
  error instanceof CoreSaasError &&
  error.statusCode === 403 &&
  error.code === "FORBIDDEN" &&
  error.reason === REASON &&
  error.message === MESSAGE;

const adminOf = (tenantId: string, userId: string): AuthenticatedActor => ({
  tenantId,
  userId,
  roles: ["tenant_admin"],
  permissions: ROLE_PERMISSIONS.tenant_admin.filter((key) => !new Set<string>(PLATFORM_ONLY_KEYS).has(key)),
  explicitPermissions: false,
});

/** Liberação que já existe (dada antes da trava ou pela plataforma), posta direto no armazenamento em memória. */
function seedAllow(core: CoreSaasRegistry, tenantId: string, userId: string, permission: string, revokedAt: Date | null): UserPermissionGrant {
  const grant: UserPermissionGrant = {
    id: `seed-${randomUUID()}`,
    userId,
    permission,
    effect: "allow",
    startsAt: new Date(Date.now() - DAY),
    expiresAt: new Date(Date.now() + DAY),
    revokedAt,
    reason: "liberação anterior",
    createdAt: new Date(Date.now() - DAY),
    updatedAt: new Date(Date.now() - DAY),
  };
  (core as unknown as { permissionGrants: Map<string, UserPermissionGrant> }).permissionGrants.set(
    `${tenantId}:${userId}:${permission}:allow`,
    grant,
  );
  return grant;
}

test("T-18 as 12 chaves de Frota e localização existem no catálogo", () => {
  assert.equal(new Set(PLATFORM_ONLY_KEYS).size, 12);
  const catalog = new Set<string>(PERMISSION_CATALOG);
  assert.deepEqual(PLATFORM_ONLY_KEYS.filter((key) => !catalog.has(key)), []);
  // Tela nova de Frota ou de localização sem linha acima fica vermelha: ou entra na trava, ou se explica.
  const family = PERMISSION_CATALOG.filter(
    (key) => key.startsWith("screen:fleet.") || key === "screen:registry.vehicles" || /^screen:telemetry\.(rastreamento|quilometragem)/.test(key),
  );
  assert.deepEqual([...family].sort(), [...PLATFORM_ONLY_KEYS].sort());
});

test("T-18 o administrador sem a tela não abre a Frota — rota com sessão", async () => {
  await withRoute(async ({ core, tenantId, userId, call }) => {
    const path = `/api/v1/users/${userId}/permission-grants`;
    const state = () => ({
      grants: core.listUserPermissionGrants(userId, tenantId),
      audits: core.getAuditEventsForTenant(tenantId).filter((event) => event.action.startsWith("user_permission_grant.")).length,
    });

    for (const key of PLATFORM_ONLY_KEYS) {
      // Abrir do zero; espaço em volta é a mesma chave.
      for (const permission of [key, `  ${key}\t`]) {
        const before = state();
        const reply = await call("POST", path, allowBody(permission));
        assert.equal(reply.status, 403, `abrir ${JSON.stringify(permission)}`);
        assert.equal(reply.body.error.code, "FORBIDDEN");
        assert.equal(reply.body.error.reason, REASON);
        assert.equal(reply.body.error.message, MESSAGE);
        assert.deepEqual(state(), before, `${key}: nada gravado ao abrir`);
      }

      // Fechar o que já estava liberado: a revogação passa.
      const seeded = seedAllow(core, tenantId, userId, key, null);
      const revoked = await call("DELETE", `${path}/${seeded.id}`, { reason: "saiu da função" });
      assert.equal(revoked.status, 204, `revogar ${key}`);

      // Reabrir a revogada é abrir.
      const closed = state();
      const reopened = await call("POST", path, allowBody(key));
      assert.equal(reopened.status, 403, `reabrir ${key}`);
      assert.equal(reopened.body.error.reason, REASON);
      assert.deepEqual(state(), closed, `${key}: a revogada continua revogada`);
      assert.ok(closed.grants.find((grant) => grant.id === seeded.id)?.revokedAt, `${key}: segue fechada`);

      // Negar passa, sem data de fim.
      const denied = await call("POST", path, { permission: key, effect: "deny", reason: "não usa a Frota" });
      assert.equal(denied.status, 200, `negar ${key}`);
      assert.equal(denied.body.data.effect, "deny");
    }

    const allowed = await call("POST", path, allowBody(OTHER_SCREEN));
    assert.equal(allowed.status, 200, "outra tela continua liberável");
    assert.equal(allowed.body.data.permission, OTHER_SCREEN);

    const active = core
      .listUserPermissionGrants(userId, tenantId)
      .filter((grant) => grant.effect === "allow" && grant.revokedAt === null)
      .map((grant) => grant.permission);
    assert.deepEqual(active, [OTHER_SCREEN]);
  });
});

test("T-18 o administrador sem a tela não abre a Frota — serviço em memória", () => {
  const { core, tenantId, adminId, userId } = memoryWorld();
  const actor = adminOf(tenantId, adminId);
  const upsert = (permission: string, effect: "allow" | "deny") =>
    core.upsertUserPermissionGrant(grantInput(tenantId, userId, permission, effect), actor);

  for (const key of PLATFORM_ONLY_KEYS) {
    seedAllow(core, tenantId, userId, key, new Date());
    const before = core.listUserPermissionGrants(userId, tenantId);
    assert.throws(() => upsert(key, "allow"), isMissingAccessRefusal, `reabrir ${key}`);
    assert.throws(() => upsert(` ${key} `, "allow"), isMissingAccessRefusal, `reabrir ${key} com espaço`);
    assert.deepEqual(core.listUserPermissionGrants(userId, tenantId), before, `${key}: nada gravado`);
    assert.equal(upsert(key, "deny").effect, "deny");
  }
  assert.equal(upsert(OTHER_SCREEN, "allow").permission, OTHER_SCREEN);

  // Pessoa de outra organização continua "não encontrada": a trava não responde antes da conferência de organização.
  const other = memoryWorld(core);
  assert.throws(
    () => core.upsertUserPermissionGrant(grantInput(tenantId, other.userId, PLATFORM_ONLY_KEYS[0], "allow"), actor),
    (error: unknown) => error instanceof CoreSaasError && error.statusCode === 404,
  );
});

test("T-18 o administrador sem a tela não abre a Frota — serviço Prisma", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const admin = adminOf(tenantId, randomUUID());
  const actor = { ...admin, authenticatedActor: jwtFixtureActor(tenantId, admin.userId) };
  const { service, log } = prismaDouble(tenantId, userId, actor.userId);
  const upsert = (permission: string, effect: "allow" | "deny") =>
    service.upsertUserPermissionGrant(grantInput(tenantId, userId, permission, effect), actor);

  for (const key of PLATFORM_ONLY_KEYS) {
    await assert.rejects(upsert(key, "allow"), isMissingAccessRefusal, `abrir ${key}`);
    await assert.rejects(upsert(` ${key} `, "allow"), isMissingAccessRefusal, `abrir ${key} com espaço`);
  }
  assert.deepEqual(log, Array.from({ length: PLATFORM_ONLY_KEYS.length * 2 }, () => "transação"), "cada recusa relê a autoridade na transação, sem gravar");

  for (const key of PLATFORM_ONLY_KEYS) {
    log.length = 0;
    const denied = await upsert(key, "deny");
    assert.equal(denied.effect, "deny");
    assert.equal(denied.permission, key);
    assert.deepEqual(log, ["transação", `grava deny ${key}`, "encerra sessões", "audita"], `negar ${key}`);
  }

  log.length = 0;
  const allowed = await upsert(OTHER_SCREEN, "allow");
  assert.equal(allowed.permission, OTHER_SCREEN);
  assert.deepEqual(log, ["transação", `grava allow ${OTHER_SCREEN}`, "encerra sessões", "audita"], "outra tela continua liberável");

  // Revogar uma liberação de Frota continua com a organização.
  log.length = 0;
  await service.revokeUserPermissionGrant(randomUUID(), tenantId, actor, "saiu da função", userId);
  assert.deepEqual(log, ["transação", "revoga", "encerra sessões", "audita"]);

  // Ator de outra organização recebe 404, não a mensagem da Frota.
  await assert.rejects(
    service.upsertUserPermissionGrant(grantInput(tenantId, userId, PLATFORM_ONLY_KEYS[0], "allow"), adminOf(randomUUID(), actor.userId)),
    (error: unknown) => error instanceof CoreSaasError && error.statusCode === 404,
  );
});

// ---------- Arnês ----------
const allowBody = (permission: string) => ({
  permission,
  effect: "allow",
  startsAt: new Date(Date.now() - DAY).toISOString(),
  expiresAt: new Date(Date.now() + DAY).toISOString(),
  reason: "liberação da tela",
});

const grantInput = (tenantId: string, userId: string, permission: string, effect: "allow" | "deny"): UpsertUserPermissionGrantInput => ({
  tenantId,
  userId,
  permission,
  effect,
  startsAt: new Date(Date.now() - DAY),
  expiresAt: effect === "allow" ? new Date(Date.now() + DAY) : null,
  reason: "ajuste individual",
});

function memoryWorld(core = new CoreSaasRegistry(new InMemoryCoreSaasStore())) {
  const tenant = core.createTenant({ name: "Trava da Frota", modules: ["vehicles"] });
  const create = (role: "tenant_admin" | "manager") => {
    const email = `f2a-${randomUUID()}@example.com`;
    return { id: core.createUser({ tenantId: tenant.id, name: role, email, roles: [role] }).id, email };
  };
  const admin = create("tenant_admin");
  return { core, tenantId: tenant.id, adminId: admin.id, adminEmail: admin.email, userId: create("manager").id };
}

type Reply = { readonly status: number; readonly body: any };

async function withRoute(
  run: (ctx: {
    core: CoreSaasRegistry;
    tenantId: string;
    userId: string;
    call(method: string, path: string, body: unknown): Promise<Reply>;
  }) => Promise<void>,
): Promise<void> {
  const { core, tenantId, adminId, adminEmail, userId } = memoryWorld();
  // O perfil novo ja possui Frota: a fixture sem acesso precisa de negações explicitas.
  const app = express();
  app.use(express.json());
  app.use("/api/v1/users", attachAuthenticatedActor(), tenantContextMiddleware,
    createPersistentRbacContextMiddleware({ resolveAuthorization: async () => ({
      roles: ["tenant_admin"], permissions: adminOf(tenantId, adminId).permissions,
      deniedPermissions: [...PLATFORM_ONLY_KEYS], source: "persistent_rbac",
    }) }), createUsersRouter(new MemoryCoreSaasAdapter(core)));
  const server = app.listen(0, "127.0.0.1");
  try {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = await signAccessToken({ user_id: adminId, tenant_id: tenantId, email: adminEmail, roles: ["tenant_admin"] });
    await run({
      core,
      tenantId,
      userId,
      async call(method, path, body) {
        const response = await fetch(`${base}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : undefined };
      },
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function prismaDouble(tenantId: string, userId: string, actorUserId: string) {
  const log: string[] = [];
  const row = (key: string, effect: string) => ({
    id: randomUUID(),
    tenant_id: tenantId,
    user_id: userId,
    permission_id: key,
    effect,
    starts_at: new Date(Date.now() - DAY),
    expires_at: effect === "allow" ? new Date(Date.now() + DAY) : null,
    revoked_at: null,
    reason: "ajuste individual",
    created_at: new Date(),
    updated_at: new Date(),
    permission: { key },
  });
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => sql[0]?.includes("economic_group_members") ? [] : [{ id: userId }],
    $executeRaw: async () => 1,
    // O id da permissão é a própria chave: o registro da escrita diz qual tela foi gravada.
    permission: { findUnique: async ({ where }: { where: { key: string } }) => ({ id: where.key, key: where.key }) },
    user: { findFirst: async () => ({ id: userId, branch_id: null }) },
    userAccessScope: { findMany: async () => [] },
    userRoleAssignment: { count: async ({ where }: { where: { user_id: string } }) => where.user_id === actorUserId ? 1 : 0 },
    userPermissionGrant: {
      findUnique: async () => null,
      findFirst: async () => row(PLATFORM_ONLY_KEYS[0], "allow"),
      upsert: async ({ create }: { create: { permission_id: string; effect: string } }) => {
        log.push(`grava ${create.effect} ${create.permission_id}`);
        return row(create.permission_id, create.effect);
      },
      updateMany: async () => {
        log.push("revoga");
        return { count: 1 };
      },
    },
    authSession: {
      updateMany: async () => {
        log.push("encerra sessões");
        return { count: 1 };
      },
    },
    auditLog: {
      create: async () => {
        log.push("audita");
        return { id: randomUUID() };
      },
    },
  };
  addIndividualGrantWriterFixture(tx, adminOf(tenantId, actorUserId).permissions);
  const existingGrants = tx.userPermissionGrant.findMany;
  tx.userPermissionGrant.findMany = async () => [
    ...await existingGrants(),
    ...PLATFORM_ONLY_KEYS.map((key) => ({ permission: { key }, effect: "deny",
      starts_at: new Date("2000-01-01"), expires_at: null, revoked_at: null })),
  ];
  const client = {
    $transaction: async <T>(work: (inner: typeof tx) => Promise<T>) => {
      log.push("transação");
      return work(tx);
    },
  };
  const service = new PrismaCoreSaasService(
    {} as ConstructorParameters<typeof PrismaCoreSaasService>[0],
    client as unknown as ConstructorParameters<typeof PrismaCoreSaasService>[1],
  );
  return { service, log };
}
