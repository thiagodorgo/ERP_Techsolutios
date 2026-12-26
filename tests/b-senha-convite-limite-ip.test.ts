import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "teste-limite-convite-segredo-com-mais-de-trinta-caracteres";
process.env.JWT_EXPIRES_IN = "15m";
process.env.DATABASE_URL ||= "postgresql://x:x@127.0.0.1:1/x";

const [{ default: express }, { createAuthRouter }, { AccountSecurityService }, { sealActionToken, openActionToken }] = await Promise.all([
  import("express"),
  import("../src/modules/auth/routes/auth.routes.js"),
  import("../src/modules/auth/services/account-security.service.js"),
  import("../src/modules/auth/services/account-security.crypto.js"),
]);

const SECRET = "teste-convite-root-secret-com-mais-de-trinta-caracteres";
const TENANT = "10000000-0000-4000-8000-000000000001";
const USER = "20000000-0000-4000-8000-000000000001";
const EMAIL = "usuario@example.test";
const NOW = Date.parse("2026-12-25T12:00:00Z");

test("convite emitido contem data e convite sem data e recusado antes do calculo", async () => {
  let token = "";
  let hashes = 0;
  let consumes = 0;
  const repository = {
    findSecurityUserById: async () => ({ tenantId: TENANT, userId: USER, email: EMAIL, name: "Usuario", userStatus: "active", tenantStatus: "active" }),
    replaceInvitation: async () => undefined,
    consumeInvitationAndSetPassword: async () => { consumes += 1; return { tenantId: TENANT, userId: USER, revokedSessions: 0 }; },
  };
  const delivery = {
    isAvailable: () => true,
    deliverInvitation: async (input: { token: string }) => { token = input.token; },
    deliverPasswordRecovery: async () => undefined,
  };
  const hash = async () => { hashes += 1; return { password_hash: "hash", password_algorithm: "scrypt" }; };
  const service = new AccountSecurityService(repository as never, delivery, SECRET, () => new Date(NOW), undefined, hash as never);
  await service.issueInvitation(TENANT, USER, USER);
  assert.equal(openActionToken(token, SECRET)?.issuedAt, NOW);
  const withoutDate = sealActionToken(TENANT, EMAIL, SECRET);
  await assert.rejects(service.acceptInvitation(withoutDate, "SenhaSegura!2026"), (error: unknown) =>
    error instanceof Error && "reason" in error && error.reason === "invalid_or_expired_token");
  assert.equal(hashes, 0);
  assert.equal(consumes, 0);
  await service.acceptInvitation(token, "SenhaSegura!2026");
  assert.equal(hashes, 1);
  assert.equal(consumes, 1);
});

test("aceite de convite limita por IP confiavel antes do servico", async () => {
  let calls = 0;
  const service = { acceptInvitation: async () => { calls += 1; return { revokedSessions: 0 }; } };
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({ getAccountSecurityService: async () => service as never, trustedProxyHops: 1 }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth/invitations/accept`;
  const post = async (forwarded: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": forwarded }, body: JSON.stringify({ token: "invalido", password: "senha" }) });
  try {
    for (let i = 0; i < 20; i += 1) assert.equal((await post(`198.51.100.${i + 1}, 192.0.2.1`)).status, 200);
    assert.equal((await post("198.51.100.80, 192.0.2.1")).status, 429);
    assert.equal(calls, 20, "limite atua antes do serviço");
    assert.equal((await post("198.51.100.80, 192.0.2.2")).status, 200, "outro IP não herda o limite");
    assert.equal(calls, 21);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("convite sem data e recusado sem hash ou consumo", async () => {
  let hashes = 0;
  let consumed = 0;
  const repository = { consumeInvitationAndSetPassword: async () => { consumed += 1; return { tenantId: TENANT, userId: USER, revokedSessions: 0 }; } };
  const delivery = { isAvailable: () => true, deliverInvitation: async () => undefined, deliverPasswordRecovery: async () => undefined };
  const service = new AccountSecurityService(repository as never, delivery, SECRET, () => new Date(NOW), undefined,
    (async () => { hashes += 1; return { password_hash: "hash", password_algorithm: "scrypt" }; }) as never);
  await assert.rejects(service.acceptInvitation(sealActionToken(TENANT, EMAIL, SECRET), "SenhaSegura!2026"), (error: unknown) =>
    error instanceof Error && "reason" in error && error.reason === "invalid_or_expired_token");
  assert.equal(hashes, 0);
  assert.equal(consumed, 0);
});

test("T-16 falha ao procurar o usuario e 503 e inexistente e 404", async () => {
  const [{ signAccessToken }, { CoreSaasError }] = await Promise.all([
    import("../src/modules/auth/services/jwt.service.js"), import("../src/modules/core-saas/types/core-saas.types.js"),
  ]);
  const bearer = await signAccessToken({ tenant_id: TENANT, user_id: USER, email: EMAIL, roles: ["tenant_admin"] });
  let missing = false;
  let sent = 0;
  const core = { getUserForTenant: async () => { if (missing) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", "not found"); throw new Error("banco indisponivel"); } };
  const security = { resendInvitation: async () => { sent += 1; } };
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getAccountSecurityService: async () => security as never,
    getCoreSaasService: async () => core as never,
    resolvePersistentAuthorization: async () => ({ roles: ["tenant_admin"], permissions: ["users.manage"], deniedPermissions: [] } as never),
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth/users/30000000-0000-4000-8000-000000000001/invite`;
  const post = () => fetch(url, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: "{}" });
  try {
    const failure = await post();
    assert.equal(failure.status, 503);
    assert.equal((await failure.json() as { error: { reason: string } }).error.reason, "account_security_unavailable");
    missing = true;
    const absent = await post();
    assert.equal(absent.status, 404);
    assert.equal((await absent.json() as { error: { reason: string } }).error.reason, "user_not_found");
    assert.equal(sent, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
