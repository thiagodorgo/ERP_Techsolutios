import assert from "node:assert/strict";
import test, { after } from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const originalFetch = globalThis.fetch;
const adapter = await import("../src/modules/auth/auth.adapter");

after(() => {
  globalThis.fetch = originalFetch;
});

test("T-01B-2 — organização suspensa tem frase própria, em PT-BR de negócio", () => {
  assert.equal(
    adapter.LOGIN_ORG_SUSPENDED_MESSAGE,
    "O acesso da sua organização está suspenso. Fale com o administrador da sua organização.",
  );
  assert.equal(
    adapter.readLoginErrorMessage(403, "FORBIDDEN", "tenant_suspended"),
    adapter.LOGIN_ORG_SUSPENDED_MESSAGE,
  );
  assert.notEqual(adapter.LOGIN_ORG_SUSPENDED_MESSAGE, adapter.PASSWORD_CHANGE_MESSAGES.user_inactive);
  assert.notEqual(adapter.LOGIN_ORG_SUSPENDED_MESSAGE, "Não foi possível autenticar agora.");
  assert.doesNotMatch(adapter.LOGIN_ORG_SUSPENDED_MESSAGE, /tenant|suspended|FORBIDDEN/i);
});

test("T-01B-3 — o login repassa o motivo e a tela recebe a frase de organização suspensa", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({
      error: { code: "FORBIDDEN", reason: "tenant_suspended", message: "Organization is suspended." },
    }), { status: 403, headers: { "content-type": "application/json" } })) as typeof fetch;

  await assert.rejects(
    adapter.loginWithJwt({ tenantId: "org", email: "pessoa@example.test", password: "senha" }),
    { message: adapter.LOGIN_ORG_SUSPENDED_MESSAGE },
  );
});

test("T-01B-4 — só o 403 com tenant_suspended muda; os outros estados ficam byte-idênticos", () => {
  assert.equal(
    adapter.readLoginErrorMessage(401, undefined, "tenant_suspended"),
    "Organização, e-mail ou senha inválidos.",
  );
  assert.equal(
    adapter.readLoginErrorMessage(403, "FORBIDDEN", "outro"),
    "Não foi possível autenticar agora.",
  );
  assert.equal(
    adapter.readLoginErrorMessage(403, "FORBIDDEN", "user_inactive"),
    adapter.PASSWORD_CHANGE_MESSAGES.user_inactive,
  );
});
