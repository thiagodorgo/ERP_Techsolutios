import assert from "node:assert/strict";
import test from "node:test";

import { solveChallenge } from "../src/modules/portal-shared/index.js";

import {
  assertOpaqueSession,
  buildMobileHarness,
  mobileLoginFlow,
  request,
  seedCredential,
  sleep,
  withComposedApps,
} from "./b-app-autoridade-a-harness.js";

// ──────────────────────────────────────────────────────────────────────────────────────────────
// T-01 — Cadeia de AUTENTICAÇÃO do login móvel (backend HTTP, memória)
//
// Estas são as provas POSITIVAS/NEGATIVAS da fatia a que o M-01 (assertChallengeFresh) entre outros
// protege. O emissor móvel ainda NÃO existe — este arquivo deve falhar com ERR_MODULE_NOT_FOUND no
// import de authority-mobile-* (vermelho) antes da implementação.
// ──────────────────────────────────────────────────────────────────────────────────────────────

test("T-01 challenge: emite desafio PoW com shape {challengeId,salt,difficulty}", async () => {
  const { deps } = buildMobileHarness();
  await withComposedApps(deps, async ({ portal }) => {
    const r = await request(portal, "/portal/v1/authority-mobile/challenge", { method: "POST", body: {} });
    assert.equal(r.status, 200);
    const data = (r.body as { data: Record<string, unknown> }).data;
    assert.deepEqual(Object.keys(data).sort(), ["challengeId", "difficulty", "salt"].sort());
    assert.match(data.challengeId as string, /^[0-9a-f]{32}$/);
    assert.ok((data.difficulty as number) >= 2, "a dificuldade mínima deve ser >= 2");
  });
});

test("T-01 login único: corpo sem email autentica autoridade e devolve principal_kind=authority + JWE opaca", async () => {
  const { deps, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery", authorityName: "Departamento XYZ" });
  await withComposedApps(deps, async ({ erp, portal }) => {
    const r = await mobileLoginFlow({ erp, portal }, { username: "orgao.sp", password: "correct-horse-battery" });
    assert.equal(r.status, 200);
    const data = (r.body as { data: Record<string, unknown> }).data;
    assert.equal(data.principal_kind, "authority");
    assert.equal(data.authorityName, "Departamento XYZ");
    assert.equal(typeof data.locationNoticeRequired, "boolean");
    assertOpaqueSession(data.session);
  });
});

test("T-01 PoW: challenge forjado e reusado → 400 CHALLENGE_FAILED", async () => {
  const { deps } = buildMobileHarness();
  await withComposedApps(deps, async ({ erp, portal }) => {
    const forged = await request(erp, "/api/v1/auth/login", {
      method: "POST",
      body: { username: "qualquer.org", password: "x", challengeId: "forjado", solution: "0" },
    });
    assert.equal(forged.status, 400);
    assert.equal((forged.body as any).error.code, "CHALLENGE_FAILED");

    const ch = await request(portal, "/portal/v1/authority-mobile/challenge", { method: "POST", body: {} });
    const challenge = (ch.body as { data: { challengeId: string; salt: string; difficulty: number } }).data;
    const solution = solveChallenge(challenge.salt, challenge.difficulty);
    const body = { username: "qualquer.org", password: "senha", challengeId: challenge.challengeId, solution };
    const first = await request(erp, "/api/v1/auth/login", { method: "POST", body });
    const second = await request(erp, "/api/v1/auth/login", { method: "POST", body });
    assert.equal(first.status, 401, "PoW válido → chega à credencial (inexistente → 401 uniforme)");
    assert.equal(second.status, 400, "reuso do challenge consumido → CHALLENGE_FAILED");
  });
});

test("T-01 PoW: challenge EXPIRADO → 400 CHALLENGE_FAILED", async () => {
  const { deps } = buildMobileHarness({ challengeTtlMs: 30, minLatencyMs: 0 });
  await withComposedApps(deps, async ({ erp, portal }) => {
    const ch = await request(portal, "/portal/v1/authority-mobile/challenge", { method: "POST", body: {} });
    const challenge = (ch.body as { data: { challengeId: string; salt: string; difficulty: number } }).data;
    const solution = solveChallenge(challenge.salt, challenge.difficulty);
    await sleep(60); // ultrapassa o ttl de 30ms
    const r = await request(erp, "/api/v1/auth/login", {
      method: "POST",
      body: { username: "qualquer.org", password: "x", challengeId: challenge.challengeId, solution },
    });
    assert.equal(r.status, 400);
    assert.equal((r.body as any).error.code, "CHALLENGE_FAILED");
  });
});

test("T-01 enumeração: inexistente ≡ senha-errada ≡ suspenso ≡ bloqueado → 401 byte-idêntico", async () => {
  const { deps, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "conta.ok", password: "senha-ok-9999" });
  await seedCredential(repo, tenantId, { username: "susp.org", password: "senha-susp-9999", status: "SUSPENDED" });
  const lockId = await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });
  await repo.applyFailedLogin(tenantId, lockId, 5, new Date(Date.now() + 3_600_000));

  await withComposedApps(deps, async ({ erp, portal }) => {
    const absent = await mobileLoginFlow({ erp, portal }, { username: "nao.existe", password: "x" });
    const wrong = await mobileLoginFlow({ erp, portal }, { username: "conta.ok", password: "senha-errada" });
    const suspended = await mobileLoginFlow({ erp, portal }, { username: "susp.org", password: "senha-susp-9999" });
    const locked = await mobileLoginFlow({ erp, portal }, { username: "orgao.sp", password: "correct-horse-battery" });

    const uniform = JSON.stringify({ error: { code: "AUTHENTICATION_FAILED", message: "Usuário ou senha inválidos." } });
    for (const r of [absent, wrong, suspended, locked]) {
      assert.equal(r.status, 401);
      assert.equal(r.text, uniform, "resposta deve ser byte-idêntica (sem oráculo de credencial/tenant)");
      assert.ok(!("data" in ((r.body as any) ?? {})), "sem sessão/payload em caso de falha");
    }
  });
});

test("T-01 lockout: 3 senhas erradas travam; senha certa continua caindo em 401 uniforme", async () => {
  const { deps, repo, tenantId } = buildMobileHarness({ lockThreshold: 3 });
  const id = await seedCredential(repo, tenantId, { username: "conta.org", password: "senha-certa-9999" });

  await withComposedApps(deps, async ({ erp, portal }) => {
    for (let i = 0; i < 3; i++) {
      const r = await mobileLoginFlow({ erp, portal }, { username: "conta.org", password: `errada-${i}` });
      assert.equal(r.status, 401);
    }
    const lockedCredential = await repo.findById(tenantId, id);
    assert.equal(lockedCredential?.failedLoginCount, 3);
    assert.ok(lockedCredential?.lockedUntil && lockedCredential.lockedUntil.getTime() > Date.now());

    const whileLocked = await mobileLoginFlow({ erp, portal }, { username: "conta.org", password: "senha-certa-9999" });
    assert.equal(whileLocked.status, 401, "a senha certa NÃO pode autenticar enquanto a credencial estiver bloqueada");
  });
});

test("T-01 ambiguidade: email E username juntos → falha fechada (401, sem sessão)", async () => {
  const { deps, repo, tenantId } = buildMobileHarness();
  await seedCredential(repo, tenantId, { username: "orgao.sp", password: "correct-horse-battery" });

  await withComposedApps(deps, async ({ erp, portal }) => {
    const ch = await request(portal, "/portal/v1/authority-mobile/challenge", { method: "POST", body: {} });
    const challenge = (ch.body as { data: { challengeId: string; salt: string; difficulty: number } }).data;
    const solution = solveChallenge(challenge.salt, challenge.difficulty);
    const r = await request(erp, "/api/v1/auth/login", {
      method: "POST",
      body: { email: "x@example.com", username: "orgao.sp", password: "correct-horse-battery", challengeId: challenge.challengeId, solution },
    });
    assert.equal(r.status, 401);
    assert.equal((r.body as any).error.code, "AUTHENTICATION_FAILED");
  });
});

test("T-01 discriminação: corpo email puro segue o parser ERP (senha ausente → 400 BAD_REQUEST)", async () => {
  const { deps } = buildMobileHarness();
  await withComposedApps(deps, async ({ erp }) => {
    const r = await request(erp, "/api/v1/auth/login", { method: "POST", body: { email: "func@example.com" } });
    assert.equal(r.status, 400);
    assert.equal((r.body as any).error.code, "BAD_REQUEST");
  });
});