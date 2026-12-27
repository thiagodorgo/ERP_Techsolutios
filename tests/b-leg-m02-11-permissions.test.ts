// B-LEG-M02-11 (R4) — provas de permissão do bloco: T-11A-15 (trava de regressão do gate de `complete`) e
// T-11A-20 (tenant_admin recebe as quatro canônicas por lista explícita; super_admin/platform_admin seguem
// born-blocked). Camada memória + resolvedor persistente com repositórios stub; a camada -db vive em
// b-leg-m05-08a-born-block-grants-db.test.ts e (drill de catálogo×banco) em outro arquivo.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import {
  PRESENTATION_ADMIN_BORN_BLOCKED,
  PRESENTATION_BORN_BLOCKED_ROLES,
  ROLE_PERMISSIONS,
  resolvePermissionsForRoles,
  type Permission,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { createImpoundRouter } from "../src/modules/impound/impound.routes.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPresentationRepositoryForTests, resetPresentationRuntimeForTests } from "../src/modules/impound/impound.presentation.service.js";
import { resetNotificationRuntimeForTests } from "../src/modules/impound/impound.notifications.service.js";
import { presentationAct } from "./helpers/presentation-proof.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";

const KEYS = ["presentation:read", "presentation:manage", "presentation:void", "screen:patios.presentations"] as const satisfies readonly Permission[];
const ADMINS = ["super_admin", "platform_admin"] as const satisfies readonly Role[];

const app = express();
app.use(express.json());
app.use("/api/v1", createImpoundRouter());
const server = app.listen(0, "127.0.0.1");
const listening = new Promise<void>((resolve) => server.once("listening", () => resolve()));
after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

type Reply = { status: number; json: any };
async function call(method: string, urlPath: string, headers: Record<string, string>, body?: unknown): Promise<Reply> {
  await listening;
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${urlPath}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: response.status, json };
}
async function headersFor(tenantId: string, role: string): Promise<Record<string, string>> {
  const userId = randomUUID();
  await getMemoryUserAccessScopeStoreForTests().replace({
    tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  return { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role };
}
function processRow(tenantId: string): ImpoundProcess {
  const now = new Date();
  return { id: randomUUID(), tenantId, vehiclePlate: "TST1A23", vehicleUnidentified: false, profileId: randomUUID(), status: "RELEASED_FOR_REPAIR", originAuthority: "Autoridade de teste", custodySeqHead: 0, createdAt: now, updatedAt: now };
}
function scene() {
  resetPresentationRuntimeForTests(); resetNotificationRuntimeForTests(); resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const row = processRow(tenantId);
  getMemoryImpoundRepositoryForTests().seedProcessForTests(row);
  getMemoryPresentationRepositoryForTests().registerForRepairReleaseForTests({ id: randomUUID(), tenantId, processId: row.id, kind: "FOR_REPAIR", status: "AUTHORIZED", repairDeadline: new Date(Date.now() + 86_400_000) });
  return { tenantId, processId: row.id };
}
const base = (processId: string) => `/impound-processes/${processId}/presentations`;

// Resolvedor persistente com repositórios stub (mesma montagem de b-leg-m05-08a-permissions.test.ts).
type Grant = { effect: "allow" | "deny"; key: string; expiresAt?: Date | null };
function persistent(roleKeys: readonly string[], grants: readonly Grant[] = []) {
  const rows = roleKeys.map((key) => ({ role: { id: `role-${key}`, key } }));
  const permissionsByRoleId = new Map(roleKeys.map((key) => [`role-${key}`, (ROLE_PERMISSIONS[key as Role] ?? []) as readonly string[]]));
  const now = new Date("2026-12-13T12:00:00.000Z");
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => rows },
    { listPermissionsByRoleId: async (id: string) => (permissionsByRoleId.get(id) ?? []).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants.map((grant) => ({ effect: grant.effect, starts_at: new Date("2026-01-01T00:00:00.000Z"), expires_at: grant.expiresAt ?? null, revoked_at: null, permission: { key: grant.key } })) },
    () => now,
  );
}
const resolve = (service: PersistentAuthorizationService) => service.resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });

test("B-LEG-M02-11 T-11A-15: complemento baixa pela chave canônica e operadores de pátio/liberação recebem 403", async () => {
  // Conjunto do complemento (fonte única ROLE_PERMISSIONS): read+tela+manage e as 2 de notificação; sem transition/void.
  const compl = ROLE_PERMISSIONS.legacy_complement_notify_presentations as readonly string[];
  for (const key of ["presentation:read", "screen:patios.presentations", "presentation:manage", "impound:notify", "impound:read_notifications"] as const) {
    assert.equal(compl.includes(key), true, `complemento tem ${key}`);
  }
  for (const key of ["impound:transition", "presentation:void"] as const) {
    assert.equal(compl.includes(key), false, `complemento NÃO tem ${key}`);
  }
  // Os dois operadores têm leitura+tela, mas NÃO a chave de baixa.
  for (const role of ["legacy_yard_operator", "legacy_release_operator"] as const) {
    const keys = ROLE_PERMISSIONS[role] as readonly string[];
    assert.equal(keys.includes("presentation:read"), true, `${role} tem presentation:read`);
    assert.equal(keys.includes("screen:patios.presentations"), true, `${role} tem screen:patios.presentations`);
    assert.equal(keys.includes("presentation:manage"), false, `${role} NÃO tem presentation:manage`);
  }

  // O complemento atravessa o gate de `complete` (presentation:manage); os dois operadores recebem 403.
  const s = scene();
  const made = await call("POST", base(s.processId), await headersFor(s.tenantId, "manager"), {});
  assert.equal(made.status, 201, "preparo da apresentação");
  const id = made.json.data?.id ?? made.json.id;
  const ok = await call("POST", `${base(s.processId)}/${id}/complete`, await headersFor(s.tenantId, "legacy_complement_notify_presentations"), await presentationAct(s.tenantId, id));
  assert.equal(ok.status, 200, `complemento completa via presentation:manage -> ${JSON.stringify(ok.json)}`);

  for (const role of ["legacy_yard_operator", "legacy_release_operator"] as const) {
    const sn = scene();
    const mk = await call("POST", base(sn.processId), await headersFor(sn.tenantId, "manager"), {});
    const pid = mk.json.data?.id ?? mk.json.id;
    const denied = await call("POST", `${base(sn.processId)}/${pid}/complete`, await headersFor(sn.tenantId, role), {});
    assert.equal(denied.status, 403, `${role}: complete -> 403`);
  }
});

test("B-LEG-M02-11 T-11A-20: tenant_admin recebe as quatro por lista explícita; admins de plataforma seguem bloqueados", async () => {
  // (a) super_admin/platform_admin puros: sem as 4 chaves (memória + persistente) e 403 nas rotas.
  for (const admin of ADMINS) {
    const mem = resolvePermissionsForRoles([admin]);
    for (const key of KEYS) assert.equal(mem.includes(key), false, `memória ${admin} sem ${key}`);
    const p = await resolve(persistent([admin]));
    for (const key of KEYS) assert.equal(p.permissions.includes(key), false, `persistente ${admin} sem ${key}`);
    assert.equal(p.permissions.includes("impound:read"), true, `${admin}: o resto do efetivo segue`);
    const sc = scene();
    assert.equal((await call("GET", "/impound-presentations", await headersFor(sc.tenantId, admin))).status, 403, `${admin}: lista 403`);
    assert.equal((await call("POST", base(sc.processId), await headersFor(sc.tenantId, admin), {})).status, 403, `${admin}: criação 403`);
  }

  // (b) papel misto super/platform + manager OU + tenant_admin: born-block absoluto vence (memória + persistente) e 403.
  for (const admin of ADMINS) {
    for (const partner of ["manager", "tenant_admin"] as const) {
      const mem = resolvePermissionsForRoles([admin, partner]);
      for (const key of KEYS) assert.equal(mem.includes(key), false, `memória ${admin}+${partner} sem ${key}`);
      const p = await resolve(persistent([admin, partner]));
      for (const key of KEYS) assert.equal(p.permissions.includes(key), false, `persistente ${admin}+${partner} sem ${key}`);
    }
    const sc = scene();
    assert.equal((await call("POST", base(sc.processId), await headersFor(sc.tenantId, `${admin},tenant_admin`), {})).status, 403, `${admin}+tenant_admin criação 403`);
  }

  // (c) grant allow individual de cada chave NÃO recompõe para admin bloqueado (persistente).
  for (const admin of ADMINS) {
    for (const key of KEYS) {
      const g = await resolve(persistent([admin], [{ effect: "allow", key }]));
      assert.equal(g.permissions.includes(key), false, `${admin} + grant allow ${key} segue sem a chave`);
      assert.deepEqual(g.deniedPermissions, []);
    }
  }

  // (d) tenant_admin puro e misto com manager recebem as 4 e atravessam os gates (memória + persistente + rota).
  for (const roles of [["tenant_admin"], ["tenant_admin", "manager"]] as const) {
    const mem = resolvePermissionsForRoles([...roles]);
    for (const key of KEYS) assert.equal(mem.includes(key), true, `memória ${roles.join("+")} com ${key}`);
    const p = await resolve(persistent([...roles]));
    for (const key of KEYS) assert.equal(p.permissions.includes(key), true, `persistente ${roles.join("+")} com ${key}`);
  }
  const ta = scene();
  const created = await call("POST", base(ta.processId), await headersFor(ta.tenantId, "tenant_admin"), {});
  assert.equal(created.status, 201, `tenant_admin criação -> ${JSON.stringify(created.json)}`);
  const pid = created.json.data?.id ?? created.json.id;
  assert.equal((await call("POST", `${base(ta.processId)}/${pid}/complete`, await headersFor(ta.tenantId, "tenant_admin"), await presentationAct(ta.tenantId, pid))).status, 200, "tenant_admin completa (presentation:manage)");
  const ve = scene();
  const made2 = await call("POST", base(ve.processId), await headersFor(ve.tenantId, "tenant_admin"), {});
  const pid2 = made2.json.data?.id ?? made2.json.id;
  assert.equal((await call("POST", `${base(ve.processId)}/${pid2}/void`, await headersFor(ve.tenantId, "tenant_admin"), await presentationAct(ve.tenantId, pid2))).status, 200, "tenant_admin anula (presentation:void)");

  // (e) deny individual continua prevalecendo sobre a lista explícita.
  const denied = await resolve(persistent(["tenant_admin"], [{ effect: "deny", key: "presentation:manage" }]));
  assert.equal(denied.permissions.includes("presentation:manage"), false);
  assert.deepEqual(denied.deniedPermissions, ["presentation:manage"]);
  assert.equal(denied.permissions.includes("presentation:read"), true, "deny de manage não remove read");

  // Sanidade das fontes canônicas usadas por M11-11/M11-14.
  assert.deepEqual([...PRESENTATION_ADMIN_BORN_BLOCKED].sort(), [...KEYS].sort());
  assert.deepEqual([...PRESENTATION_BORN_BLOCKED_ROLES].sort(), [...ADMINS].sort());
});