import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { signAccessToken } from "../src/modules/auth/index.js";
import { signAuthoritySession, verifyAuthoritySession } from "../src/modules/portal-shared/portal-session.js";
import {
  isSessionLive,
  signAuthorityMobileSession,
  verifyAuthorityMobileSession,
} from "../src/modules/authority/authority-mobile.session.js";

import {
  assertOpaqueSession,
  buildMobileHarness,
  mintAuthoritySession,
  MOBILE_SECRET,
  request,
  seedCredential,
  withComposedApps,
} from "./b-app-autoridade-a-harness.js";

// ──────────────────────────────────────────────────────────────────────────────────────────────
// T-02 — FRONTEIRA de SESSÃO e TRANSPORTE (audience própria, header próprio, não-confusão com ERP)
// ──────────────────────────────────────────────────────────────────────────────────────────────

test("T-02 sessão: sign→verify devolve claims {aud móvel, principal_kind, jti, tenant_id, credential_id} como JWE opaca", async () => {
  const token = await signAuthorityMobileSession(
    { jti: randomUUID(), tenantId: "tenant-1", credentialId: "cred-1" },
    { secret: MOBILE_SECRET },
  );
  assertOpaqueSession(token);

  const claims = await verifyAuthorityMobileSession(token, { secret: MOBILE_SECRET });
  assert.ok(claims, "a sessão recém-cunhada deve verificar");
  assert.equal(claims.aud, "erp-authority-mobile");
  assert.notEqual(claims.aud, "erp-authority-portal");
  assert.equal(claims.principalKind, "authority");
  assert.equal(claims.tenantId, "tenant-1");
  assert.equal(claims.credentialId, "cred-1");
  assert.equal(typeof claims.jti, "string");
});

test("T-02 isSessionLive: revokedAt null = vivo; revokedAt preenchido = morto", () => {
  assert.equal(isSessionLive({ revokedAt: null }), true);
  assert.equal(isSessionLive({ revokedAt: new Date(0) }), false);
});

test("T-02 fronteira: sessão móvel em Authorization na rota ERP → 401 INVALID_TOKEN (não é access token)", async () => {
  const { service, deps, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });

  await withComposedApps(deps, async ({ erp }) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    const r = await request(erp, "/api/v1/users", { headers: { authorization: `Bearer ${session}` } });
    assert.equal(r.status, 401);
    assert.equal((r.body as any).error.code, "INVALID_TOKEN");
  });
});

test("T-02 fronteira: access token ERP em X-Authority-Session → 401 SESSION_INVALID", async () => {
  const { deps } = buildMobileHarness();
  await withComposedApps(deps, async ({ portal }) => {
    const accessToken = await signAccessToken({
      user_id: randomUUID(),
      tenant_id: randomUUID(),
      email: "x@example.com",
      roles: ["tenant_admin"],
    });
    const r = await request(portal, "/portal/v1/authority-mobile/bootstrap", {
      method: "POST",
      headers: { "x-authority-session": accessToken },
    });
    assert.equal(r.status, 401);
    assert.equal((r.body as any).error.code, "SESSION_INVALID");
  });
});

test("T-02 fronteira: sessão móvel em Authorization (header ERP) no bootstrap → 401 SESSION_INVALID", async () => {
  const { service, deps, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });

  await withComposedApps(deps, async ({ portal }) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    const r = await request(portal, "/portal/v1/authority-mobile/bootstrap", {
      method: "POST",
      headers: { authorization: `Bearer ${session}` },
    });
    assert.equal(r.status, 401);
    assert.equal((r.body as any).error.code, "SESSION_INVALID");
  });
});

test("T-02 fronteira: bootstrap sem X-Authority-Session → 401 SESSION_INVALID", async () => {
  const { deps } = buildMobileHarness();
  await withComposedApps(deps, async ({ portal }) => {
    const r = await request(portal, "/portal/v1/authority-mobile/bootstrap", { method: "POST" });
    assert.equal(r.status, 401);
    assert.equal((r.body as any).error.code, "SESSION_INVALID");
  });
});

// T-10 (CA-10, M-10) — a fronteira de AUDIÊNCIA entre o portal web e o app móvel, isolada do segredo: com o MESMO
// segredo dos dois lados, a sessão móvel NÃO verifica como sessão do portal web (nem vice-versa). Sem isto, só o
// segredo separaria as duas sessões — e trocar a audiência do portal pela móvel (M-10) passaria despercebido.
test("T-10 fronteira de audiência: sessão móvel não verifica no portal web e sessão web não verifica no app", async () => {
  const secret = "t10-mesmo-segredo-dos-dois-lados";
  const mobile = await signAuthorityMobileSession(
    { tenantId: randomUUID(), credentialId: randomUUID(), jti: randomUUID() },
    { secret },
  );
  await assert.rejects(verifyAuthoritySession(mobile, { secret }));
  const web = await signAuthoritySession({ credentialId: randomUUID() }, { secret });
  await assert.rejects(verifyAuthorityMobileSession(web, { secret }));
  const roundTrip = await verifyAuthoritySession(web, { secret });
  assert.equal(typeof roundTrip.credentialId, "string");
});
