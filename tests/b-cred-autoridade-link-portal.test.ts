import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createOpaqueToken, hashOpaqueValue } from "../src/modules/auth/services/account-security.crypto.js";
import { AuthorityAccessLinkRedeemService } from "../src/modules/authority/authority-access-link-redeem.service.js";
import { InMemoryAuthorityAccessLinkRepository } from "../src/modules/authority/authority-access-link.repository.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import type { AuthorityAccessStatus } from "../src/modules/authority/authority-credential.types.js";
import { AuthorityMobileAuthService } from "../src/modules/authority/authority-mobile-auth.js";
import { InMemoryAuthorityMobileSessionRepository } from "../src/modules/authority/authority-mobile-session.repository.js";
import { hashPassword } from "../src/modules/authority/authority-password.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityPortalService } from "../src/modules/authority/authority-portal.service.js";
import {
  AntiAbuse,
  AUTHORITY_ANTI_ABUSE_DEFAULTS,
  InMemoryChallengeStore,
  InMemoryPortalAccessLogRepository,
  solveChallenge,
} from "../src/modules/portal-shared/index.js";
import { createPortalApp } from "../src/portal-app.js";

const FAST = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };
const TENANT = randomUUID();
const OLD_PASSWORD = "senha-antiga-123";
const NEW_PASSWORD = "senha-nova-do-agente";

function harness() {
  const bucket = { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 };
  const antiAbuse = () => new AntiAbuse({ ...AUTHORITY_ANTI_ABUSE_DEFAULTS, ipBucket: bucket, loginBucket: bucket, challengeBucket: bucket, baseDifficulty: 1, maxDifficulty: 1 });
  const repository = new InMemoryAuthorityCredentialRepository();
  const links = new InMemoryAuthorityAccessLinkRepository(repository);
  const accessLog = new InMemoryPortalAccessLogRepository();
  const common = {
    tenantId: TENANT, credentials: repository, accessLog, challengeStore: new InMemoryChallengeStore(), antiAbuse: antiAbuse(),
    logSecret: "segredo-de-log-do-teste", sessionSecret: "segredo-de-sessao-do-teste", minLatencyMs: 0, challengeTtlMs: 60_000,
    lockThreshold: 5, lockDurationMs: 60_000, scryptParams: FAST,
  };
  const portal = new AuthorityPortalService(common);
  const mobile = new AuthorityMobileAuthService({ ...common, sessionStore: new InMemoryAuthorityMobileSessionRepository() });
  const redeem = new AuthorityAccessLinkRedeemService({ tenantId: TENANT, links, accessLog, antiAbuse: antiAbuse(), logSecret: common.logSecret, scryptParams: FAST });
  const seed = async (username: string, accessStatus: AuthorityAccessStatus = "LINK_SENT", tenantId = TENANT) =>
    repository.create({ tenantId, authorityName: "Órgão", username, passwordHash: await hashPassword(OLD_PASSWORD, FAST), createdBy: null, accessStatus });
  const link = async (credentialId: string, expiresAt = new Date(Date.now() + 60_000), tenantId = TENANT) => {
    const token = createOpaqueToken();
    await links.issue({ tenantId, credentialId, tokenHash: hashOpaqueValue(token), expiresAt, createdBy: randomUUID() });
    return token;
  };
  return { repository, links, accessLog, portal, mobile, redeem, seed, link };
}

type Post = (path: string, body: unknown) => Promise<{ status: number; text: string }>;

async function withPortal(h: ReturnType<typeof harness>, run: (post: Post) => Promise<void>) {
  const router = createAuthorityPortalRouter(async () => h.portal, undefined, undefined, undefined, undefined, undefined, undefined, undefined, async () => h.redeem);
  const server = createPortalApp({ authorityRouter: router }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(async (path, body) => {
      const response = await fetch(`http://127.0.0.1:${port}/portal/v1/authority${path}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: response.status, text: await response.text() };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function login(post: Post, username: string, password: string) {
  const { data } = JSON.parse((await post("/challenge", {})).text) as { data: { challengeId: string; salt: string; difficulty: number } };
  return post("/login", { username, password, challengeId: data.challengeId, solution: solveChallenge(data.salt, data.difficulty) });
}

test("CRED-LINK-08 resgate cria a senha uma vez; vencido, usado, revogado, suspensa, revogada e aleatório dão o mesmo 400", async () => {
  const h = harness();
  const ok = await h.seed("agente.ok");
  await h.repository.applyFailedLogin(TENANT, ok.id, 9, new Date(Date.now() + 3_600_000));
  const token = await h.link(ok.id);
  const expired = await h.link((await h.seed("vencido")).id, new Date(Date.now() - 1));
  const replacedOwner = await h.seed("substituido");
  const replaced = await h.link(replacedOwner.id);
  await h.link(replacedOwner.id);
  const suspendedOwner = await h.seed("suspensa");
  const suspended = await h.link(suspendedOwner.id);
  await h.repository.updateStatus(TENANT, suspendedOwner.id, "SUSPENDED");
  const revokedOwner = await h.seed("revogada");
  const revoked = await h.link(revokedOwner.id);
  await h.repository.updateStatus(TENANT, revokedOwner.id, "REVOKED");
  const otherTenant = randomUUID();
  const foreign = await h.link((await h.seed("alheia", "LINK_SENT", otherTenant)).id, undefined, otherTenant);

  await withPortal(h, async (post) => {
    // A regra da senha responde antes de olhar o link.
    for (const candidate of [token, "qualquer"]) {
      const weak = await post("/access-link/redeem", { token: candidate, password: "curta" });
      assert.deepEqual([weak.status, JSON.parse(weak.text).error.reason], [400, "invalid_password"]);
    }
    const asUsername = await h.seed("agente.usuario.longo");
    const own = await h.link(asUsername.id);
    assert.equal(JSON.parse((await post("/access-link/redeem", { token: own, password: "Agente.Usuario.Longo" })).text).error.reason, "invalid_password");
    assert.equal((await post("/access-link/redeem", { token: own, password: NEW_PASSWORD })).status, 204, "a senha recusada não gastou o link");

    const redeemed = await post("/access-link/redeem", { token, password: NEW_PASSWORD });
    assert.deepEqual(redeemed, { status: 204, text: "" });
    const after = await h.repository.findById(TENANT, ok.id);
    assert.deepEqual([after?.accessStatus, after?.failedLoginCount, after?.lockedUntil], ["PASSWORD_SET", 0, null]);

    const answers: Array<{ status: number; text: string }> = [];
    for (const candidate of [token, expired, replaced, suspended, revoked, foreign, createOpaqueToken(), undefined, { $ne: "" }]) {
      answers.push(await post("/access-link/redeem", { token: candidate, password: "outra-senha-valida" }));
    }
    assert.equal(answers[0]!.status, 400);
    assert.equal(JSON.parse(answers[0]!.text).error.reason, "invalid_or_expired_link");
    for (const answer of answers) assert.deepEqual(answer, answers[0]);

    assert.equal((await login(post, "agente.ok", NEW_PASSWORD)).status, 200);
    assert.equal((await login(post, "agente.ok", "outra-senha-valida")).status, 401);
    assert.equal((await login(post, "agente.ok", OLD_PASSWORD)).status, 401);
  });

  const rows = h.accessLog.readForTests().filter((row) => row.action === "ACCESS_LINK_REDEEMED");
  assert.equal(rows.filter((row) => row.outcome === "AUTHORIZED").length, 2);
  assert.equal(rows.filter((row) => row.outcome === "CREDENTIAL_INVALID").length, 10);
  assert.doesNotMatch(JSON.stringify(rows), new RegExp(`${token}|${NEW_PASSWORD}|agente\\.ok|127\\.0\\.0\\.1`));

  // Concorrência: um vence.
  const raced = await h.link((await h.seed("corrida")).id);
  const both = await Promise.all([1, 2].map(() => h.redeem.redeem({ token: raced, password: NEW_PASSWORD, ip: "10.0.0.1" })));
  assert.deepEqual(both.map((r) => r.kind).sort(), ["invalid_link", "redeemed"]);
  // Limite por origem.
  let limited = false;
  for (let i = 0; i < 500 && !limited; i += 1) limited = (await h.redeem.redeem({ token: "x", password: "curta", ip: "10.0.0.2" })).kind === "rate_limited";
  assert.ok(limited, "o resgate tem limite por IP");
});

test("CRED-LINK-09 login recusa credencial sem senha criada com a resposta uniforme", async () => {
  const h = harness();
  await h.seed("aguardando", "AWAITING_SEND");
  await h.seed("enviado", "LINK_SENT");
  await h.seed("pronta", "PASSWORD_SET");
  await withPortal(h, async (post) => {
    const unknown = await login(post, "nao.existe", OLD_PASSWORD);
    assert.equal(unknown.status, 401);
    // A senha gravada confere: quem barra é a situação do acesso, não o hash.
    assert.deepEqual(await login(post, "aguardando", OLD_PASSWORD), unknown);
    assert.deepEqual(await login(post, "enviado", OLD_PASSWORD), unknown);
    assert.equal((await login(post, "pronta", OLD_PASSWORD)).status, 200);
  });

  // O login móvel lê a mesma credencial e recusa igual.
  const mobile = async (username: string) => {
    const issued = await h.mobile.challenge({ ip: "10.0.0.3" });
    assert.equal(issued.kind, "issued");
    const { challengeId, salt, difficulty } = (issued as { challenge: { challengeId: string; salt: string; difficulty: number } }).challenge;
    return (await h.mobile.login({ username, password: OLD_PASSWORD, challengeId, solution: solveChallenge(salt, difficulty), ip: "10.0.0.3" })).kind;
  };
  assert.equal(await mobile("aguardando"), "invalid");
  assert.equal(await mobile("enviado"), "invalid");
  assert.equal(await mobile("pronta"), "authenticated");
});
