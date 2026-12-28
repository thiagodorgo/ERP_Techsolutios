import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaAuctionLotDispatchRepository } from "../src/modules/auction/auction-lot-dispatch-prisma.repository.js";
import { LOT_DISPATCH_AUDIT_KEYS } from "../src/modules/auction/auction-lot-dispatch.service.js";
import { issueLotLink } from "../src/modules/auction/auction-lot-link.js";
import { createAuctioneerLinkRouter, PrismaAuctionLotPublicRepository } from "../src/modules/auction/auction-lot-public.routes.js";
import { scopeFromPersistedRows } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { createPortalApp } from "../src/portal-app.js";
import { cleanupIdentityFixture, createOrgWithUser } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("auction lot public links db requer DATABASE_URL");

test("GET não consome, baixas reutilizáveis atualizam a data e link revogado não grava", async () => {
  await withFixture(async ({ db, tenantId, downloadId, downloadEnvelope }) => {
    const repo = new PrismaAuctionLotPublicRepository(db);
    const store = {
      retention: "permanent" as const,
      put: async () => ({ ref: "artifact.zip" }),
      head: async () => ({ bytes: 9 }),
      open: async () => Readable.from(["zip-bytes"]),
      assertPermanentRetention: async () => undefined,
    };
    const persistedDownload = async () => {
      const [row] = await db.$queryRaw<Array<{ download_count: number; downloaded_at: string | null; used_at: Date | null }>>`
        SELECT download_count, downloaded_at::text, used_at
          FROM auction_lot_dispatch_tokens
         WHERE tenant_id=${tenantId}::uuid AND id=${downloadId}::uuid
      `;
      return row;
    };
    const app = createPortalApp({ auctioneerRouter: createAuctioneerLinkRouter(repo, store) });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const downloadUrl = `${baseUrl}/portal/v1/auctioneer/links/${downloadEnvelope}/download`;
    try {
      for (let index = 0; index < 3; index += 1) {
        assert.equal((await fetch(`${baseUrl}/portal/v1/auctioneer/links/${downloadEnvelope}`)).status, 200);
      }
      assert.deepEqual(await persistedDownload(), { download_count: 0, downloaded_at: null, used_at: null });
      const response = await fetch(downloadUrl, { method: "POST" });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.match(response.headers.get("content-disposition") ?? "", /^attachment;/);
      assert.equal(await response.text(), "zip-bytes");
      const first = await persistedDownload();
      assert.equal(first.download_count, 1);
      assert.notEqual(first.downloaded_at, null, "a primeira baixa grava a data");
      assert.equal(first.used_at, null);

      const secondResponse = await fetch(downloadUrl, { method: "POST" });
      assert.equal(secondResponse.status, 200);
      assert.equal(await secondResponse.text(), "zip-bytes");
      const second = await persistedDownload();
      assert.equal(second.download_count, 2);
      assert.ok(first.downloaded_at && second.downloaded_at && second.downloaded_at > first.downloaded_at,
        "a segunda baixa atualiza a data com a precisão do banco");
      assert.equal(second.used_at, null);

      await db.$executeRaw`
        UPDATE auction_lot_dispatch_tokens SET revoked_at=now()
         WHERE tenant_id=${tenantId}::uuid AND id=${downloadId}::uuid
      `;
      const refused = await fetch(downloadUrl, { method: "POST" });
      assert.equal(refused.status, 404);
      await refused.json();
      assert.deepEqual(await persistedDownload(), second, "link recusado não altera contador nem datas");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});

test("listagem devolve a última baixa por despacho e nulo sem registro", async () => {
  await withFixture(async ({ db, tenantId, eventId, dispatchId, downloadId, confirmId }) => {
    const [previous] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auction_lot_dispatches
        (tenant_id,event_id,auctioneer_id,recipient_email,status,version,artifact_ref,created_by,updated_by)
      SELECT tenant_id,event_id,auctioneer_id,recipient_email,'SUPERSEDED',2,artifact_ref,created_by,updated_by
        FROM auction_lot_dispatches WHERE tenant_id=${tenantId}::uuid AND id=${dispatchId}::uuid
      RETURNING id::text
    `;
    const [previousAttempt] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auction_lot_dispatch_attempts (tenant_id,dispatch_id,attempt_no,status,cc_emails)
      VALUES (${tenantId}::uuid,${previous.id}::uuid,1,'SENT',ARRAY[]::text[]) RETURNING id::text
    `;
    const previousTokenId = randomUUID();
    await db.$executeRaw`
      INSERT INTO auction_lot_dispatch_tokens
        (id,tenant_id,dispatch_id,attempt_id,kind,token_hash,expires_at,download_count)
      VALUES (${previousTokenId}::uuid,${tenantId}::uuid,${previous.id}::uuid,${previousAttempt.id}::uuid,
              'DOWNLOAD','previous-download',now(),3)
    `;

    const olderAt = new Date("2026-12-19T12:00:00Z");
    const latestAt = new Date("2026-12-20T12:00:00Z");
    const confirmationAt = new Date("2026-12-21T12:00:00Z");
    const [resendAttempt] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO auction_lot_dispatch_attempts (tenant_id,dispatch_id,attempt_no,status,cc_emails)
      VALUES (${tenantId}::uuid,${dispatchId}::uuid,2,'SENT',ARRAY[]::text[]) RETURNING id::text
    `;
    await db.$executeRaw`
      INSERT INTO auction_lot_dispatch_tokens
        (tenant_id,dispatch_id,attempt_id,kind,token_hash,expires_at,download_count,downloaded_at)
      VALUES (${tenantId}::uuid,${dispatchId}::uuid,${resendAttempt.id}::uuid,
              'DOWNLOAD','resend-download',now(),1,${olderAt})
    `;
    await db.$executeRaw`
      UPDATE auction_lot_dispatch_tokens SET download_count=1, downloaded_at=${latestAt}, revoked_at=now()
       WHERE tenant_id=${tenantId}::uuid AND id=${downloadId}::uuid
    `;
    await db.$executeRaw`
      UPDATE auction_lot_dispatch_tokens SET downloaded_at=${confirmationAt}, used_at=${confirmationAt}
       WHERE tenant_id=${tenantId}::uuid AND id=${confirmId}::uuid
    `;

    const repository = new PrismaAuctionLotDispatchRepository(db);
    const scope = scopeFromPersistedRows([{ scope_type: "ORGANIZATION" }]);
    const list = async () => new Map((await repository.listDispatches(tenantId, eventId, scope))
      .map(({ id, downloadedAt }) => [id, downloadedAt]));
    assert.deepEqual(await list(), new Map([[dispatchId, latestAt], [previous.id, null]]));

    await db.$executeRaw`
      UPDATE auction_lot_dispatch_tokens SET downloaded_at=${confirmationAt}
       WHERE tenant_id=${tenantId}::uuid AND id=${previousTokenId}::uuid
    `;
    assert.deepEqual(await list(), new Map([[dispatchId, latestAt], [previous.id, confirmationAt]]));
  });
});

test("confirmação grava uma vez com IP resumido", async () => {
  await withFixture(async ({ db, tenantId, confirmId, dispatchId }) => {
    const repo = new PrismaAuctionLotPublicRepository(db);
    await repo.confirm(tenantId, confirmId, "203.0.113.0/24");
    const first = await db.$queryRawUnsafe<Array<{ used_at: Date }>>(
      `SELECT used_at FROM auction_lot_dispatch_tokens WHERE id=$1::uuid`, confirmId,
    );
    await repo.confirm(tenantId, confirmId, "198.51.100.0/24");
    const second = await db.$queryRawUnsafe<Array<{ used_at: Date }>>(
      `SELECT used_at FROM auction_lot_dispatch_tokens WHERE id=$1::uuid`, confirmId,
    );
    const rows = await db.$queryRawUnsafe<Array<{ confirmed_ip_prefix: string; status: string }>>(
      `SELECT confirmed_ip_prefix,status FROM auction_lot_dispatches WHERE id=$1::uuid`, dispatchId,
    );
    assert.deepEqual(rows[0], { confirmed_ip_prefix: "203.0.113.0/24", status: "CONFIRMED" });
    assert.equal(second[0].used_at.getTime(), first[0].used_at.getTime(), "segunda confirmação não escreve");
  });
});

test("reenvio revoga os links antigos", async () => {
  await withFixture(async ({ db, tenantId, dispatchId, downloadId, userId }) => {
    const nextDownloadId = randomUUID();
    const nextConfirmId = randomUUID();
    const nextDownload = await issueLotLink({ tenantId, tokenId: nextDownloadId, kind: "DOWNLOAD", now: new Date() });
    const nextConfirm = await issueLotLink({ tenantId, tokenId: nextConfirmId, kind: "CONFIRM", now: new Date() });
    const repo = new PrismaAuctionLotDispatchRepository(db);
    const result = await repo.createSendAttempt({
      tenantId, dispatchId, actorId: userId, senderEmail: "no-reply@test.invalid", ccEmails: [], subject: "Reenvio",
      downloadToken: { id: nextDownloadId, hash: nextDownload.nonceHash, expiresAt: nextDownload.expiresAt },
      confirmToken: { id: nextConfirmId, hash: nextConfirm.nonceHash, expiresAt: nextConfirm.expiresAt },
      resend: true,
    });
    const publicRepo = new PrismaAuctionLotPublicRepository(db);
    assert.equal(result.attemptNo, 2);
    assert.ok((await publicRepo.findToken(tenantId, downloadId))?.revoked_at);
  });
});

test("auditoria e logs do envio não carregam segredo nem PII", async () => {
  assert.deepEqual(LOT_DISPATCH_AUDIT_KEYS, ["dispatchId", "eventId", "version", "status", "attemptNo"]);
  await withFixture(async ({ db, tenantId }) => {
    const rows = await db.$queryRawUnsafe<Array<{ metadata: unknown }>>(`SELECT metadata FROM audit_logs WHERE tenant_id=$1::uuid`, tenantId);
    assert.doesNotMatch(JSON.stringify(rows), /recipient|email|token_hash|envelope|ip_address|bucket|storage/i);
  });
});

async function withFixture(callback: (fixture: { db: ReturnType<typeof createPrismaClient>; tenantId: string; userId: string; eventId: string; dispatchId: string; downloadId: string; confirmId: string; downloadEnvelope: string }) => Promise<void>) {
  const db = createPrismaClient(connectionString!);
  const org = await createOrgWithUser(db, {
    name: "Org public link", slug: `public-link-${randomUUID().slice(0, 8)}`,
    email: `public-link-${randomUUID().slice(0, 8)}@test.invalid`, password: "P@ssw0rd-link",
  });
  try {
    const event = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_events (tenant_id,name,auction_on,status,version,client_action_id,created_by,updated_by)
       VALUES ($1::uuid,'Link',now()+interval '1 day','DRAFT',1,gen_random_uuid(),$2::uuid,$2::uuid) RETURNING id`, org.tenantId, org.userId,
    );
    const auctioneer = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO official_auctioneers (tenant_id,name,email,created_by,updated_by)
       VALUES ($1::uuid,'Leiloeiro','link@test.invalid',$2::uuid,$2::uuid) RETURNING id`, org.tenantId, org.userId,
    );
    const dispatch = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_lot_dispatches (tenant_id,event_id,auctioneer_id,recipient_email,status,artifact_ref,created_by,updated_by)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'link@test.invalid','SENT','artifact.zip',$4::uuid,$4::uuid) RETURNING id`,
      org.tenantId, event[0].id, auctioneer[0].id, org.userId,
    );
    const attempt = await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO auction_lot_dispatch_attempts (tenant_id,dispatch_id,attempt_no,status,cc_emails)
       VALUES ($1::uuid,$2::uuid,1,'SENT',ARRAY[]::text[]) RETURNING id`, org.tenantId, dispatch[0].id,
    );
    const downloadId = randomUUID();
    const confirmId = randomUUID();
    const now = new Date();
    const download = await issueLotLink({ tenantId: org.tenantId, tokenId: downloadId, kind: "DOWNLOAD", now });
    const confirm = await issueLotLink({ tenantId: org.tenantId, tokenId: confirmId, kind: "CONFIRM", now });
    await db.$executeRawUnsafe(
      `INSERT INTO auction_lot_dispatch_tokens (id,tenant_id,dispatch_id,attempt_id,kind,token_hash,expires_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'DOWNLOAD',$5,$6),($7::uuid,$2::uuid,$3::uuid,$4::uuid,'CONFIRM',$8,$9)`,
      downloadId, org.tenantId, dispatch[0].id, attempt[0].id, download.nonceHash, download.expiresAt,
      confirmId, confirm.nonceHash, confirm.expiresAt,
    );
    await callback({ db, tenantId: org.tenantId, userId: org.userId, eventId: event[0].id, dispatchId: dispatch[0].id, downloadId, confirmId, downloadEnvelope: download.envelope });
  } finally {
    await db.$executeRawUnsafe(`DELETE FROM auction_lot_dispatch_outboxes WHERE tenant_id=$1::uuid`, org.tenantId);
    await db.$executeRawUnsafe(`DELETE FROM auction_lot_dispatch_tokens WHERE tenant_id=$1::uuid`, org.tenantId);
    await db.$executeRawUnsafe(`DELETE FROM auction_lot_dispatch_attempts WHERE tenant_id=$1::uuid`, org.tenantId);
    await db.$executeRawUnsafe(`DELETE FROM auction_lot_dispatches WHERE tenant_id=$1::uuid`, org.tenantId);
    await db.$executeRawUnsafe(`DELETE FROM official_auctioneers WHERE tenant_id=$1::uuid`, org.tenantId);
    await db.$executeRawUnsafe(`DELETE FROM auction_events WHERE tenant_id=$1::uuid`, org.tenantId);
    await cleanupIdentityFixture(db, [org.tenantId]);
    await db.$disconnect();
  }
}
