// B-FROTA-COMPRAS c1 · EM-FROTAC-R6 (D-DONO-2112-PEDIDOS-COMPRA-ACESSO-NOMINAL; #921): tela de Frota só por
// concessão nominal auditada. Nenhum papel a recebe por derivação; as 6 rotas de pedidos exigem a chave de tela.
// Os testes afirmam propriedades de conjunto, nunca tamanhos. Sem banco (CORE_SAAS_PERSISTENCE=memory).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import {
  ADMIN_ROLE_PERMISSIONS_UNGATED,
  PERMISSION_CATALOG,
  ROLE_PERMISSIONS,
  type AdminRole,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { FLEET_SCREEN_PERMISSION_KEYS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { User, UserPermissionGrant } from "../src/modules/core-saas/types/core-saas.types.js";
import { NAVIGATION_REGISTRY } from "../src/modules/navigation/navigation.registry.js";
import { createNavigationRouter } from "../src/modules/navigation/navigation.routes.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { SCREEN_ACCESS_CATALOG, deriveScreenPermissions } from "../src/modules/navigation/screen-access.registry.js";
import { createPurchaseOrderRouter } from "../src/modules/purchase-orders/purchase-order.routes.js";

const SCREEN = "screen:fleet.purchase-orders";
const FLEET = new Set<string>(FLEET_SCREEN_PERMISSION_KEYS);
const ALL_MODULES = [...new Set(SCREEN_ACCESS_CATALOG.flatMap((entry) => entry.modules))];
const NOW = new Date("2026-12-20T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const fleetOf = (permissions: readonly string[]): string[] => permissions.filter((key) => FLEET.has(key)).sort();

// O banco ainda guarda a herança SEM filtro nos administradores (linhas antigas), como em seg-perm-nova-bloqueada.
const roleRows = (key: string): readonly string[] =>
  key in ADMIN_ROLE_PERMISSIONS_UNGATED
    ? (ADMIN_ROLE_PERMISSIONS_UNGATED[key as AdminRole] as readonly string[])
    : ((ROLE_PERMISSIONS[key as Role] ?? []) as readonly string[]);

type GrantRow = {
  readonly effect: string;
  readonly starts_at: Date;
  readonly expires_at: Date | null;
  readonly revoked_at: Date | null;
  readonly permission: { readonly key: string };
};
const grantRow = (effect: "allow" | "deny", key: string, override: Partial<GrantRow> = {}): GrantRow => ({
  effect,
  starts_at: new Date(NOW.getTime() - 10 * DAY),
  expires_at: effect === "allow" ? new Date(NOW.getTime() + 10 * DAY) : null,
  revoked_at: null,
  permission: { key },
  ...override,
});

async function effectiveOf(
  roles: readonly string[],
  grants: readonly GrantRow[] = [],
  modules?: readonly string[],
): Promise<readonly string[]> {
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => roles.map((key) => ({ role: { id: `role-${key}`, key } })) },
    { listPermissionsByRoleId: async (id) => roleRows(id.slice("role-".length)).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants },
    () => NOW,
    modules ? async () => modules : undefined,
    async () => ({ organizationWide: true }),
  );
  return (await service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() })).permissions;
}

test("[R6] derivação de tela nunca entrega chave de FLEET_SCREEN_PERMISSION_KEYS", () => {
  assert.ok(FLEET.has(SCREEN), "a tela de pedidos está na lista de Frota");
  const derived = deriveScreenPermissions(PERMISSION_CATALOG, ALL_MODULES);
  assert.deepEqual(fleetOf(derived), []);

  // M04-07a também exige concessão explícita, mesmo com o catálogo completo.
  const others = SCREEN_ACCESS_CATALOG
    .filter((entry) => !entry.id.startsWith("platform.") && entry.modules.length > 0)
    .flatMap((entry) => entry.gatePermissions)
    .filter((key) => !FLEET.has(key));
  assert.ok(others.length > 0);
  assert.deepEqual(others.filter((key) => !derived.includes(key)).sort(), [
    "screen:finance.accounts",
    "screen:finance.archive",
    "screen:finance.reconciliation",
    "screen:finance.statement",
    "screen:registry.authorityCredentials",
    "screen:registry.guincheiros",
    "screen:registry.providerVehicles",
    "screen:telemetry.quilometragem",
    "screen:telemetry.rastreamento",
  ], "finanças, credenciais, reboques e localização ficam fora da derivação além da Frota");
});

test("[R6 / decisão 01/01] resolvedor persistente aplica os padrões sem concessão nominal", async () => {
  const actors: ReadonlyArray<readonly string[]> = [
    ...Object.keys(ROLE_PERMISSIONS).map((role) => [role]),
    ["super_admin", "tenant_admin"],
    ["tenant_admin", "manager"],
  ];
  for (const roles of actors) {
    const expected = fleetOf([...new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role as Role] ?? []))]);
    assert.deepEqual(fleetOf(await effectiveOf(roles, [], ALL_MODULES)), expected, roles.join("+"));
  }
});

test("[R6] concessão nominal libera só a tela concedida e o deny vence", async () => {
  for (const role of ["manager", "finance", "tenant_admin", "super_admin"]) {
    const baseline = fleetOf(await effectiveOf([role]));
    for (const key of FLEET) {
      const allow = grantRow("allow", key);
      const label = `${role} ${key}`;
      assert.deepEqual(fleetOf(await effectiveOf([role], [allow])), [...new Set([...baseline, key])].sort(), `${label}: allow vigente`);
      assert.deepEqual(fleetOf(await effectiveOf([role], [allow, grantRow("deny", key)])), baseline.filter((permission) => permission !== key), `${label}: deny vence`);
      const expired = grantRow("allow", key, { expires_at: new Date(NOW.getTime() - DAY) });
      assert.deepEqual(fleetOf(await effectiveOf([role], [expired])), baseline, `${label}: allow expirado`);
      const revoked = grantRow("allow", key, { revoked_at: new Date(NOW.getTime() - DAY) });
      assert.deepEqual(fleetOf(await effectiveOf([role], [revoked])), baseline, `${label}: allow revogado`);
    }
  }
});

type MenuNode = { readonly path: string; readonly children?: readonly MenuNode[] };
const menuPaths = (items: readonly MenuNode[]): string[] =>
  items.flatMap((item) => [item.path, ...menuPaths(item.children ?? [])]);
const fleetPaths = (paths: readonly string[]): string[] =>
  paths.filter((path) => path.startsWith("/fleet/") || path === "/cadastros/viaturas").sort();
const defaultFleetPaths = {
  tenant_admin: ["/fleet/purchase-quotes", "/cadastros/viaturas", "/fleet/fuel", "/fleet/maintenance", "/fleet/purchase-orders", "/fleet/fines", "/fleet/insurance", "/fleet/damages", "/fleet/statement"].sort(),
  manager: ["/fleet/purchase-orders", "/fleet/purchase-quotes", "/cadastros/viaturas", "/fleet/fuel", "/fleet/maintenance", "/fleet/damages"].sort(),
  operator: ["/cadastros/viaturas", "/fleet/purchase-orders"],
  finance: ["/fleet/purchase-orders", "/fleet/purchase-quotes", "/fleet/fuel", "/fleet/maintenance", "/fleet/fines", "/fleet/insurance", "/fleet/statement"].sort(),
};

test("[R6 / decisão 01/01] menu oferece o padrão e preserva a concessão nominal", async () => {
  await withApi(async (api) => {
    for (const role of ["tenant_admin", "manager", "operator", "finance"] as const) {
      const reply = await api.call(api.user(role), role, "GET", "/api/v1/navigation/menu");
      assert.equal(reply.status, 200);
      const paths = menuPaths(reply.body.data);
      assert.ok(paths.length > 0, `${role}: o menu não pode vir vazio`);
      assert.deepEqual(fleetPaths(paths), defaultFleetPaths[role], `${role}: padrão aprovado`);
    }

    const manager = api.user("manager");
    await api.grantScreen(manager, "purchase_orders:read");
    await api.grantScreen(manager, SCREEN);
    const reply = await api.call(manager, "manager", "GET", "/api/v1/navigation/menu");
    assert.equal(reply.status, 200);
    assert.deepEqual(fleetPaths(menuPaths(reply.body.data)), defaultFleetPaths.manager);
  });
});

test("[R6] API de pedidos exige a chave de tela nas 7 rotas", async () => {
  await withApi(async (api) => {
    const order = `/api/v1/purchase-orders/${randomUUID()}`;
    const newOrder = { supplier_id: randomUUID(), yard_id: randomUUID(), title: "Pneus", items: [] };
    const receive = {
      client_action_id: randomUUID(), nf_number: "000123", nf_series: "01",
      received_at: "2026-12-28", due_date: "2027-01-31",
      items: [{ order_item_id: randomUUID(), quantity: "1.000" }],
    };
    const calls = [
      { role: "manager", method: "GET", path: "/api/v1/purchase-orders" },
      { role: "manager", method: "POST", path: "/api/v1/purchase-orders", body: newOrder },
      { role: "manager", method: "GET", path: order },
      { role: "manager", method: "PATCH", path: order, body: { title: "Outro" } },
      { role: "finance", method: "POST", path: `${order}/approve`, body: {} },
      { role: "finance", method: "POST", path: `${order}/reject`, body: { reason: "Sem verba" } },
      { role: "manager", method: "POST", path: `${order}/receive`, body: receive },
    ] as const;
    const actors = { manager: api.user("manager"), finance: api.user("finance") };
    // Este caso mede o portão de TELA; as ações já concedidas são dados da fixture, não o padrão do perfil.
    for (const actor of Object.values(actors)) {
      await api.grantScreen(actor, SCREEN, "deny");
      for (const permission of ["purchase_orders:read", "purchase_orders:create", "purchase_orders:update", "purchase_orders:approve", "purchase_orders:receive"])
        await api.grantScreen(actor, permission);
    }

    for (const call of calls) {
      const reply = await api.call(actors[call.role], call.role, call.method, call.path, "body" in call ? call.body : undefined);
      const label = `${call.role} ${call.method} ${call.path} sem a tela`;
      assert.equal(reply.status, 403, label);
      assert.equal(reply.body.error.reason, "permission_required", label);
      assert.ok(reply.body.error.message.includes(SCREEN), `${label}: o 403 é da tela, não da ação`);
    }

    await api.grantScreen(actors.manager, SCREEN);
    await api.grantScreen(actors.finance, SCREEN);
    const statuses: number[] = [];
    for (const call of calls) {
      const reply = await api.call(actors[call.role], call.role, call.method, call.path, "body" in call ? call.body : undefined);
      statuses.push(reply.status);
    }
    // Lista vazia responde 200; as demais passam da permissão e param no registro inexistente.
    assert.deepEqual(statuses, [200, 404, 404, 404, 404, 404, 404]);
  });
});

test("[R6] menu e guarda React de pedidos exigem domínio E tela", async () => {
  const flatten = (items: readonly (typeof NAVIGATION_REGISTRY)[number][]): (typeof NAVIGATION_REGISTRY)[number][] =>
    items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
  const entry = flatten(NAVIGATION_REGISTRY).find((item) => item.id === "fleet.purchase-orders");
  assert.ok(entry, "entrada fleet.purchase-orders ausente");
  assert.deepEqual(entry.requiredPermissions, ["purchase_orders:read"]);
  assert.deepEqual(entry.requiredScreenPermissions, [SCREEN]);

  const visible = (permissions: readonly string[]): boolean =>
    getMenuForCurrentUser({
      userId: "user-a",
      tenantId: randomUUID(),
      roles: ["manager"],
      permissions,
      enabledModules: ["vehicles"],
    }).some((item) => item.path === "/fleet/purchase-orders");
  assert.equal(visible(["purchase_orders:read"]), false, "só domínio esconde");
  assert.equal(visible([SCREEN]), false, "só tela esconde");
  assert.equal(visible(["purchase_orders:read", SCREEN]), true, "domínio e tela mostram");

  const app = await readFile(new URL("../frontend/src/App.tsx", import.meta.url), "utf8");
  const routeAt = app.indexOf('path="/fleet/purchase-orders"');
  assert.notEqual(routeAt, -1, "rota React ausente");
  const block = app.slice(routeAt, app.indexOf("<Route", routeAt));
  assert.ok(block.includes('<PermissionGuard permissions={["purchase_orders:read"]}>'), "domínio ausente no guard React");
  assert.ok(block.includes(`<PermissionGuard permissions={["${SCREEN}"]}>`), "tela ausente no guard React");

  const routes = await readFile(new URL("../src/modules/purchase-orders/purchase-order.routes.ts", import.meta.url), "utf8");
  const declared = routes.split("\n").filter((line) => /^\s*router\.(?:get|post|put|patch|delete)\(/.test(line));
  assert.equal(declared.length, 7, "as 7 rotas de pedidos");
  for (const line of declared) {
    assert.ok(line.includes("requirePermission(PURCHASE_ORDER_PERMISSIONS."), `ação ausente: ${line.trim().slice(0, 70)}`);
    assert.ok(line.includes("requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION)"), `tela ausente: ${line.trim().slice(0, 70)}`);
  }
});

// ---------- Arnês: armazenamento em memória com a concessão já dada + os roteadores reais com o resolvedor persistente ----------
type Reply = { readonly status: number; readonly body: any };
type Api = {
  user(role: Role): User;
  grantScreen(user: User, permission: string, effect?: "allow" | "deny"): Promise<void>;
  call(user: User, role: Role, method: string, path: string, body?: unknown): Promise<Reply>;
};

async function withApi(run: (api: Api) => Promise<void>): Promise<void> {
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const adapter = new MemoryCoreSaasAdapter(core);
  const tenant = core.createTenant({ name: "Frota nominal", modules: [...ALL_MODULES] });
  const user = (role: Role): User =>
    core.createUser({ tenantId: tenant.id, name: role, email: `r6-${randomUUID()}@example.com`, roles: [role] });

  // As concessões são lidas do mesmo armazenamento em que o serviço de organização grava.
  const authorization = new PersistentAuthorizationService(
    {
      listByUserForTenant: async (userId, tenantId) =>
        (await adapter.getUserForTenant(userId, tenantId)).roles.map((key) => ({ role: { id: `role-${key}`, key } })),
    },
    { listPermissionsByRoleId: async (id) => roleRows(id.slice("role-".length)).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    {
      listByUserForTenant: async (userId, tenantId) =>
        (await adapter.listUserPermissionGrants(userId, tenantId)).map((grant) => ({
          effect: grant.effect,
          starts_at: grant.startsAt,
          expires_at: grant.expiresAt,
          revoked_at: grant.revokedAt,
          permission: { key: grant.permission },
        })),
    },
    () => new Date(),
    async (tenantId) => (await adapter.getTenantForActor(tenantId, tenantId)).modules,
    async () => ({ organizationWide: true }),
  );
  const resolveAuthorization = (input: { readonly tenantId: string; readonly userId: string }) =>
    authorization.resolveForActor(input);

  const app = express();
  app.use(express.json());
  app.use(attachAuthenticatedActor());
  app.use("/api/v1/navigation", createNavigationRouter(adapter, { resolveAuthorization }));
  app.use("/api/v1", createPurchaseOrderRouter({ resolveAuthorization }));
  const server = app.listen(0, "127.0.0.1");

  try {
    const base = await baseUrlOf(server);
    await run({
      user,
      async grantScreen(target, permission, effect = "allow") {
        // F2a: a organização não libera a Frota. A liberação da plataforma entra direto no armazenamento em memória.
        (core as unknown as { permissionGrants: Map<string, UserPermissionGrant> }).permissionGrants.set(
          `${tenant.id}:${target.id}:${permission}:allow`,
          {
            id: randomUUID(),
            userId: target.id,
            permission,
            effect,
            startsAt: new Date(Date.now() - DAY),
            expiresAt: new Date(Date.now() + 30 * DAY),
            revokedAt: null,
            reason: "liberação nominal da tela",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        );
      },
      async call(actor, role, method, path, body) {
        const token = await signAccessToken({ user_id: actor.id, tenant_id: tenant.id, email: actor.email, roles: [role] });
        const response = await fetch(`${base}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : undefined };
      },
    });
  } finally {
    await closeServer(server);
  }
}

async function baseUrlOf(server: Server): Promise<string> {
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
