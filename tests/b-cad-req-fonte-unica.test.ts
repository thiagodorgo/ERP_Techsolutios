// B-CADASTROS-COMPLETOS F1 (R0) — T-02: fonte única do registro dos critérios.
//
// Tela, rota e a trava do Back NÃO criam redundância: tudo lê `config/requisitos-de-criacao.json`.
// Provamos (1) que o helper `assertCreationRequirements` lança 422 `creation_requirement_missing`
// com o `field` vindo do MESMO registro, e (2) que a rota entrega apenas a projeção dos campos.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { before } from "node:test";

import { assertCreationRequirements } from "../src/modules/creation-requirements/creation-requirements.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

const ARQUIVO_REGISTRO = new URL("../config/requisitos-de-criacao.json", import.meta.url);
const REGISTRO = JSON.parse(readFileSync(ARQUIVO_REGISTRO, "utf8"));

let signAccessToken: typeof import("../src/modules/auth/index.js").signAccessToken;
let createApp: typeof import("../src/app.js").createApp;

before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.JWT_SECRET = "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  ({ createApp } = await import("../src/app.js"));
  ({ signAccessToken } = await import("../src/modules/auth/index.js"));
});

test("T-02 helper lê o MESMO registro: lança 422 com o field exigido", () => {
  assert.throws(
    () => assertCreationRequirements("customer", { name: "Fulano" }),
    (err: unknown) => {
      const e = err as { statusCode?: number; code?: string; field?: string };
      return e.statusCode === 422 && e.code === "creation_requirement_missing" && e.field === "document";
    },
    "esperava 422 creation_requirement_missing com field=document",
  );
  assert.doesNotThrow(() => assertCreationRequirements("customer", { document: "123", contact: "x" }));
});

async function subirApi() {
  const service = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const app = createApp(new MemoryCoreSaasAdapter(service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const tenant = service.createTenant({ name: "Fonte única" });
  const email = `fonte-unica-${Date.now()}@example.com`;
  const user = service.createUser({ tenantId: tenant.id, name: "F", email, roles: ["tenant_admin"] });
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email, roles: ["tenant_admin"] });
  return { server, base, token, app };
}

test("T-02 rota entrega apenas campos obrigatórios e textos do registro", async () => {
  const { server, base, token } = await subirApi();
  try {
    const resp = await fetch(`${base}/creation-requirements`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(resp.status, 200, `esperava 200; veio ${resp.status}`);
    const corpo = await resp.json();
    assert.deepEqual(Object.keys(corpo).sort(), ["cadastros", "schemaVersion"], "resposta não deve expor metadados internos");
    const esperado = Object.fromEntries(Object.entries(REGISTRO.cadastros).map(([modelo, entrada]: [string, any]) => [
      modelo,
      { campos: entrada.exige.map((chave: string) => ({ chave, obrigatorio: true, texto: REGISTRO.rotulos[chave] })) },
    ]));
    assert.deepEqual(corpo, { schemaVersion: REGISTRO.schemaVersion, cadastros: esperado });
    assert.equal(Object.hasOwn(corpo, "internos"), false);
    assert.equal(Object.hasOwn(corpo, "semCriterio"), false);
    assert.deepEqual(corpo.cadastros.customer.campos, [
      { chave: "document", obrigatorio: true, texto: "Documento" },
      { chave: "contact", obrigatorio: true, texto: "Contato" },
    ]);
    for (const entrada of Object.values(corpo.cadastros) as any[]) {
      for (const campo of entrada.campos) assert.ok(typeof campo.texto === "string" && campo.texto.trim().length > 1);
    }
  } finally {
    await new Promise((resolve, reject) =>
      server.close((err: Error | undefined) => (err ? reject(err) : resolve(undefined))),
    );
  }
});

test("T-02 plataforma sem organização recebe 403", async () => {
  const { server, base } = await subirApi();
  try {
    const token = await signAccessToken({ user_id: "usr_platform_teste", tenant_id: "platform", email: "platform@example.com", roles: ["platform_admin"] });
    const resp = await fetch(`${base}/creation-requirements`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(resp.status, 403);
    const corpo = await resp.json();
    assert.equal(corpo.error.reason, "platform_actor_on_tenant_route");
  } finally {
    await new Promise((resolve, reject) => server.close((err: Error | undefined) => err ? reject(err) : resolve(undefined)));
  }
});

test("T-02 rota recusa sessão sem ator de organização (401)", async () => {
  const { server, base } = await subirApi();
  try {
    const resp = await fetch(`${base}/creation-requirements`);
    assert.equal(resp.status, 401, `esperava 401; veio ${resp.status}`);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((err: Error | undefined) => (err ? reject(err) : resolve(undefined))),
    );
  }
});