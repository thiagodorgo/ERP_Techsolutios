import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  M01_ADMIN_BORN_BLOCKED,
  ROLE_PERMISSIONS,
  resolvePermissionsForRoles,
  type Role,
} from "../src/modules/core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { canAccessRequiredYard, resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { InMemoryImpoundRepository } from "../src/modules/impound/impound.repository.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess, ImpoundStatus } from "../src/modules/impound/impound.types.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

const M01_KEYS = ["impound:hold", "impound:void", "release:revert"] as const;
const ADMINS = ["super_admin", "platform_admin", "tenant_admin"] as const satisfies readonly Role[];

function persistent(roles: readonly Role[], grants: readonly string[] = []) {
  return new PersistentAuthorizationService(
    { listByUserForTenant: async () => roles.map((key) => ({ role: { id: `role-${key}`, key } })) },
    { listPermissionsByRoleId: async (id: string) => (ROLE_PERMISSIONS[id.slice(5) as Role] ?? []).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => grants.map((key) => ({ effect: "allow" as const, starts_at: new Date(0), expires_at: null, revoked_at: null, permission: { key } })) },
    () => new Date("2026-12-16T12:00:00Z"),
  );
}

test("T-11 born-block M01 usa o mesmo efetivo em memoria e no login", async () => {
  assert.deepEqual([...M01_ADMIN_BORN_BLOCKED].sort(), [...M01_KEYS].sort());
  for (const role of ADMINS) {
    for (const roles of [[role], [role, "manager"]] as const) {
      const memory = resolvePermissionsForRoles(roles);
      const login = await persistent(roles, M01_KEYS).resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });
      for (const key of M01_KEYS) {
        assert.equal(memory.includes(key), false, `${roles.join("+")} memoria conserva ${key}`);
        assert.equal(login.permissions.includes(key), false, `${roles.join("+")} login conserva ${key}`);
      }
    }
  }
  for (const role of ["manager", "legacy_yard_supervisor", "legacy_unit_manager", "legacy_unit_authority_manager"] as const) {
    const login = await persistent([role]).resolveForActor({ tenantId: randomUUID(), userId: randomUUID() });
    assert.equal(login.permissions.includes("impound:hold"), true, `${role} sem hold`);
  }
});

test("T-08 escopo YARD nao e ampliado por autoridade coincidente", () => {
  const yardA = randomUUID();
  const yardB = randomUUID();
  const authority = randomUUID();
  const scope = resolveUserAccessScope([
    { type: "YARD", resourceId: yardA },
    { type: "AUTHORITY", resourceId: authority },
  ]);
  assert.equal(canAccessRequiredYard(scope, yardA), true);
  assert.equal(canAccessRequiredYard(scope, yardB), false);
  assert.equal(canAccessRequiredYard(scope, undefined), false);
  assert.equal(canAccessRequiredYard(resolveUserAccessScope([{ type: "ORGANIZATION", resourceId: null }]), yardB), true);
});

test("T-01 hold retorna a origem persistida em cada etapa permitida", async () => {
  for (const origin of ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED"] as const satisfies readonly ImpoundStatus[]) {
    const repo = new InMemoryImpoundRepository();
    const service = new ImpoundService(repo);
    const tenantId = randomUUID();
    const actor = { tenantId, userId: randomUUID(), roles: ["manager"] as const, permissions: ROLE_PERMISSIONS.manager };
    const process: ImpoundProcess = {
      id: randomUUID(), tenantId, yardId: randomUUID(), profileId: randomUUID(),
      vehicleUnidentified: false, originAuthority: "Autoridade de teste", status: origin,
      custodySeqHead: 0, createdAt: new Date(), updatedAt: new Date(),
    };
    repo.seedProcessForTests(process);
    const held = await service.holdProcess(actor, process.id, { foundation: "Ordem judicial documentada" });
    assert.equal(held.process.status, "JUDICIAL_HOLD");
    assert.equal(held.hold.originStatus, origin);
    await assert.rejects(
      service.transition(actor, process.id, { to: "ACTIVE_CUSTODY", reason: "Tentativa de contorno" }),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 409
        && (error as { reason?: string }).reason === "impound_exit_held",
    );
    const released = await service.releaseHold(actor, process.id, {
      reason: "Ordem revogada", document_reference: "OFICIO-123",
    });
    assert.equal(released.process.status, origin);
    assert.equal(released.hold.releasedBy, actor.userId);
    assert.equal((await repo.findProcessById(tenantId, process.id))?.status, origin);
  }
});

test("T-02 hold apos venda bloqueia saida sem desfazer a venda e levantamento libera", async () => {
  const repo = getMemoryImpoundRepositoryForTests(); // o da cobrança em memória: a saída confere a dívida
  const service = new ImpoundService(repo);
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["manager"] as const, permissions: ROLE_PERMISSIONS.manager };
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId, yardId: randomUUID(), profileId: randomUUID(),
    vehicleUnidentified: false, originAuthority: "Autoridade de teste", status: "AUCTION_CLOSED",
    custodySeqHead: 0, createdAt: new Date(), updatedAt: new Date(),
  };
  repo.seedProcessForTests(process);
  const hold = await service.holdProcess(actor, process.id, { foundation: "Ordem judicial documentada" });
  assert.equal(hold.process.status, "AUCTION_CLOSED");
  const body = { destination_type: "OTHER", exit_at: new Date().toISOString(), reason: "Retirada documentada", ...(await authorizedExit(actor, process.id)) };
  await assert.rejects(service.exitToOtherDestination(actor, process.id, body), (error: unknown) =>
    (error as { statusCode?: number; reason?: string }).statusCode === 409
    && (error as { reason?: string }).reason === "impound_exit_held");
  assert.equal((await repo.findProcessById(tenantId, process.id))?.status, "AUCTION_CLOSED");
  await service.releaseHold(actor, process.id, { reason: "Ordem levantada", document_reference: "OFICIO-123" });
  // B-LEG-M06-05a: levantada a ordem, o arrematado segue sem saída genérica; só a retirada do arrematante o entrega.
  await assert.rejects(service.exitToOtherDestination(actor, process.id, body), (error: unknown) =>
    (error as { statusCode?: number; reason?: string }).statusCode === 409
    && (error as { reason?: string }).reason === "exit_requires_auction_pickup");
  assert.equal((await repo.findProcessById(tenantId, process.id))?.status, "AUCTION_CLOSED");

  // Em custódia, cuja origem admite a saída, só a ordem ativa a impede: levantada, a saída acontece.
  const custody: ImpoundProcess = { ...process, id: randomUUID(), status: "ACTIVE_CUSTODY" };
  repo.seedProcessForTests(custody);
  const custodyBody = { ...body, ...(await authorizedExit(actor, custody.id)) };
  await service.holdProcess(actor, custody.id, { foundation: "Ordem judicial documentada" });
  await assert.rejects(service.exitToOtherDestination(actor, custody.id, custodyBody), (error: unknown) =>
    (error as { statusCode?: number; reason?: string }).statusCode === 409
    && (error as { reason?: string }).reason === "impound_exit_held");
  await service.releaseHold(actor, custody.id, { reason: "Ordem levantada", document_reference: "OFICIO-123" });
  const exit = await service.exitToOtherDestination(actor, custody.id, custodyBody);
  assert.equal(exit.process.status, "TRANSFERRED_OUT");
});

test("T-03 void logico preserva processo e trilha", async () => {
  const repo = new InMemoryImpoundRepository();
  const service = new ImpoundService(repo);
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: ["legacy_unit_manager"] as const,
    permissions: ROLE_PERMISSIONS.legacy_unit_manager };
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId, yardId: randomUUID(), profileId: randomUUID(),
    vehicleUnidentified: false, originAuthority: "Autoridade de teste", status: "ACTIVE_CUSTODY",
    custodySeqHead: 0, createdAt: new Date(), updatedAt: new Date(),
  };
  repo.seedProcessForTests(process);
  const action = await service.voidProcess(actor, process.id, {
    reason: "Cadastro duplicado documentado", client_action_id: randomUUID(),
  });
  assert.equal(action.process.status, "CANCELLED");
  assert.equal((await repo.findProcessById(tenantId, process.id))?.status, "CANCELLED");
  assert.equal((await repo.listEvents(tenantId, process.id)).at(-1)?.type, "STATUS_CHANGE");
  assert.equal(action.voidAction.processId, process.id);
});
