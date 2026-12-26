import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import express from "express";
import { attachAuthenticatedActor, signAccessToken } from "../src/modules/auth/index.js";
import { applyCashOutBornBlock, resolvePermissionsForRoles, type Role } from "../src/modules/core-saas/permissions/catalog.js";
import { createCashOutRouter } from "../src/modules/financial-cash-sessions/cash-out.routes.js";

const session = "9a1a2a3a-1111-4111-8111-111111111111";
const tenant = "9a1a2a3a-2222-4222-8222-222222222222";
const matrix: ReadonlyArray<[Role, boolean, boolean]> = [
  ["tenant_admin", true, true], ["manager", true, true], ["legacy_release_operator", true, false],
  ["legacy_yard_supervisor", true, true], ["legacy_unit_manager", true, true],
  ["legacy_yard_operator", false, false], ["legacy_unit_authority_manager", false, false],
  ["finance", false, false], ["super_admin", false, false], ["platform_admin", false, false],
];

test("concessões de saída e aprovação coincidem com a matriz de papéis", () => {
  for (const [role, register, approve] of matrix) {
    const effective: readonly string[] = resolvePermissionsForRoles([role]);
    assert.equal(effective.includes("charging:cash_out"), register, `${role}: registro`);
    assert.equal(effective.includes("charging:cash_out_approve"), approve, `${role}: aprovação`);
  }
});

test("bloqueio de plataforma também barra concessão individual e respeita papel misto", () => {
  const permissions = ["charging:cash_out", "charging:cash_out_approve"];
  assert.deepEqual(applyCashOutBornBlock(permissions, ["platform_admin"]), []);
  assert.deepEqual(applyCashOutBornBlock(permissions, ["super_admin"]), []);
  assert.deepEqual(applyCashOutBornBlock(permissions, ["platform_admin", "legacy_release_operator"]), ["charging:cash_out"]);
  assert.deepEqual(applyCashOutBornBlock(permissions, ["platform_admin", "manager"]), permissions);
});

test("matriz JWT positiva e negativa usa a identidade autenticada nas duas portas", async () => {
  const observed: string[] = [];
  const app = express();
  app.use(express.json());
  app.use(attachAuthenticatedActor(), createCashOutRouter(
    async () => ({ register: async (actor: { userId: string }) => { observed.push(actor.userId); return { id: "out", status: "paid", entryId: "entry" }; } }) as never,
    async () => ({ read: async () => 5000, write: async () => 5000 }) as never,
    async () => ({ approve: async (actor: { userId: string }) => { observed.push(actor.userId); return { id: "out", status: "paid", entryId: "entry" }; }, reject: async () => ({ id: "out", status: "rejected" }), listPending: async () => ({ items: [], total: 0 }) }) as never,
  ));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address(); assert.ok(addr && typeof addr !== "string");
    for (const [role, register, approve] of matrix) {
      const user = randomUUID();
      const token = await signAccessToken({ user_id: user, tenant_id: tenant, email: "fixture@example.invalid", roles: [role] });
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const paid = await fetch(`http://127.0.0.1:${addr.port}/yard-cash-sessions/${session}/cash-outs`, { method: "POST", headers, body: "{}" });
      assert.equal(paid.status, register ? 201 : 403, `${role}: registro`);
      const decision = await fetch(`http://127.0.0.1:${addr.port}/yard-cash-sessions/cash-outs/${session}/approve`, { method: "POST", headers, body: "{}" });
      assert.equal(decision.status, approve ? 200 : 403, `${role}: aprovação`);
      const expected = Number(register) + Number(approve);
      assert.equal(observed.filter((id) => id === user).length, expected, `${role}: ator autenticado`);
    }
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("JWT de operador acessa estorno pela rota do agregado, com identidade do token", async () => {
  const observed: string[] = [];
  const app = express(); app.use(express.json());
  app.use(attachAuthenticatedActor(), createCashOutRouter(async () => ({
    register: async () => ({ id: "out", status: "paid" }),
    reverse: async (actor: { userId: string }, id: string, body: { reason: string }) => {
      observed.push(`${actor.userId}:${id}:${body.reason}`);
      return { id, status: "cancelled", entryId: "entry", counterEntryId: "counter" };
    },
  }) as never));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address(); assert.ok(addr && typeof addr !== "string");
    const user = randomUUID();
    const token = await signAccessToken({ user_id: user, tenant_id: tenant, email: "fixture@example.invalid", roles: ["legacy_release_operator"] });
    const response = await fetch(`http://127.0.0.1:${addr.port}/yard-cash-sessions/cash-outs/${session}/reverse`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ reason: "Correção" }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(observed, [`${user}:${session}:Correção`]);
    assert.equal(((await response.json()) as { data: { counterEntryId: string } }).data.counterEntryId, "counter");
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});
