import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

import { isSessionLive, verifyAuthorityMobileSession } from "../src/modules/authority/authority-mobile.session.js";
import {
  assertOpaqueSession,
  buildMobileHarness,
  MOBILE_SECRET,
  mobileLoginFlow,
  request,
  seedCredential,
  withComposedApps,
} from "./b-app-autoridade-a-harness.js";

test("T-D1 fluxo real: challenge no portal → login no ERP → bootstrap no portal", async () => {
  const { deps, repo, tenantId, sessionStore } = buildMobileHarness();
  await seedCredential(repo, tenantId, {
    username: "orgao.sp",
    password: "correct-horse-battery",
    authorityName: "Secretaria de Mobilidade",
  });

  await withComposedApps(deps, async ({ erp, portal }) => {
    const login = await mobileLoginFlow({ erp, portal }, { username: "orgao.sp", password: "correct-horse-battery" });
    assert.equal(login.status, 200);
    assert.equal((login.body as any).data.principal_kind, "authority");
    const session = (login.body as any).data.session as string;
    assertOpaqueSession(session);

    const claims = await verifyAuthorityMobileSession(session, { secret: MOBILE_SECRET });
    assert.ok(claims);
    assert.equal(claims.tenantId, tenantId);
    const row = await sessionStore.findByJti(tenantId, claims.jti);
    assert.ok(row);
    assert.equal(isSessionLive(row), true);

    const bootstrap = await request(portal, "/portal/v1/authority-mobile/bootstrap", {
      method: "POST",
      headers: { "x-authority-session": session },
    });
    assert.equal(bootstrap.status, 200);
    assert.equal((bootstrap.body as any).data.principal_kind, "authority");
    assert.equal((bootstrap.body as any).data.authorityName, "Secretaria de Mobilidade");
  });
});

test("T-D1b sem segredo: login 500 e challenge 503", async () => {
  const { deps } = buildMobileHarness();
  await withComposedApps({ ...deps, sessionSecret: undefined }, async ({ erp, portal }) => {
    const challenge = await request(portal, "/portal/v1/authority-mobile/challenge", { method: "POST", body: {} });
    assert.equal(challenge.status, 503);
    assert.equal((challenge.body as any).error.code, "SERVICE_UNAVAILABLE");

    const login = await request(erp, "/api/v1/auth/login", {
      method: "POST",
      body: { username: "orgao.sp", password: "x", challengeId: "x", solution: "y" },
    });
    assert.equal(login.status, 500);
    assert.equal((login.body as any).error.code, "INTERNAL_SERVER_ERROR");
  });
});

test("T-D1 controle: UMA instanciação de AuthorityMobileAuthService em src/runtime-apps.ts", () => {
  const output = execFileSync("git", ["grep", "--untracked", "-n", "new AuthorityMobileAuthService", "--", "src"], {
    encoding: "utf8",
    cwd: process.cwd(),
  });
  const lines = output.split("\n").filter((line) => line.trim().length > 0);
  assert.equal(lines.length, 1, output);
  assert.match(lines[0]!, /^src\/runtime-apps\.ts:\d+:.*new AuthorityMobileAuthService/);
});
