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
  withMainApp,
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
  const { service, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery", authorityName: "Departamento XYZ" });

  await withMainApp(service, async (baseUrl) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    const bootstrap = await request(baseUrl, "/api/v1/mobile/authority/bootstrap", {
      method: "POST",
      headers: { "x-authority-session": session },
    });
    assert.equal(bootstrap.status, 200);
    const data = (bootstrap.body as any).data;
    assert.equal(data.principal_kind, "authority");
    assert.equal(data.authorityName, "Departamento XYZ");
    assert.equal(typeof data.locationNoticeRequired, "boolean");
    assert.ok(data.unit === null || (typeof data.unit === "object" && "id" in data.unit));
    assert.equal(data.capabilities.length, 3, "o servidor habilita exatamente o que o app mostra");
    assert.deepEqual([...data.capabilities].sort(), ["my_requests", "profile", "request_removal"]);
  });
});

test("T-03 proibição estrutural: approve/reject/release → 403 FORBIDDEN sem sessão (não depende de sessão)", async () => {
  const { service } = buildMobileHarness();
  await withMainApp(service, async (baseUrl) => {
    for (const action of AUTHORITY_MOBILE_FORBIDDEN_ACTIONS) {
      const r = await request(baseUrl, `/api/v1/mobile/authority/${action}`, { method: "POST", body: {} });
      assert.equal(r.status, 403, `ação ${action} deve ser ESTRUTURALMENTE negada`);
      assert.equal((r.body as any).error.code, "FORBIDDEN");
    }
  });
});

test("T-03 sessão válida NÃO eleva privilégio: approve/reject/release → 403 FORBIDDEN", async () => {
  const { service, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });

  await withMainApp(service, async (baseUrl) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    for (const action of AUTHORITY_MOBILE_FORBIDDEN_ACTIONS) {
      const r = await request(baseUrl, `/api/v1/mobile/authority/${action}`, {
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
  const { service, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });

  await withMainApp(service, async (baseUrl) => {
    const session = await mintAuthoritySession(service, { username: "orgao.sp", password: "correct-horse-battery", ip: "203.0.113.7" });
    for (const path of ["granular", "approvals", "nada", "reports"]) {
      const r = await request(baseUrl, `/api/v1/mobile/authority/${path}`, {
        method: "POST",
        headers: { "x-authority-session": session },
        body: {},
      });
      assert.equal(r.status, 404, `caminho ${path} deve ser 404`);
      assert.equal((r.body as any).error.code, "NOT_FOUND");
    }
  });
});