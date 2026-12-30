import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "teste-convite-plataforma-raiz-com-32-caracteres";
process.env.JWT_EXPIRES_IN = "15m";
const { default: express } = await import("express");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
const { AccountSecurityService } = await import("../src/modules/auth/services/account-security.service.js");
const { EmailAccountSecurityDelivery } = await import("../src/modules/auth/services/email-account-security-delivery.js");
const { createHttpLogger, createLogger } = await import("../src/infra/logging/logger.js");
const { CoreSaasError } = await import("../src/modules/core-saas/types/core-saas.types.js");
const { createPlatformRouter } = await import("../src/modules/platform/platform.routes.js");
const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER = "10000000-0000-4000-8000-000000000002";
const USER = "20000000-0000-4000-8000-000000000001";
const ACTOR = "20000000-0000-4000-8000-000000000002";
const EMAIL = "pessoa@example.test";
const SECRET = "segredo-de-teste-com-mais-de-32-caracteres";

async function fixture(fail = false) {
  const chunks: string[] = [];
  const destination = new Writable({ write(chunk, _encoding, cb) { chunks.push(String(chunk)); cb(); } });
  const logger = createLogger({ level: "debug", destination });
  const messages: string[] = [];
  const sender = { enabled: true, send: async (message: { text: string }) => {
    messages.push(message.text);
    if (fail) throw new Error(`${EMAIL} ${message.text}`);
  } };
  const delivery = new EmailAccountSecurityDelivery({ sender: sender as never, linkBaseUrl: "https://example.test", bucketSecret: SECRET, logger, clock: () => 100000 });
  const repository = {
    readPasswordSetupState: async () => "provisional",
    findSecurityUserById: async () => ({ tenantId: TENANT, userId: USER, email: EMAIL, name: "Pessoa", userStatus: "active", tenantStatus: "active" }),
    replaceInvitation: async () => undefined,
    recordEmailDeliveryFailure: async () => undefined,
  };
  const security = new AccountSecurityService(repository as never, delivery, SECRET, () => new Date(100000), logger);
  let role = "tenant_admin";
  const core = { getUserForTenant: async (_id: string, tenantId: string) => {
    if (tenantId !== TENANT) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", "missing");
    return { roles: [role] };
  } };
  const app = express();
  app.use(express.json());
  app.use(createHttpLogger({}, { level: "info", destination }));
  app.use("/api/v1/platform", attachAuthenticatedActor(), createPlatformRouter(core as never, undefined, undefined, undefined, async () => security));
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const token = await signAccessToken({ user_id: ACTOR, tenant_id: "platform", email: "platform@example.test", roles: ["platform_admin"] });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    post: (tenant = TENANT, user = USER, authorized = true) => fetch(`${base}/api/v1/platform/tenants/${tenant}/admin-user/${user}/invite`, { method: "POST", headers: authorized ? { authorization: `Bearer ${token}` } : {} }),
    setRole: (value: string) => { role = value; },
    logs: () => chunks.join(""), messages,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
function noSecrets(log: string, messages: string[]) {
  assert.ok(messages.length > 0);
  for (const message of messages) {
    const match = message.match(/https:\/\/[^\s]+#t=([^\s]+)/);
    assert.ok(match, "link real de convite presente no e-mail");
    assert.ok(!log.includes(match[0]), "link não aparece no log");
    assert.ok(!log.includes(decodeURIComponent(match[1]!)), "código não aparece no log");
  }
  assert.ok(!log.includes(EMAIL), "e-mail completo não aparece no log");
}
test("reenvio: respostas não são armazenadas e log real não contém segredos", async () => {
  const h = await fixture();
  try {
    for (const status of [202, 202, 202, 429]) {
      const response = await h.post();
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    assert.match(h.logs(), /email_delivery_rate_limited/);
    noSecrets(h.logs(), h.messages);
    const invalid = await h.post(TENANT, "invalid");
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers.get("cache-control"), "no-store");
    const forbidden = await h.post(TENANT, USER, false);
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.headers.get("cache-control"), "no-store");
  } finally { await h.close(); }
});
test("falha de envio: 503 não é armazenado e log real não contém segredos", async () => {
  const h = await fixture(true);
  try {
    const response = await h.post();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(h.logs(), /email_delivery_failed/);
    assert.match(h.logs(), /"method":"POST".*"path":"[^"]+\/invite"/, "a chamada também deve passar pelo logger HTTP");
    noSecrets(h.logs(), h.messages);
  } finally { await h.close(); }
});
test("não administrador e usuário de outra organização recebem 404 idêntico", async () => {
  const h = await fixture();
  try {
    h.setRole("operator");
    const a = await h.post();
    const b = await h.post(OTHER);
    assert.equal(a.status, 404);
    assert.equal(b.status, 404);
    assert.equal(a.headers.get("cache-control"), "no-store");
    assert.equal(b.headers.get("cache-control"), "no-store");
    assert.equal(await a.text(), await b.text());
    assert.equal(h.messages.length, 0);
  } finally { await h.close(); }
});
