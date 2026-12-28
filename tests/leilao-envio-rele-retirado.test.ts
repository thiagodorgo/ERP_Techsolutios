import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { issueLotLink, LOT_LINK_TTL_MS } from "../src/modules/auction/auction-lot-link.js";
import { createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { lotArtifactMetadata, lotArtifactStore } from "./helpers/auction-lot-artifact.fixture.js";

test("lote retirado impede envio, revoga links e repetição não envia", async () => {
  const tenant = "tenant";
  const now = new Date();
  const download = await issueLotLink({ tenantId: tenant, tokenId: "d", kind: "DOWNLOAD", now });
  const confirm = await issueLotLink({ tenantId: tenant, tokenId: "c", kind: "CONFIRM", now });
  let pending = true;
  let revoked = false;
  let errorCode = "";
  let sends = 0;
  const tx = {
    async $queryRaw(strings: TemplateStringsArray) {
      const sql = strings.join("?");
      if (sql.includes("FROM auction_lot_dispatch_attempts")) return pending ? [{
        dispatch_id: "dispatch", attempt_id: "attempt", recipient_email: "to@example.test", artifact_ref: "zip",
        sender_email: "from@example.test", cc_emails: [], subject: "Assunto", download_id: "d", download_hash: download.nonceHash,
        download_expires_at: new Date(now.getTime() + LOT_LINK_TTL_MS), confirm_id: "c", confirm_hash: confirm.nonceHash,
        confirm_expires_at: new Date(now.getTime() + LOT_LINK_TTL_MS), has_withdrawn_lot: sql.includes("withdrawn_at"),
      }] : [];
      throw new Error(`unexpected query: ${sql}`);
    },
    async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const sql = strings.join("?");
      if (sql.includes("UPDATE auction_lot_dispatch_attempts")) { pending = false; errorCode = String(values[0]); }
      if (sql.includes("UPDATE auction_lot_dispatch_tokens") && sql.includes("revoked_at=now()")) revoked = true;
      return 1;
    },
  };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
  const handler = createAuctionLotDispatchSendJobHandler({ client, mailer: { async send() { sends++; return { messageId: "sent" }; } } });
  const job = { tenantId: tenant } as Parameters<typeof handler>[1];
  await handler({ attempt_id: "attempt" }, job);
  assert.equal(sends, 0);
  assert.equal(errorCode, "lot_changed_before_send");
  assert.equal(revoked, true);
  await assert.rejects(() => handler({ attempt_id: "attempt" }, job), /lot_send_unavailable/);
  assert.equal(sends, 0);
});

test("sem lote retirado envia uma vez", async () => {
  const tenant = "tenant";
  const now = new Date();
  const download = await issueLotLink({ tenantId: tenant, tokenId: "d", kind: "DOWNLOAD", now });
  const confirm = await issueLotLink({ tenantId: tenant, tokenId: "c", kind: "CONFIRM", now });
  let sends = 0;
  const tx = {
    async $queryRaw() { return [{ dispatch_id: "dispatch", attempt_id: "attempt", recipient_email: "to@example.test", artifact_ref: "zip",
      ...lotArtifactMetadata,
      sender_email: "from@example.test", cc_emails: [], subject: "Assunto", download_id: "d", download_hash: download.nonceHash,
      download_expires_at: new Date(now.getTime() + LOT_LINK_TTL_MS), confirm_id: "c", confirm_hash: confirm.nonceHash,
      confirm_expires_at: new Date(now.getTime() + LOT_LINK_TTL_MS), has_withdrawn_lot: false }]; },
    async $executeRaw() { return 1; },
  };
  const client = { $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) } as unknown as PrismaClient;
  const handler = createAuctionLotDispatchSendJobHandler({ client, store: lotArtifactStore, mailer: { async send() { sends++; return { messageId: "sent" }; } } });
  await handler({ attempt_id: "attempt" }, { tenantId: tenant } as Parameters<typeof handler>[1]);
  assert.equal(sends, 1);
});
