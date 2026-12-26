import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { createProfessionalStatementRouter } from "../src/modules/professional-statements/professional-statement.routes.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

import { resolveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { resolveUsersReach } from "../src/modules/core-saas/access-scope/user-target-reach.js";
import { InMemoryProfessionalStatementRepository } from "../src/modules/professional-statements/professional-statement.repository.js";
import { ProfessionalStatementService } from "../src/modules/professional-statements/professional-statement.service.js";

grantFleetScreensForRouteTests();

async function fixture(t: TestContext) {
  const tenantId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), roles: [], permissions: [] };
  const profiles = { A: randomUUID(), B: randomUUID(), AB: randomUUID(), self: randomUUID() };
  const owners = { A: randomUUID(), B: randomUUID(), AB: randomUUID(), self: actor.userId.toUpperCase() };
  const yardA = randomUUID();
  const yardB = randomUUID();
  const scope = (...yards: string[]) => resolveUserAccessScope(yards.map((resourceId) => ({ type: "YARD", resourceId })));
  const scopes = new Map([
    [owners.A, scope(yardA)],
    [owners.B, scope(yardB)],
    [owners.AB, scope(yardA, yardB)],
  ]);
  const repository = new InMemoryProfessionalStatementRepository();
  let actorScope = scope(yardA);
  const reach: typeof resolveUsersReach = async (input) => {
    assert.equal(input.tenantId, tenantId);
    assert.equal(input.actorUserId, actor.userId);
    assert.equal(input.userIds.length, 1);
    return { actorScope, scopeOf: (id) => scopes.get(id) ?? scope() };
  };
  const service = new ProfessionalStatementService(repository, async (tenant, id) => {
    const key = (Object.keys(profiles) as (keyof typeof profiles)[]).find((name) => profiles[name] === id);
    return tenant === tenantId && key ? { userId: owners[key], fullName: key } : undefined;
  }, reach);
  const ledger = async () => Promise.all([profiles.B, profiles.AB].map(async (operatorProfileId) => {
    const entries = await repository.findLedger({ tenantId, operatorProfileId });
    return {
      count: entries.length,
      cents: entries.reduce((sum, entry) => sum + Math.round(entry.amount * 100), 0),
      entries,
    };
  }));
  const token = await signAccessToken({
    tenant_id: tenantId, user_id: actor.userId, email: "teste@example.invalid", roles: ["finance"],
  });
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createProfessionalStatementRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/professional-statements`;
  async function call(method: string, path: string, body?: unknown) {
    const result = await fetch(base + path, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: result.status, body: await result.json() };
  }
  return {
    actor, profiles, owners, service, ledger, call,
    allowBoth: () => { actorScope = scope(yardA, yardB); },
    restrict: () => { actorScope = scope(yardA); },
  };
}

function adjustment(operator_profile_id: string, direction = "debit") {
  return {
    operator_profile_id, direction, description: "Ajuste", amount: 12.34,
    installment_total: 2, first_due_date: "2027-01-10", client_action_id: randomUUID(),
  };
}

test("T-USR-60 · débito e crédito, recusa sem alterar B ou AB, inclusive no reenvio", async (t) => {
  const { actor, profiles, service, ledger, call, allowBoth, restrict } = await fixture(t);
  for (const direction of ["debit", "credit"]) {
    const missing = await call("POST", "", adjustment(randomUUID(), direction));
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.reason, "operator_profile_not_found");
    for (const target of ["B", "AB"] as const) {
      const body = adjustment(profiles[target], direction);
      const before = await ledger();
      const result = await call("POST", "", body);
      if (target === "B") assert.deepEqual(result, missing);
      else assert.deepEqual([result.status, result.body.error.reason], [403, "target_not_manageable"]);
      assert.deepEqual(await ledger(), before);

      allowBoth();
      await service.createAdjustment(actor, body);
      restrict();
      const saved = await ledger();
      assert.deepEqual(await call("POST", "", body), result);
      assert.deepEqual(await ledger(), saved);
    }
    const accepted = await call("POST", "", adjustment(profiles.A, direction));
    assert.equal(accepted.status, 201);
    assert.equal(accepted.body.data.installments.length, 2);
  }
  await assert.rejects(service.createAdjustment(actor, adjustment(profiles.self)), { statusCode: 403, reason: "target_not_manageable" });
});

test("T-USR-61 · extrato e grupo de B equivalem ao UUID aleatório, AB é legível", async (t) => {
  const { actor, profiles, service, call, allowBoth, restrict } = await fixture(t);
  allowBoth();
  const [b] = await service.createAdjustment(actor, adjustment(profiles.B));
  const [ab] = await service.createAdjustment(actor, adjustment(profiles.AB));
  restrict();
  const read = (id: string) => call("GET", "?operator_profile_id=" + id);
  const group = (id: string) => call("GET", "/" + id);
  const missing = await read(randomUUID());
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.reason, "operator_profile_not_found");
  assert.deepEqual(await read(profiles.B), missing);
  const missingGroup = await group(randomUUID());
  assert.equal(missingGroup.status, 404);
  assert.equal(missingGroup.body.error.reason, "statement_group_not_found");
  assert.deepEqual(await group(b!.groupId), missingGroup);

  const visible = await read(profiles.AB);
  assert.equal(visible.status, 200);
  assert.equal(visible.body.pagination.total, 2);
  assert.equal((await group(ab!.groupId)).status, 200);
  assert.equal((await read(profiles.self)).status, 200);
});

test("T-USR-62 · editar e retirar B ou AB preserva as parcelas", async (t) => {
  const { actor, profiles, service, call, ledger, allowBoth, restrict } = await fixture(t);
  allowBoth();
  const [b] = await service.createAdjustment(actor, adjustment(profiles.B));
  const [ab] = await service.createAdjustment(actor, adjustment(profiles.AB));
  restrict();
  const [a] = await service.createAdjustment(actor, adjustment(profiles.A));
  for (const method of ["PATCH", "DELETE"]) {
    const change = (id: string) => call(method, "/" + id, method === "PATCH" ? { description: "Alterado" } : undefined);
    const before = await ledger();
    const missing = await change(randomUUID());
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.reason, "statement_group_not_found");
    assert.deepEqual(await ledger(), before);
    assert.deepEqual(await change(b!.groupId), missing);
    assert.deepEqual(await ledger(), before);
    const denied = await change(ab!.groupId);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.reason, "target_not_manageable");
    assert.deepEqual(await ledger(), before);
    const accepted = await change(a!.groupId);
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.data.description, "Alterado");
  }
  assert.equal((await call("GET", "/" + a!.groupId)).status, 404);
});
