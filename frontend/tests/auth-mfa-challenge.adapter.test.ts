import assert from "node:assert/strict";
import test from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const adapter = await import("../src/modules/auth/auth.adapter");

function response(status: number, error: Record<string, unknown>) {
  return new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });
}

test("T-W1 os dois desafios 401 preservam o passe em erro tipado, antes de credenciais inválidas", async () => {
  for (const [code, purpose] of [["MFA_REQUIRED", "verify"], ["MFA_ENROLLMENT_REQUIRED", "enroll"]] as const) {
    globalThis.fetch = (async () => response(401, {
      code,
      challenge_token: `passe-${purpose}`,
      challenge_expires_in: 300,
      methods: ["totp", "recovery_code"],
    })) as typeof fetch;
    await assert.rejects(
      adapter.loginWithJwt({ tenantId: "org", email: "pessoa@example.test", password: "senha" }),
      (error: unknown) => {
        assert(error instanceof adapter.SecondFactorChallengeError);
        assert.equal(error.challenge.challengeToken, `passe-${purpose}`);
        assert.equal(error.challenge.purpose, purpose);
        assert.doesNotMatch(error.message, /credenciais/i);
        return true;
      },
    );
  }
});

test("T-W1 código inválido, passe vencido, bloqueio e limite têm textos fixos", async () => {
  const cases = [
    [401, { code: "invalid_mfa_code" }, "O código informado não confere."],
    [401, { code: "invalid_or_expired_challenge" }, "O tempo para confirmar acabou. Entre de novo."],
    [423, { reason: "second_factor_locked" }, "Muitas tentativas. Tente de novo em 15 minutos."],
    [429, { code: "RATE_LIMITED" }, "Muitas tentativas. Aguarde alguns minutos e tente novamente."],
  ] as const;
  for (const [status, error, message] of cases) {
    globalThis.fetch = (async () => response(status, error)) as typeof fetch;
    await assert.rejects(adapter.verifySecondFactorWithJwt("passe", "123456"), { message });
  }
});
