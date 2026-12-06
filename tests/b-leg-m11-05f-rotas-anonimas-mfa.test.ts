import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

// -----------------------------------------------------------------------------------------------
// B-LEG-M11-05F (Emenda 4, E4-4) — PROVA de que as três rotas de desafio do 2º fator são anônimas
// por desenho, antes de entrarem nas listas fechadas de anônimas dos censos e varreduras.
//
// O passe do desafio vai no CORPO, nunca em Authorization. A prova é comparativa: a mesma chamada
// com access token restrito, com access token inválido e SEM Authorization responde igual (400
// `invalid_request` do corpo). Se a rota lesse o access token, o token inválido daria 401 e o
// restrito daria 403 `password_change_required`.
// O contraste (`/mfa/enroll` e `/mfa/confirm`, autenticadas) impede a prova vacuosa.
// -----------------------------------------------------------------------------------------------

const ROTAS_DE_DESAFIO = [
  "/api/v1/auth/mfa/verify",
  "/api/v1/auth/mfa/challenge/enroll",
  "/api/v1/auth/mfa/challenge/confirm",
];

const ROTAS_AUTENTICADAS = ["/api/v1/auth/mfa/enroll", "/api/v1/auth/mfa/confirm"];

test("E4-4 — as três rotas de desafio não leem access token; as duas de cadastro leem", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.JWT_SECRET = "dev-only-change-me";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;

  const [{ createApp }, { signAccessToken }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] =
    await Promise.all([
      import("../src/app.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);

  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "E4-4 anonimas", modules: ["work_orders", "field_operations"] });
  const user = core.createUser({ tenantId: tenant.id, name: "E4-4", email: "e44-anonimas@example.com", roles: ["manager"] });
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const restrito = await signAccessToken({
    user_id: user.id,
    tenant_id: tenant.id,
    email: "e44-anonimas@example.com",
    roles: ["manager"],
    scope: "password_change",
  });

  const server: Server = app.listen(0, "127.0.0.1");

  await new Promise<void>((resolve) => server.once("listening", () => resolve()));

  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const chamar = async (path: string, authorization?: string) => {
    const headers: Record<string, string> = { "content-type": "application/json" };

    if (authorization) headers.authorization = authorization;

    const response = await fetch(base + path, {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(4000),
    });
    const corpo = (await response.json()) as { error?: { code?: string; reason?: string } };

    return { status: response.status, code: corpo.error?.code ?? "", reason: corpo.error?.reason ?? "" };
  };

  try {
    for (const rota of ROTAS_DE_DESAFIO) {
      const semToken = await chamar(rota);
      const comRestrito = await chamar(rota, `Bearer ${restrito}`);
      const comInvalido = await chamar(rota, "Bearer nao-e-um-jwt");

      assert.deepEqual(
        comRestrito,
        semToken,
        `${rota}: o access token restrito não pode mudar a resposta (a rota não o lê)`,
      );
      assert.deepEqual(
        comInvalido,
        semToken,
        `${rota}: o access token inválido não pode mudar a resposta (não há autenticação na rota)`,
      );
      assert.equal(semToken.status, 400, `${rota}: sem passe no corpo a resposta é do corpo, não do portão`);
      assert.equal(semToken.reason, "invalid_request", `${rota}: a recusa é do corpo do desafio`);
    }

    for (const rota of ROTAS_AUTENTICADAS) {
      const semToken = await chamar(rota);

      assert.equal(semToken.status, 401, `${rota}: a rota autenticada exige access token (contraste da prova)`);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
