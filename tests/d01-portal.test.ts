import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import type { AuthorityAccessLinkMessage } from "../src/modules/authority/authority-access-link.delivery.js";
import { InMemoryAuthorityAccessLinkRepository } from "../src/modules/authority/authority-access-link.repository.js";
import { AuthorityAccessLinkRedeemService } from "../src/modules/authority/authority-access-link-redeem.service.js";
import { AuthorityAccessLinkService } from "../src/modules/authority/authority-access-link.service.js";
import { InMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { createAuthorityCredentialRouter } from "../src/modules/authority/authority-credential.routes.js";
import { AuthorityCredentialService } from "../src/modules/authority/authority-credential.service.js";
import { InMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { InMemoryAuthorityPortalQueueRepository } from "../src/modules/authority/authority-portal-queue.repository.js";
import { AuthorityPortalQueueService } from "../src/modules/authority/authority-portal-queue.service.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityPortalService } from "../src/modules/authority/authority-portal.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryChallengeStore, InMemoryPortalAccessLogRepository, solveChallenge } from "../src/modules/portal-shared/index.js";
import { createPortalApp } from "../src/portal-app.js";

const FAST = { N: 2 ** 10, r: 8, p: 1, keylen: 32 };
const PASSWORD = "senha-sintetica-do-convite";
const ORIGIN = "https://authority.example.org";
const PREFIX = "/portal/v1/authority";

async function setup(portalUrl: string | undefined) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const units = new InMemoryAuthorityUnitRepository();
  const credentials = new InMemoryAuthorityCredentialRepository({ units });
  const links = new InMemoryAuthorityAccessLinkRepository(credentials);
  const outbox: AuthorityAccessLinkMessage[] = [];
  const invitations = new AuthorityCredentialService(credentials, FAST, units, {
    scopeReader: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    accessLinks: new AuthorityAccessLinkService({
      links, portalUrl,
      delivery: { isAvailable: () => true, admit: () => true, send: async (message) => { outbox.push(message); } },
    }),
  });
  const bucket = { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 };
  const antiAbuse = () => new AntiAbuse({ ...AUTHORITY_ANTI_ABUSE_DEFAULTS, ipBucket: bucket, loginBucket: bucket, challengeBucket: bucket, baseDifficulty: 1, maxDifficulty: 1 });
  const accessLog = new InMemoryPortalAccessLogRepository();
  const common = { tenantId, credentials, units, accessLog, antiAbuse: antiAbuse(), logSecret: "synthetic-log-secret", sessionSecret: "synthetic-authority-secret", minLatencyMs: 0 };
  const portal = new AuthorityPortalService({ ...common, challengeStore: new InMemoryChallengeStore(), challengeTtlMs: 60_000, lockThreshold: 5, lockDurationMs: 60_000, scryptParams: FAST });
  const queue = new InMemoryAuthorityPortalQueueRepository();
  const queueService = new AuthorityPortalQueueService({ ...common, queue, antiAbuse: antiAbuse() });
  const redeem = new AuthorityAccessLinkRedeemService({ ...common, links, antiAbuse: antiAbuse(), scryptParams: FAST });
  const authorityRouter = createAuthorityPortalRouter(async () => portal, undefined, undefined, undefined, undefined, async () => queueService, undefined, undefined, async () => redeem);
  const consoleApp = express();
  consoleApp.use(express.json(), attachAuthenticatedActor());
  consoleApp.use("/api/v1", createAuthorityCredentialRouter(async () => invitations));
  const servers: Server[] = [];
  async function listen(app: express.Express) {
    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const consoleUrl = await listen(consoleApp);
  const portalBase = await listen(createPortalApp({ authorityRouter }));
  const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "admin@example.org", roles: ["tenant_admin"] });
  async function post(base: string, path: string, body: unknown, bearer?: string) {
    return fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) });
  }
  const portalPost = (path: string, body: unknown, session?: string) => post(portalBase, `${PREFIX}${path}`, body, session);
  async function invite(organization = "Órgão de teste", username = `agente.${randomUUID().slice(0, 8)}`) {
    const response = await post(consoleUrl, "/api/v1/authority-credentials", {
      authority_name: organization, authority_unit_name: "Unidade de teste", yard_id: randomUUID(),
      agent_phone: "11988887777", agent_email: "agent@example.org", username,
    }, token);
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    return body.data as { id: string; username: string; accessStatus: string; authorityUnitId: string };
  }
  async function login(username: string) {
    const challenge = await portalPost("/challenge", {});
    assert.equal(challenge.status, 200);
    const { data } = await challenge.json();
    return portalPost("/login", { username, password: PASSWORD, challengeId: data.challengeId, solution: solveChallenge(data.salt, data.difficulty) });
  }
  function seedProcess(unitId: string, organizationId = tenantId) {
    const id = randomUUID();
    const serviceOrderId = randomUUID();
    const now = new Date();
    getMemoryImpoundRepositoryForTests().seedProcessForTests({
      id, tenantId: organizationId, serviceOrderId, profileId: randomUUID(), vehiclePlate: "TST1A23", vehicleUnidentified: false,
      status: "ACTIVE_CUSTODY", originAuthority: "Órgão de teste", enteredAt: now, custodySeqHead: 0, createdAt: now, updatedAt: now,
    });
    queue.linkServiceOrderToUnit(serviceOrderId, unitId);
    return id;
  }
  return {
    tenantId, credentials, links, outbox, accessLog, invite, login, portalPost, portalBase, seedProcess,
    resend: (id: string) => post(consoleUrl, `/api/v1/authority-credentials/${id}/access-link`, {}, token),
    close: () => Promise.all(servers.map((server) => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))),
  };
}

function invitationToken(message: AuthorityAccessLinkMessage): string {
  const match = message.text.match(/https:\/\/[^\s]+\/#criar-senha=([^\s]+)/);
  assert.ok(match, "a mensagem contém o link público com fragmento");
  return match[1]!;
}

test("D01-PORTAL-01 sem endereço público: reenvio dá 503 delivery_unavailable sem emitir link", async () => {
  const h = await setup(undefined);
  try {
    const credential = await h.invite();
    assert.equal(credential.accessStatus, "AWAITING_SEND");
    const response = await h.resend(credential.id);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.reason, "delivery_unavailable");
    assert.equal(h.outbox.length, 0);
    assert.equal(h.credentials.accessLinks.length, 0);
    assert.equal((await h.credentials.findById(h.tenantId, credential.id))?.accessStatus, "AWAITING_SEND");
  } finally { await h.close(); }
});

test("D01-PORTAL-02 convite HTTP → link → senha → login → aviso → fila da própria unidade", async () => {
  const h = await setup(ORIGIN);
  try {
    const own = await h.invite();
    assert.equal(own.accessStatus, "LINK_SENT");
    const token = invitationToken(h.outbox[0]!);
    assert.ok(h.outbox[0]!.text.includes(`${ORIGIN}/#criar-senha=`));
    const otherUnit = await h.invite("Outro órgão");
    const ownProcess = h.seedProcess(own.authorityUnitId);
    h.seedProcess(otherUnit.authorityUnitId);
    h.seedProcess(own.authorityUnitId, randomUUID());
    assert.equal((await h.login(own.username)).status, 401, "antes de criar a senha não entra");
    assert.equal((await h.portalPost("/access-link/redeem", { token, password: PASSWORD })).status, 204);
    const response = await h.login(own.username);
    assert.equal(response.status, 200);
    const { data: { session } } = await response.json();
    assert.equal(typeof session, "string");
    const headers = { authorization: `Bearer ${session}` };
    const queueUrl = `${h.portalBase}${PREFIX}/impound-queue`;
    assert.equal((await fetch(queueUrl, { headers })).status, 403, "o aviso continua obrigatório");
    const notice = await fetch(`${h.portalBase}${PREFIX}/location-notice`, { headers });
    const { data: { version } } = await notice.json();
    assert.equal((await h.portalPost("/location-notice/accept", { version }, session)).status, 204);
    const list = await fetch(queueUrl, { headers });
    assert.equal(list.status, 200);
    const { data } = await list.json();
    assert.deepEqual(data.items.map((item: { processId: string }) => item.processId), [ownProcess]);
    assert.equal(data.total, 1);
    assert.equal((await fetch(queueUrl)).status, 401);
    assert.ok(h.accessLog.readForTests().some((row) => row.action === "ACCESS_LINK_REDEEMED" && row.outcome === "AUTHORIZED"));
    assert.ok(h.accessLog.readForTests().some((row) => row.action === "QUEUE_LISTED" && row.outcome === "AUTHORIZED"));

    // A mesma porta pública recusa link já usado, vencido e vinculado a outra organização.
    const expired = invitationToken(h.outbox[1]!);
    const expiredRow = h.credentials.accessLinks.find((row) => row.credentialId === otherUnit.id)!;
    Object.assign(expiredRow, { expiresAt: new Date(0) });
    const foreign = await h.credentials.create({ tenantId: randomUUID(), authorityName: "Órgão externo", username: "externo", passwordHash: "unusable", createdBy: null, agentEmail: "foreign@example.org", accessStatus: "AWAITING_SEND" });
    const sendForeign = new AuthorityAccessLinkService({ links: h.links, portalUrl: ORIGIN, delivery: { isAvailable: () => true, admit: () => true, send: async (message) => { h.outbox.push(message); } } });
    assert.equal((await sendForeign.issueAndSend(foreign, randomUUID())).delivery, "sent");
    const foreignToken = invitationToken(h.outbox.at(-1)!);
    for (const invalid of [token, expired, foreignToken]) {
      const rejected = await h.portalPost("/access-link/redeem", { token: invalid, password: "outra-senha-sintetica" });
      assert.equal(rejected.status, 400);
      assert.equal((await rejected.json()).error.reason, "invalid_or_expired_link");
    }
    assert.equal((await h.credentials.findById(foreign.tenantId, foreign.id))?.accessStatus, "LINK_SENT");
    assert.equal((await h.login(own.username)).status, 200, "a recusa não altera a senha criada");
  } finally { await h.close(); }
});

test("D01-PORTAL-03 BFF da autoridade responde private, no-store no sucesso, erro e preflight", async () => {
  const h = await setup(ORIGIN);
  try {
    const responses = [
      await h.portalPost("/challenge", {}),
      await h.portalPost("/access-link/redeem", { token: "invalid", password: "curta" }),
      await fetch(`${h.portalBase}${PREFIX}/impound-queue`),
      await fetch(`${h.portalBase}${PREFIX}/missing`),
      await fetch(`${h.portalBase}${PREFIX}/access-link/redeem`, { method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-method": "POST" } }),
    ];
    assert.deepEqual(responses.map((response) => response.status), [200, 400, 401, 404, 204]);
    for (const response of responses) {
      await response.arrayBuffer();
      assert.equal(response.headers.get("cache-control"), "private, no-store", `${response.status} ${response.url}`);
      assert.equal(response.headers.get("set-cookie"), null, "a sessão continua Bearer, sem cookies do ERP");
    }
  } finally { await h.close(); }
});
