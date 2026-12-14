import assert from "node:assert/strict";
import test, { after } from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "prisma";

import { requestJson } from "./helpers/auth-identity-fixture.js";
import { desmontarPlatOrgReal, montarPlatOrgReal, type PlatOrgRealHarness } from "./helpers/plat-org-real.js";
import { novaOrganizacao } from "./helpers/users-seg-desativado-sessao.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "DATABASE_URL is required");

let harnessPromise: Promise<PlatOrgRealHarness> | undefined;
const harness = () =>
  (harnessPromise ??= montarPlatOrgReal(connectionString, { candidatosPeloAdministrador: true }));

after(async () => {
  if (!harnessPromise) return;
  const h = await harnessPromise.catch(() => undefined);
  if (h) await desmontarPlatOrgReal(h);
});

const invalidCredentials = {
  error: {
    code: "INVALID_CREDENTIALS",
    message: "Invalid credentials.",
  },
};

test("T-M1 a T-M5 — login inativo distingue só senha correta no fluxo direcionado e preserva precedências", async () => {
  const h = await harness();
  const org = await novaOrganizacao(h, "m10-01m");
  const directedBody = { tenantId: org.tenantId, email: org.email, password: org.password };

  const activeControl = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: directedBody,
  });
  assert.equal(activeControl.status, 200, "controle positivo: a conta ativa autentica");

  const activeWrongPassword = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: { ...directedBody, password: `${org.password}-errada` },
  });
  assert.equal(activeWrongPassword.status, 401);
  assert.deepEqual(activeWrongPassword.body, invalidCredentials);

  await h.admin.user.update({ where: { id: org.userId }, data: { status: "inactive" } });

  const directedInactive = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: directedBody,
  });
  assert.equal(directedInactive.status, 403, "T-M1: senha correta revela somente o estado inativo");
  assert.deepEqual(directedInactive.body, {
    error: {
      code: "FORBIDDEN",
      reason: "user_inactive",
      message: "User is inactive.",
    },
  });
  assert.equal("data" in directedInactive.body, false, "T-M1: a recusa não inclui data");

  const inactiveWrongPassword = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: { ...directedBody, password: `${org.password}-errada` },
  });
  assert.equal(inactiveWrongPassword.status, 401, "T-M2: senha errada permanece uniforme");
  assert.deepEqual(inactiveWrongPassword.body, activeWrongPassword.body);

  const anonymousInactive = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: { email: org.email, password: org.password },
  });
  assert.equal(anonymousInactive.status, 401, "T-M3: login sem organização permanece uniforme");
  assert.deepEqual(anonymousInactive.body, activeWrongPassword.body);

  await h.admin.tenant.update({ where: { id: org.tenantId }, data: { status: "suspended" } });
  const suspendedInactive = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: directedBody,
  });
  assert.equal(suspendedInactive.status, 403, "T-M4: organização suspensa mantém precedência");
  assert.equal(suspendedInactive.body.error?.reason, "tenant_suspended");

  await h.admin.tenant.update({ where: { id: org.tenantId }, data: { status: "active" } });
  await h.admin.localAuthCredential.updateMany({
    where: { tenant_id: org.tenantId, user_id: org.userId },
    data: { failed_attempts: 5, locked_until: new Date(Date.now() + 600_000) },
  });
  const lockedInactive = await requestJson(h.baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: directedBody,
  });
  assert.equal(lockedInactive.status, 423, "T-M5: bloqueio mantém precedência");
  assert.equal(lockedInactive.body.error?.code, "ACCOUNT_LOCKED");
});
