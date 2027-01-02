// Bloco S — o pedido atravessa dezenas de portões; o token é conferido uma vez por pedido E por texto do token. Sem banco.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mock, test, type TestContext } from "node:test";

import type { Request, Response } from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET = "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";

const { attachAuthenticatedActor, signAccessToken } = await import("../src/modules/auth/index.js");
const { sessionLiveness } = await import("../src/modules/auth/services/session-liveness.service.js");
const { tenantContextMiddleware } = await import("../src/modules/core-saas/middleware/tenant-context.middleware.js");
const { requirePermission } = await import("../src/modules/core-saas/middleware/rbac.middleware.js");
const { ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");

const person = (id: string) => ({ user_id: id, tenant_id: `org-${id}`, email: `${id}@example.test`, roles: ["manager"] as never });

function countChecks(t: TestContext): () => number {
  let checks = 0;
  const subtle = globalThis.crypto.subtle;
  const verify = subtle.verify;
  Object.defineProperty(subtle, "verify", { configurable: true, value: (...args: Parameters<typeof verify>) => {
    checks += 1;
    return verify.apply(subtle, args);
  } });
  t.after(() => { delete (subtle as { verify?: unknown }).verify; });
  return () => checks;
}

function requestWith(token: string, extra: Record<string, string> = {}, method = "POST") {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...extra };
  const request = { method, originalUrl: "/api/v1/x", headers, header: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
  return { request, headers };
}

/** Passa o pedido por um portão. `null` = seguiu adiante. */
async function gate(request: Request, options = {}): Promise<{ status: number; code?: string; reason?: string } | null> {
  let status = 0;
  let body: { error?: { code?: string; reason?: string } } | undefined;
  let passed = false;
  const response = { status(value: number) { status = value; return this; }, json(value: typeof body) { body = value; return this; } } as unknown as Response;
  await attachAuthenticatedActor(options)(request, response, () => { passed = true; });
  return passed ? null : { status, code: body?.error?.code, reason: body?.error?.reason };
}

const INVALID = { status: 401, code: "INVALID_TOKEN", reason: undefined };

test("46 portões no mesmo pedido: uma conferência; outro pedido confere de novo", async (t) => {
  const checks = countChecks(t);
  const token = await signAccessToken(person("a"));
  for (const expected of [1, 2]) {
    const { request } = requestWith(token);
    for (let n = 0; n < 46; n += 1) assert.equal(await gate(request), null);
    assert.equal(request.actor?.userId, "a");
    assert.equal(checks(), expected);
  }
});

test("token vencido, adulterado e sem assinatura seguem recusados em todo portão", async () => {
  const good = await signAccessToken(person("a"));
  const [head, , signature] = good.split(".");
  const claims = (over: object) => Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(good.split(".")[1]!, "base64url").toString()), ...over })).toString("base64url");
  const signed = (payload: string) => `${head}.${payload}.${createHmac("sha256", "dev-only-change-me").update(`${head}.${payload}`).digest("base64url")}`;
  // Controle: a assinatura feita aqui é a do sistema.
  assert.equal(await gate(requestWith(signed(claims({}))).request), null);
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const bad = {
    vencido: signed(claims({ exp: Math.floor(Date.now() / 1000) - 1 })),
    "outra organização sem assinar de novo": `${head}.${claims({ tenant_id: "org-b" })}.${signature}`,
    "sem assinatura": `${none}.${claims({})}.`,
  };
  for (const [label, token] of Object.entries(bad)) {
    const { request } = requestWith(token);
    for (const _ of [1, 2, 3]) assert.deepEqual(await gate(request), INVALID, label);
    assert.equal(request.actor, undefined, label);
  }
});

test("token que vence no meio do pedido é recusado no portão seguinte", async (t) => {
  const token = await signAccessToken(person("a"));
  const { request } = requestWith(token);
  assert.equal(await gate(request), null);
  const later = Date.now() + 16 * 60_000;
  const clock = mock.method(Date, "now", () => later);
  t.after(() => clock.mock.restore());
  assert.deepEqual(await gate(request), INVALID);
});

test("token trocado no meio do pedido confere tudo de novo: assinatura, pessoa e sessão", async (t) => {
  const checks = countChecks(t);
  const seen: string[] = [];
  const liveness = mock.method(sessionLiveness, "check", async ({ userId }: { userId: string }) => {
    seen.push(userId);
    return userId === "encerrada" ? "inactive" as const : "alive" as const;
  });
  t.after(() => liveness.mock.restore());
  const { request, headers } = requestWith(await signAccessToken(person("a")));
  assert.equal(await gate(request), null);
  headers.authorization = `Bearer ${await signAccessToken(person("b"))}`;
  assert.equal(await gate(request), null);
  assert.deepEqual([request.actor?.userId, request.actor?.tenantId, checks()], ["b", "org-b", 2]);
  headers.authorization = `Bearer ${await signAccessToken(person("encerrada"))}`;
  assert.deepEqual(await gate(request), { status: 401, code: "INVALID_TOKEN", reason: "session_inactive" });
  assert.deepEqual(seen, ["a", "b", "encerrada"]);
  headers.authorization = "Bearer adulterado";
  assert.deepEqual(await gate(request), INVALID);
});

test("token de troca de senha: só passa no portão que o aceita, em qualquer ordem", async () => {
  const token = await signAccessToken({ ...person("a"), scope: "password_change" });
  const refusal = { status: 403, code: "FORBIDDEN", reason: "password_change_required" };
  const { request } = requestWith(token);
  assert.deepEqual(await gate(request), refusal);
  assert.equal(await gate(request, { acceptPasswordChangeSession: true }), null);
  assert.deepEqual(await gate(request), refusal);
});

test("organização da tela continua conferida em cada portão", async () => {
  const { request, headers } = requestWith(await signAccessToken(person("a")));
  assert.equal(await gate(request), null);
  headers["x-screen-organization"] = "org-b";
  assert.equal((await gate(request))?.reason, "screen_organization_mismatch");
});

test("permissão retirada ou dada ao papel vale já no pedido seguinte, com o mesmo token", async (t) => {
  const manager = ROLE_PERMISSIONS.manager as unknown as string[];
  const original = [...manager];
  t.after(() => { manager.splice(0, manager.length, ...original); });
  const token = await signAccessToken(person("a"));
  async function enters(): Promise<boolean> {
    const { request } = requestWith(token);
    let passed = false;
    for (let n = 0; n < 3; n += 1) {
      assert.equal(await gate(request), null);
      const response = { status() { return this; }, json() { return this; } } as unknown as Response;
      passed = false;
      tenantContextMiddleware(request, response, () => {});
      await requirePermission("work_orders:read" as never)(request, response, () => { passed = true; });
      // Quem mexe na lista que recebeu não altera a do roteador seguinte.
      request.tenantContext!.permissions.splice(0);
    }
    return passed;
  }
  assert.equal(await enters(), true, "controle: o papel tem a permissão");
  manager.splice(manager.indexOf("work_orders:read"), 1);
  assert.equal(await enters(), false, "retirada");
  manager.push("work_orders:read");
  assert.equal(await enters(), true, "dada de novo");
});
