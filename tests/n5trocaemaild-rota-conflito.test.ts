// B-USUARIO-TROCA-EMAIL (conserto, nota do voto jtrocaemail-2612) — e-mail ocupado na confirmação: a rota pública
// responde a recusa clara do serviço (409 email_already_used) em vez de engolir tudo em 500, sem revelar de quem é
// o e-mail; falha inesperada continua 500 genérico.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.DATABASE_URL ??= "postgresql://x:x@localhost:5432/x";

async function rota(confirm: () => Promise<boolean>) {
  const [{ default: express }, { createAuthRouter }] = await Promise.all([import("express"), import("../src/modules/auth/routes/auth.routes.js")]);
  const app = express();
  app.use(express.json());
  app.use(createAuthRouter({ getEmailChangeService: async () => ({ confirm }) } as never));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const chamar = async () => {
    const r = await fetch(`${base}/email-change/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "tk" }) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { chamar, fechar: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

test("e-mail ocupado na confirmação responde 409 claro sem revelar o titular", async () => {
  const { CoreSaasError } = await import("../src/modules/core-saas/types/core-saas.types.js");
  const { chamar, fechar } = await rota(async () => {
    throw new CoreSaasError(409, "CONFLICT", "email_already_used", "O endereço titular-oculto@example.test já está em uso.");
  });
  try {
    const r = await chamar();
    assert.equal(r.status, 409, `esperava recusa clara, veio ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error.reason, "email_already_used");
    assert.ok(!JSON.stringify(r.body).includes("titular-oculto"), "a resposta revelou o e-mail em conflito");
  } finally {
    await fechar();
  }
});

test("falha inesperada na confirmação segue 500 sem detalhe interno", async () => {
  const { chamar, fechar } = await rota(async () => {
    throw new Error("detalhe-interno-secreto");
  });
  try {
    const r = await chamar();
    assert.equal(r.status, 500);
    assert.equal(r.body.error.reason, "email_change_failed");
    assert.ok(!JSON.stringify(r.body).includes("detalhe-interno-secreto"));
  } finally {
    await fechar();
  }
});
