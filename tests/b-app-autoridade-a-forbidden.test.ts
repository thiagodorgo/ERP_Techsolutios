import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTHORITY_MOBILE_CAPABILITIES,
  AUTHORITY_MOBILE_FORBIDDEN_ACTIONS,
} from "../src/modules/authority/authority-mobile.routes.js";

import {
  buildMobileHarness,
  mintAuthoritySession,
  request,
  seedCredential,
  withComposedApps,
} from "./b-app-autoridade-a-harness.js";

// ──────────────────────────────────────────────────────────────────────────────────────────────
// T-03 — NEGAÇÃO ESTRUTURAL + estados honestos do app Autoridade (servidor habilita o que aparece)
// ──────────────────────────────────────────────────────────────────────────────────────────────

test("T-03 contrato: capabilities = exatamente 3; forbidden = aprovação+liberação", () => {
  assert.equal(AUTHORITY_MOBILE_CAPABILITIES.length, 3);
  assert.deepEqual([...AUTHORITY_MOBILE_CAPABILITIES].sort(), ["my_requests", "profile", "request_removal"]);
  assert.deepEqual([...AUTHORITY_MOBILE_FORBIDDEN_ACTIONS].sort(), ["approve", "reject", "release"]);
});

test("T-03 bootstrap: principal_kind authority + capabilities exatas do contrato (3, valores íntegros)", async () => {
  const { service, deps, repo, tenantId } = buildMobileHarness();
  const id = await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery", authorityName: "Departamento XYZ" });

  await withComposedApps(deps, async ({ portal }) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    const bootstrap = await request(portal, "/portal/v1/authority-mobile/bootstrap", {
      method: "POST",
      headers: { "x-authority-session": session },
    });
    assert.equal(bootstrap.status, 200);
    const data = (bootstrap.body as any).data;
    assert.equal(data.principal_kind, "authority");
    assert.equal(data.authorityName, "Departamento XYZ");
    assert.equal(typeof data.locationNoticeRequired, "boolean");
    assert.ok(data.unit === null || (typeof data.unit === "object" && "id" in data.unit));
    assert.equal(data.can_upload_photos, false);
    assert.equal(data.capabilities.length, 3, "o servidor habilita exatamente o que o app mostra");
    assert.deepEqual([...data.capabilities].sort(), ["my_requests", "profile", "request_removal"]);

    await repo.updateCanUploadPhotos(tenantId, id, true);
    const enabled = await request(portal, "/portal/v1/authority-mobile/bootstrap", {
      method: "POST",
      headers: { "x-authority-session": session },
    });
    assert.equal(enabled.status, 200);
    assert.deepEqual((enabled.body as any).data, { ...data, can_upload_photos: true });
  });
});

test("T-03 bootstrap: suspensão da credencial e logout retiram as três capacidades", async () => {
  const { service, deps, repo, tenantId } = buildMobileHarness();
  const login = { username: "unidade.teste", password: "senha-sintetica-de-teste" };
  const credentialId = await seedCredential(repo, tenantId, login);

  await withComposedApps(deps, async ({ portal }) => {
    const session = await mintAuthoritySession(service, { ...login, ip: "203.0.113.7" });
    const options = { method: "POST", headers: { "x-authority-session": session } };
    const bootstrap = () => request(portal, "/portal/v1/authority-mobile/bootstrap", options);

    const active = await bootstrap();
    assert.equal(active.status, 200);
    assert.deepEqual([...active.body.data.capabilities].sort(), ["my_requests", "profile", "request_removal"]);

    await repo.updateStatus(tenantId, credentialId, "SUSPENDED");
    const suspended = await bootstrap();
    assert.equal(suspended.status, 401, "suspensão invalida o bootstrap inteiro");
    assert.deepEqual(suspended.body, { error: { code: "SESSION_INVALID" } });

    await repo.updateStatus(tenantId, credentialId, "ACTIVE");
    assert.equal((await bootstrap()).status, 200);

    const logout = await request(portal, "/portal/v1/authority-mobile/logout", options);
    assert.deepEqual([logout.status, logout.body], [200, { data: { revoked: true } }]);
    const revoked = await bootstrap();
    assert.equal(revoked.status, 401, "revogar a sessão invalida o bootstrap inteiro");
    assert.deepEqual(revoked.body, { error: { code: "SESSION_INVALID" } });
  });
});

test("T-03 proibição estrutural: approve/reject/release → 403 FORBIDDEN sem sessão (não depende de sessão)", async () => {
  const { deps } = buildMobileHarness();
  await withComposedApps(deps, async ({ portal }) => {
    for (const action of AUTHORITY_MOBILE_FORBIDDEN_ACTIONS) {
      const r = await request(portal, `/portal/v1/authority-mobile/${action}`, { method: "POST", body: {} });
      assert.equal(r.status, 403, `ação ${action} deve ser ESTRUTURALMENTE negada`);
      assert.equal((r.body as any).error.code, "FORBIDDEN");
    }
  });
});

test("T-03 sessão válida NÃO eleva privilégio: approve/reject/release → 403 FORBIDDEN", async () => {
  const { service, deps, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });

  await withComposedApps(deps, async ({ portal }) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    for (const action of AUTHORITY_MOBILE_FORBIDDEN_ACTIONS) {
      const r = await request(portal, `/portal/v1/authority-mobile/${action}`, {
        method: "POST",
        headers: { "x-authority-session": session },
        body: {},
      });
      assert.equal(r.status, 403, `a sessão não pode habilitar ${action}`);
      assert.equal((r.body as any).error.code, "FORBIDDEN");
    }
  });
});

test("T-03 rota fora do contrato: caminho móvel não registrado → 404 uniforme NOT_FOUND", async () => {
  const { service, deps, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });

  await withComposedApps(deps, async ({ portal }) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    for (const path of ["granular", "approvals", "nada", "reports"]) {
      const r = await request(portal, `/portal/v1/authority-mobile/${path}`, {
        method: "POST",
        headers: { "x-authority-session": session },
        body: {},
      });
      assert.equal(r.status, 404, `caminho ${path} deve ser 404`);
      assert.equal((r.body as any).error.code, "NOT_FOUND");
    }
  });
});