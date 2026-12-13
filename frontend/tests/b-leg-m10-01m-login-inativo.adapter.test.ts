import assert from "node:assert/strict";
import test, { after } from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const originalFetch = globalThis.fetch;
const adapter = await import("../src/modules/auth/auth.adapter");

after(() => {
  globalThis.fetch = originalFetch;
});

test("T-M6 — o reason user_inactive reutiliza a mensagem aprovada sem alterar os demais estados", () => {
  const inactive = adapter.readLoginErrorMessage(403, "FORBIDDEN", "user_inactive");
  assert.equal(inactive, adapter.PASSWORD_CHANGE_MESSAGES.user_inactive);
  assert.equal(adapter.readLoginErrorMessage(403, "FORBIDDEN", "tenant_suspended"), "Não foi possível autenticar agora.");
  assert.equal(adapter.readLoginErrorMessage(401), "Organização, e-mail ou senha inválidos.");
  assert.equal(adapter.readLoginErrorMessage(409), "Sua senha vale em mais de uma organização. Selecione a organização para entrar.");
  assert.equal(adapter.readLoginErrorMessage(423), "Conta bloqueada. Solicite suporte ao administrador.");
  assert.equal(adapter.readLoginErrorMessage(429), "Muitas tentativas. Aguarde alguns minutos e tente novamente.");

  for (const message of [
    inactive,
    adapter.readLoginErrorMessage(403, "FORBIDDEN", "tenant_suspended"),
    adapter.readLoginErrorMessage(401),
    adapter.readLoginErrorMessage(409),
    adapter.readLoginErrorMessage(423),
    adapter.readLoginErrorMessage(429),
  ]) {
    assert.doesNotMatch(message, /tenant/i);
  }
});

test("T-M6b — o login passa error.reason ao mapeamento de mensagem", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({
      error: { code: "FORBIDDEN", reason: "user_inactive", message: "x" },
    }), { status: 403, headers: { "content-type": "application/json" } })) as typeof fetch;

  await assert.rejects(
    adapter.loginWithJwt({ tenantId: "org", email: "pessoa@example.test", password: "senha" }),
    { message: adapter.PASSWORD_CHANGE_MESSAGES.user_inactive },
  );
});
