import "dotenv/config";

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { env } from "../src/config/env.js";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { lotArtifactMetadata, lotArtifactStore } from "./helpers/auction-lot-artifact.fixture.js";
import { issueLotLink, openLotLink } from "../src/modules/auction/auction-lot-link.js";
import type { JobEnvelope } from "../src/infra/jobs/job.types.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { AuctionLotDispatchService } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type OrgFixture } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("auction lot isolation db requer DATABASE_URL");

test("envio e links isolados entre organizações e pátios", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const orgA = await organization(admin, "iso-a");
    const orgB = await organization(admin, "iso-b");
    const orgC = await organization(admin, "iso-c");
    orgs.push(orgA, orgB, orgC);
    const branchA1 = await branch(admin, orgA.tenantId, "A1");
    const branchA2 = await branch(admin, orgA.tenantId, "A2");
    const eventId = await event(admin, orgA, branchA1);
    const auctioneerId = await auctioneer(admin, orgA);
    const dispatchId = await dispatch(admin, orgA, branchA1, eventId, auctioneerId);

    const repository = new PrismaAuctionLotDispatchRepository(role.client);
    const branchA2Reader = { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchA2 }] };
    const service = new AuctionLotDispatchService(repository, branchA2Reader, {
      providerAvailable: true, senderDomain: "test.invalid", portalBaseUrl: "https://portal.test.invalid",
    });
    const before = await counts(role.client, orgA.tenantId, dispatchId);

    await assert.rejects(
      () => service.send({ tenantId: orgA.tenantId, userId: orgA.userId }, eventId, dispatchId),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
    await assert.rejects(
      () => service.send({ tenantId: orgB.tenantId, userId: orgB.userId }, eventId, dispatchId),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
    await assert.rejects(
      () => service.send({ tenantId: orgC.tenantId, userId: orgC.userId }, eventId, dispatchId),
      (error: unknown) => (error as { statusCode?: number }).statusCode === 404,
    );
    assert.deepEqual(await counts(role.client, orgA.tenantId, dispatchId), before, "404 não pode criar tentativa, token ou outbox");
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((org) => org.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((org) => org.tenantId));
    await admin.$disconnect();
  }
});

async function organization(admin: PrismaClient, prefix: string): Promise<OrgFixture> {
  const suffix = randomUUID().slice(0, 8);
  return createOrgWithUser(admin, {
    name: `Org ${prefix} ${suffix}`, slug: `${prefix}-${suffix}`,
    email: `${prefix}-${suffix}@test.invalid`, password: "P@ssw0rd-isolation",
  });
}

async function branch(admin: PrismaClient, tenantId: string, code: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO branches (tenant_id,name,code) VALUES ($1::uuid,$2,$3) RETURNING id`, tenantId, `Pátio ${code}`, `${code}-${randomUUID().slice(0, 6)}`,
  );
  return rows[0].id;
}

async function event(admin: PrismaClient, org: OrgFixture, branchId: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_events (tenant_id,branch_id,name,auction_on,status,version,client_action_id,created_by,updated_by)
     VALUES ($1::uuid,$2::uuid,'Isolamento',now()+interval '1 day','DRAFT',1,gen_random_uuid(),$3::uuid,$3::uuid) RETURNING id`,
    org.tenantId, branchId, org.userId,
  );
  return rows[0].id;
}

async function auctioneer(admin: PrismaClient, org: OrgFixture): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO official_auctioneers (tenant_id,name,email,created_by,updated_by)
     VALUES ($1::uuid,'Leiloeiro','leiloeiro@test.invalid',$2::uuid,$2::uuid) RETURNING id`, org.tenantId, org.userId,
  );
  return rows[0].id;
}

async function dispatch(admin: PrismaClient, org: OrgFixture, branchId: string, eventId: string, auctioneerId: string): Promise<string> {
  const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    `INSERT INTO auction_lot_dispatches
       (tenant_id,branch_id,event_id,auctioneer_id,recipient_email,status,artifact_ref,created_by,updated_by,artifact_sha256,artifact_bytes)
     VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'leiloeiro@test.invalid','READY','opaque/v1.zip',$5::uuid,$5::uuid,$6,$7) RETURNING id`,
    org.tenantId, branchId, eventId, auctioneerId, org.userId, lotArtifactMetadata.artifact_sha256, lotArtifactMetadata.artifact_bytes,
  );
  return rows[0].id;
}

async function counts(client: PrismaClient, tenantId: string, dispatchId: string): Promise<{ attempts: number; tokens: number; outboxes: number }> {
  return withTenantRls(client, tenantId, async (tx) => {
    const [attempts, tokens, outboxes] = await Promise.all([
      tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int n FROM auction_lot_dispatch_attempts WHERE dispatch_id=$1::uuid`, dispatchId),
      tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int n FROM auction_lot_dispatch_tokens WHERE dispatch_id=$1::uuid`, dispatchId),
      tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int n FROM auction_lot_dispatch_outboxes WHERE dispatch_id=$1::uuid`, dispatchId),
    ]);
    return { attempts: attempts[0].n, tokens: tokens[0].n, outboxes: outboxes[0].n };
  });
}

async function cleanupDomain(admin: PrismaClient, tenantIds: readonly string[]): Promise<void> {
  if (tenantIds.length === 0) return;
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
    for (const tenantId of tenantIds) {
      for (const table of ["auction_lot_dispatch_tokens", "auction_lot_dispatch_attempts", "auction_lot_dispatch_outboxes", "auction_lot_dispatches", "official_auctioneers", "auction_events", "branches"] as const) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id=$1::uuid`, tenantId);
      }
    }
  });
}


test("worker repete falha temporária com a mesma tentativa e links válidos", async () => {
  const tenantId = randomUUID();
  const attemptId = randomUUID();
  const downloadId = randomUUID();
  const confirmId = randomUUID();
  const now = new Date();
  const download = await issueLotLink({ tenantId, tokenId: downloadId, kind: "DOWNLOAD", now });
  const confirm = await issueLotLink({ tenantId, tokenId: confirmId, kind: "CONFIRM", now });
  let attemptStatus = "PENDING";
  let dispatchStatus = "SENDING";
  let revoked = false;
  const row = {
    dispatch_id: randomUUID(), recipient_email: "leiloeiro@test.invalid", artifact_ref: "opaque/v1.zip", attempt_id: attemptId,
    ...lotArtifactMetadata,
    sender_email: "sender@test.invalid", cc_emails: [], subject: "Lote",
    download_id: downloadId, download_hash: download.nonceHash, download_expires_at: download.expiresAt,
    confirm_id: confirmId, confirm_hash: confirm.nonceHash, confirm_expires_at: confirm.expiresAt, has_withdrawn_lot: false,
  };
  let protectedLinks: string | null = null;
  const outboxId = randomUUID();
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => strings.join("?").includes("FROM auction_lot_dispatch_outboxes")
      ? [{ id: outboxId, protected_links: protectedLinks }]
      : attemptStatus === "PENDING" ? [row] : [],
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("UPDATE auction_lot_dispatch_outboxes")) protectedLinks = sql.includes("payload-'") ? null : String(values[0]);
      if (sql.includes("UPDATE auction_lot_dispatch_attempts")) attemptStatus = sql.includes("'SENT'") ? "SENT" : "FAILED";
      if (sql.includes("UPDATE auction_lot_dispatch_tokens")) revoked = true;
      if (sql.includes("UPDATE auction_lot_dispatches")) dispatchStatus = String(values[0]);
      return 1;
    },
  };
  const client = { $transaction: async (fn: (arg: typeof tx) => unknown) => fn(tx) } as unknown as PrismaClient;
  const messages: Array<{ to: string; text: string }> = [];
  const handler = createAuctionLotDispatchSendJobHandler({ client, store: lotArtifactStore, mailer: { send: async (message) => {
    messages.push(message);
    if (messages.length === 1) throw new Error("temporary");
    return { messageId: "accepted" };
  } } });
  const job = { tenantId, attempts: 0, maxAttempts: 2 } as JobEnvelope;
  await assert.rejects(() => handler({ attempt_id: attemptId }, job), /temporary/);
  assert.equal(attemptStatus, "PENDING");
  assert.equal(dispatchStatus, "SENDING");
  assert.equal(revoked, false);
  assert.ok(protectedLinks);
  assert.ok(!protectedLinks.includes(messages[0].text), "a outbox não armazena o texto do e-mail");
  for (const match of messages[0].text.matchAll(/\/links\/([^\s]+)/g)) {
    assert.ok(!protectedLinks.includes(match[1]), "a outbox não armazena links utilizáveis");
  }
  const restarted = createAuctionLotDispatchSendJobHandler({ client, store: lotArtifactStore, mailer: { send: async (message) => {
    messages.push(message);
    return { messageId: "accepted" };
  } } });
  const previousOrigins = [...env.PORTAL_CORS_ORIGINS];
  try {
    env.PORTAL_CORS_ORIGINS.splice(0, env.PORTAL_CORS_ORIGINS.length, "https://changed.test.invalid");
    await restarted({ attempt_id: attemptId }, { ...job, attempts: 1 });
  } finally {
    env.PORTAL_CORS_ORIGINS.splice(0, env.PORTAL_CORS_ORIGINS.length, ...previousOrigins);
  }
  assert.equal(attemptStatus, "SENT");
  assert.equal(dispatchStatus, "SENT");
  assert.equal(protectedLinks, null, "a outbox descarta a cópia após o envio");
  assert.equal(messages[0].to, messages[1].to);
  assert.equal(createHash("sha256").update(messages[0].text).digest("hex"), createHash("sha256").update(messages[1].text).digest("hex"), "a retentativa preserva os mesmos links");
  for (const message of messages) {
    const envelopes = [...message.text.matchAll(/\/links\/([^\s]+)/g)].map((match) => match[1]);
    assert.equal(envelopes.length, 2);
    const opened = await Promise.all(envelopes.map((envelope) => openLotLink(envelope, now)));
    assert.deepEqual(opened.map((link) => link?.tokenId), [downloadId, confirmId]);
    assert.deepEqual(opened.map((link) => link?.tenantId), [tenantId, tenantId]);
  }
  attemptStatus = "PENDING";
  dispatchStatus = "SENDING";
  revoked = false;
  protectedLinks = null;
  const failed = createAuctionLotDispatchSendJobHandler({ client, store: lotArtifactStore, mailer: { send: async () => { throw new Error("temporary"); } } });
  await assert.rejects(() => failed({ attempt_id: attemptId }, { ...job, attempts: 1 }), /temporary/);
  assert.equal(attemptStatus, "FAILED");
  assert.equal(dispatchStatus, "FAILED");
  assert.equal(revoked, true);
  attemptStatus = "PENDING";
  dispatchStatus = "SENDING";
  revoked = false;
  row.has_withdrawn_lot = true;
  let sent = false;
  const withdrawn = createAuctionLotDispatchSendJobHandler({ client, mailer: { send: async () => { sent = true; return { messageId: "unexpected" }; } } });
  await withdrawn({ attempt_id: attemptId }, job);
  assert.equal(sent, false);
  assert.equal(attemptStatus, "FAILED");
  assert.equal(dispatchStatus, "FAILED");
  assert.equal(revoked, true);
});


test("worker persiste retentativa e revogação no esgotamento", async () => {
  const admin = createPrismaClient(connectionString!);
  const role = await createEphemeralRole(admin, connectionString!);
  const orgs: OrgFixture[] = [];
  try {
    const org = await organization(admin, "retry");
    orgs.push(org);
    const branchId = await branch(admin, org.tenantId, "retry");
    const auctioneerId = await auctioneer(admin, org);
    const repository = new PrismaAuctionLotDispatchRepository(role.client);
    async function prepare() {
      // Evento novo por cenário: o índice auction_lot_dispatches_active_event_key (status <> 'FAILED')
      // recusa um segundo despacho ativo no mesmo evento, e o primeiro cenário termina SENT — ainda
      // ativo para o índice. Sem evento próprio, o esgotamento morreria em 23505 antes de provar nada.
      const scenarioEventId = await event(admin, org, branchId);
      const dispatchId = await dispatch(admin, org, branchId, scenarioEventId, auctioneerId);
      const now = new Date();
      const downloadId = randomUUID();
      const confirmId = randomUUID();
      const download = await issueLotLink({ tenantId: org.tenantId, tokenId: downloadId, kind: "DOWNLOAD", now });
      const confirm = await issueLotLink({ tenantId: org.tenantId, tokenId: confirmId, kind: "CONFIRM", now });
      const attempt = await repository.createSendAttempt({
        tenantId: org.tenantId, dispatchId, actorId: org.userId, senderEmail: "sender@test.invalid", ccEmails: [], subject: "Lote", resend: false,
        downloadToken: { id: downloadId, hash: download.nonceHash, expiresAt: download.expiresAt },
        confirmToken: { id: confirmId, hash: confirm.nonceHash, expiresAt: confirm.expiresAt },
      });
      return { dispatchId, attemptId: attempt.attemptId, downloadId, confirmId, now };
    }
    async function state(attemptId: string) {
      return withTenantRls(role.client, org.tenantId, async (tx) => {
        const attempts = await tx.$queryRaw<Array<{ status: string; dispatch_status: string }>>`
          SELECT a.status, d.status AS dispatch_status FROM auction_lot_dispatch_attempts a
          JOIN auction_lot_dispatches d ON d.tenant_id=a.tenant_id AND d.id=a.dispatch_id
          WHERE a.tenant_id=${org.tenantId}::uuid AND a.id=${attemptId}::uuid`;
        const tokens = await tx.$queryRaw<Array<{ id: string; revoked_at: Date | null }>>`
          SELECT id::text, revoked_at FROM auction_lot_dispatch_tokens
          WHERE tenant_id=${org.tenantId}::uuid AND attempt_id=${attemptId}::uuid ORDER BY kind`;
        const outboxes = await tx.$queryRaw<Array<{ protected_links: string | null }>>`
          SELECT o.payload->>'protected_links' AS protected_links FROM auction_lot_dispatch_outboxes o
          JOIN auction_lot_dispatch_attempts a ON a.tenant_id=o.tenant_id AND a.dispatch_id=o.dispatch_id
          WHERE a.tenant_id=${org.tenantId}::uuid AND a.id=${attemptId}::uuid
            AND o.event_type='auction.lot_dispatch.send_requested' AND o.payload->>'attempt_id'=${attemptId}`;
        assert.equal(outboxes.length, 1);
        return { attempt: attempts[0], tokens, protectedLinks: outboxes[0].protected_links };
      });
    }
    const first = await prepare();
    const messages: Array<{ to: string; text: string }> = [];
    const handler = createAuctionLotDispatchSendJobHandler({ client: role.client, store: lotArtifactStore, mailer: { send: async (message) => {
      messages.push(message);
      if (messages.length === 1) throw new Error("temporary");
      return { messageId: "accepted" };
    } } });
    const job = { tenantId: org.tenantId, attempts: 0, maxAttempts: 2 } as JobEnvelope;
    await assert.rejects(() => handler({ attempt_id: first.attemptId }, job), /temporary/);
    const pending = await state(first.attemptId);
    assert.deepEqual(pending.attempt, { status: "PENDING", dispatch_status: "SENDING" });
    assert.equal(pending.tokens.length, 2);
    assert.ok(pending.tokens.every((token) => token.revoked_at === null));
    assert.ok(pending.protectedLinks);
    for (const match of messages[0].text.matchAll(/\/links\/([^\s]+)/g)) {
      assert.ok(!pending.protectedLinks.includes(match[1]));
    }
    const restarted = createAuctionLotDispatchSendJobHandler({ client: role.client, store: lotArtifactStore, mailer: { send: async (message) => {
      messages.push(message);
      return { messageId: "accepted" };
    } } });
    await restarted({ attempt_id: first.attemptId }, { ...job, attempts: 1 });
    const sent = await state(first.attemptId);
    assert.deepEqual(sent.attempt, { status: "SENT", dispatch_status: "SENT" });
    assert.deepEqual(sent.tokens, pending.tokens);
    assert.equal(sent.protectedLinks, null);
    assert.equal(messages[0].to, messages[1].to);
    assert.equal(createHash("sha256").update(messages[0].text).digest("hex"), createHash("sha256").update(messages[1].text).digest("hex"));
    for (const message of messages) {
      const envelopes = [...message.text.matchAll(/\/links\/([^\s]+)/g)].map((match) => match[1]);
      assert.equal(envelopes.length, 2);
      const opened = await Promise.all(envelopes.map((envelope) => openLotLink(envelope, first.now)));
      assert.deepEqual(opened.map((link) => link?.tokenId), [first.downloadId, first.confirmId]);
      assert.deepEqual(opened.map((link) => link?.tenantId), [org.tenantId, org.tenantId]);
    }
    const last = await prepare();
    const failing = createAuctionLotDispatchSendJobHandler({ client: role.client, store: lotArtifactStore, mailer: { send: async () => { throw new Error("temporary"); } } });
    await assert.rejects(() => failing({ attempt_id: last.attemptId }, { ...job, attempts: 1 }), /temporary/);
    const exhausted = await state(last.attemptId);
    assert.deepEqual(exhausted.attempt, { status: "FAILED", dispatch_status: "FAILED" });
    assert.equal(exhausted.tokens.length, 2);
    assert.ok(exhausted.tokens.every((token) => token.revoked_at !== null));
    assert.equal(exhausted.protectedLinks, null);
  } finally {
    await role.drop();
    await cleanupDomain(admin, orgs.map((org) => org.tenantId));
    await cleanupIdentityFixture(admin, orgs.map((org) => org.tenantId));
    await admin.$disconnect();
  }
});
