import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { abrirArnesDoGate, type ArnesDoGate } from "./helpers/san3-18-gate.js";

let app: ArnesDoGate;
let tenantId: string;
let admin: string;
let auctioneerId: string;
let env: typeof import("../src/config/env.js").env;

const pathOf = (id: string) => `/api/v1/letter-cadastros/auctioneers/${id}/portal-access`;

async function person(role: string, tenant = tenantId, wide = true) {
  const { id: userId, email } = app.criarUsuario(tenant, [role], true);
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  if (wide) {
    await getMemoryUserAccessScopeStoreForTests().replace({
      tenantId: tenant, userId, actorUserId: userId, scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
    });
  }
  return app.token({ tenantId: tenant, userId, email, roles: [role] });
}

before(async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  app = await abrirArnesDoGate();
  ({ env } = await import("../src/config/env.js"));
  ({ id: tenantId } = app.criarOrganizacao(["patios"]));
  admin = await person("tenant_admin");
  const created = await app.chamar("POST", "/api/v1/letter-cadastros/auctioneers", {
    token: admin, body: { name: "Leiloeiro sintético", registration_number: "0001", branch_id: randomUUID() },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  auctioneerId = created.body.data.id;
});
after(async () => { await app?.fechar(); });

test("desligado: mostra o estado, não emite chave e ainda deixa cancelar", async () => {
  const read = await app.chamar("GET", pathOf(auctioneerId), { token: admin });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.data.enabled, false);
  assert.equal(read.body.data.key, null);
  const issue = await app.chamar("POST", pathOf(auctioneerId), { token: admin, body: { valid_days: 30 } });
  assert.deepEqual([issue.status, issue.reason], [409, "auctioneer_portal_disabled"]);
  const revoke = await app.chamar("POST", `${pathOf(auctioneerId)}/revoke`, { token: admin, body: { reason: "Teste" } });
  assert.deepEqual([revoke.status, revoke.reason], [409, "auctioneer_portal_key_absent"]);
});

test("ligado: a chave aparece uma vez, a nova substitui a anterior e o cancelamento exige motivo", async (t) => {
  env.AUCTIONEER_PORTAL_ENABLED = true;
  t.after(() => { env.AUCTIONEER_PORTAL_ENABLED = false; });
  for (const [body, reason] of [
    [{}, "valid_days_invalid"], [{ valid_days: 365 }, "valid_days_invalid"], [{ valid_days: "30" }, "valid_days_invalid"],
    [{ valid_days: 30, tenant_id: randomUUID() }, "unknown_field"], [[], "invalid_body"],
  ] as const) {
    const refused = await app.chamar("POST", pathOf(auctioneerId), { token: admin, body });
    assert.deepEqual([refused.status, refused.reason], [400, reason]);
  }
  const first = await app.chamar("POST", pathOf(auctioneerId), { token: admin, body: { valid_days: 30 } });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const [id, secret] = first.body.data.accessKey.split(".");
  assert.equal(id, first.body.data.id);
  assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.body.data.replaced, false);
  assert.equal(Date.parse(first.body.data.expiresAt) - Date.parse(first.body.data.createdAt), 30 * 86_400_000);

  const read = await app.chamar("GET", pathOf(auctioneerId), { token: admin });
  assert.equal(read.body.data.key.id, id);
  assert.equal(read.body.data.key.status, "ACTIVE");
  const { hashOpaqueValue } = await import("../src/modules/auth/services/account-security.crypto.js");
  for (const sensitive of [secret, hashOpaqueValue(secret)]) assert.equal(JSON.stringify(read.body).includes(sensitive), false);

  const second = await app.chamar("POST", pathOf(auctioneerId), { token: admin, body: { valid_days: 90 } });
  assert.equal(second.body.data.replaced, true);
  assert.notEqual(second.body.data.id, id);

  const noReason = await app.chamar("POST", `${pathOf(auctioneerId)}/revoke`, { token: admin, body: { reason: "  " } });
  assert.deepEqual([noReason.status, noReason.reason], [400, "revoke_reason_required"]);
  const revoked = await app.chamar("POST", `${pathOf(auctioneerId)}/revoke`, { token: admin, body: { reason: "Fim do contrato" } });
  assert.deepEqual([revoked.status, revoked.body.data], [200, { id: second.body.data.id, status: "REVOKED" }]);
  assert.equal((await app.chamar("GET", pathOf(auctioneerId), { token: admin })).body.data.key, null);
});

test("só o administrador da organização, com alcance total; de fora o leiloeiro não existe", async (t) => {
  env.AUCTIONEER_PORTAL_ENABLED = true;
  t.after(() => { env.AUCTIONEER_PORTAL_ENABLED = false; });
  const { id: otherTenant } = app.criarOrganizacao(["patios"]);
  const cases: Array<[string, number]> = [
    [await person("tenant_admin", otherTenant), 404],
    [await person("manager"), 403],
    [await person("operator"), 403],
    [await person("auditor"), 403],
  ];
  for (const [token, status] of cases) {
    for (const [method, suffix, body] of [["GET", "", undefined], ["POST", "", { valid_days: 30 }], ["POST", "/revoke", { reason: "Teste" }]] as const) {
      assert.equal((await app.chamar(method, pathOf(auctioneerId) + suffix, { token, body })).status, status, `${method} ${suffix}`);
    }
  }
  assert.equal((await app.chamar("GET", pathOf(randomUUID()), { token: admin })).status, 404);
  assert.equal((await app.chamar("GET", pathOf("nao-e-um-id"), { token: admin })).status, 404);
});

test("leiloeiro inativo não recebe chave", async (t) => {
  env.AUCTIONEER_PORTAL_ENABLED = true;
  t.after(() => { env.AUCTIONEER_PORTAL_ENABLED = false; });
  assert.equal((await app.chamar("DELETE", `/api/v1/letter-cadastros/auctioneers/${auctioneerId}`, { token: admin })).status, 200);
  const issue = await app.chamar("POST", pathOf(auctioneerId), { token: admin, body: { valid_days: 30 } });
  assert.deepEqual([issue.status, issue.reason], [409, "auctioneer_inactive"]);
});
