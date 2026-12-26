import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "teste-convite-plataforma-raiz-com-32-caracteres";
process.env.JWT_EXPIRES_IN = "15m";

const { default: express } = await import("express");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
const { AccountSecurityService } = await import("../src/modules/auth/services/account-security.service.js");
const { CoreSaasError } = await import("../src/modules/core-saas/types/core-saas.types.js");
const { createPlatformRouter } = await import("../src/modules/platform/platform.routes.js");

const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER = "10000000-0000-4000-8000-000000000002";
const USER = "20000000-0000-4000-8000-000000000001";
const ACTOR = "20000000-0000-4000-8000-000000000002";
const url = (tenant: string) => `/api/v1/platform/tenants/${tenant}/admin-user/${USER}/invite`;

type Options = { role?: "tenant_admin" | "operator"; password?: "own" | "provisional"; allowed?: boolean };
async function fixture(options: Options = {}) {
  let writes = 0;
  let sends = 0;
  let activeInvitations = 1;
  let previousRevoked = false;
  const repository = {
    readPasswordSetupState: async () => options.password ?? "provisional",
    findSecurityUserById: async (tenantId: string, userId: string) =>
      tenantId === TENANT && userId === USER
        ? { tenantId, userId, email: "teste@example.com", name: "Teste", userStatus: "active", tenantStatus: "active" }
        : null,
    replaceInvitation: async (input: { tenantId: string; userId: string; actorUserId: string }) => {
      assert.deepEqual([input.tenantId, input.userId, input.actorUserId], [TENANT, USER, ACTOR]);
      writes++;
      previousRevoked = activeInvitations === 1;
      activeInvitations = 1;
    },
  };
  const delivery = {
    isAvailable: () => true,
    admit: () => options.allowed !== false,
    deliverInvitation: async () => { sends++; },
    deliverPasswordRecovery: async () => undefined,
  };
  const security = new AccountSecurityService(repository as never, delivery, "segredo-de-teste-com-mais-de-32-caracteres");
  const core = {
    getUserForTenant: async (id: string, tenantId: string) => {
      if (id !== USER || tenantId !== TENANT) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", "Not found");
      return { id, tenantId, roles: [options.role ?? "tenant_admin"] };
    },
  };
  const app = express();
  app.use(express.json());
  // O último argumento será o resolver de AccountSecurityService; o handler continua sendo o real.
  app.use("/api/v1/platform", attachAuthenticatedActor(), (createPlatformRouter as any)(core, undefined, undefined, undefined, async () => security));
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = await signAccessToken({ user_id: ACTOR, tenant_id: "platform", email: "plataforma@example.com", roles: ["platform_admin"] });
  const tenantToken = await signAccessToken({ user_id: ACTOR, tenant_id: TENANT, email: "organizacao@example.com", roles: ["tenant_admin"] });
  async function post(path: string, headers: Record<string, string> = { authorization: `Bearer ${token}` }) {
    const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: res.status, body };
  }
  return {
    post, tenantToken,
    counts: () => ({ writes, sends, activeInvitations, previousRevoked }),
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

test("plataforma reenvia ao administrador pendente na organizacao alvo", async () => {
  const h = await fixture();
  try {
    const res = await h.post(url(TENANT));
    assert.equal(res.status, 202);
    assert.deepEqual(res.body, { data: { accepted: true } });
    assert.deepEqual(h.counts(), { writes: 1, sends: 1, activeInvitations: 1, previousRevoked: true });
  } finally { await h.close(); }
});

test("organizacao errada nao grava nem envia", async () => {
  const h = await fixture();
  try {
    const res = await h.post(url(OTHER));
    assert.equal(res.status, 404);
    assert.equal(h.counts().writes, 0);
    assert.equal(h.counts().sends, 0);
  } finally { await h.close(); }
});

test("usuario sem papel tenant_admin nao recebe convite", async () => {
  const h = await fixture({ role: "operator" });
  try {
    const res = await h.post(url(TENANT));
    assert.equal(res.status, 404);
    assert.equal(h.counts().writes, 0);
    assert.equal(h.counts().sends, 0);
  } finally { await h.close(); }
});

test("usuario com senha propria recebe 409 e nao grava", async () => {
  const h = await fixture({ password: "own" });
  try {
    const res = await h.post(url(TENANT));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.reason, "invitation_not_pending");
    assert.equal(h.counts().writes, 0);
    assert.equal(h.counts().sends, 0);
  } finally { await h.close(); }
});

test("perfil de plataforma sem a permissao de criar administrador e negado", async () => {
  const h = await fixture();
  try {
    const res = await h.post(url(TENANT), { "x-user-id": ACTOR, "x-role": "platform_admin", "x-permissions": "platform:tenants:read" });
    assert.equal(res.status, 403);
    assert.equal(h.counts().writes, 0);
    assert.equal(h.counts().sends, 0);
  } finally { await h.close(); }
});

test("ator de organizacao comum nao reenvia pela plataforma", async () => {
  const h = await fixture();
  try {
    const res = await h.post(url(TENANT), { authorization: `Bearer ${h.tenantToken}` });
    assert.equal(res.status, 403);
    assert.equal(h.counts().writes, 0);
    assert.equal(h.counts().sends, 0);
  } finally { await h.close(); }
});

test("limite do servico impede substituir convite existente", async () => {
  const h = await fixture({ allowed: false });
  try {
    const res = await h.post(url(TENANT));
    assert.equal(res.status, 429);
    assert.equal(res.body.error.reason, "delivery_rate_limited");
    assert.deepEqual(h.counts(), { writes: 0, sends: 0, activeInvitations: 1, previousRevoked: false });
  } finally { await h.close(); }
});

test("UUID de usuario invalido segue a validacao da rota de convite existente", async () => {
  const h = await fixture();
  try {
    const res = await h.post(url(TENANT).replace(USER, "20000000-0000-0000-0000-000000000000"));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.reason, "invalid_request");
    assert.equal(h.counts().writes, 0);
    assert.equal(h.counts().sends, 0);
  } finally { await h.close(); }
});
