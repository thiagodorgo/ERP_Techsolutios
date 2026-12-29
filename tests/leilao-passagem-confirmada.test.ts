import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import type { JobEnvelope } from "../src/infra/jobs/job.types.js";
import { issueLotLink } from "../src/modules/auction/auction-lot-link.js";
import { createAuctionLotDispatchSendJobHandler } from "../src/modules/auction/auction-lot-send.job.js";
import { lotArtifactMetadata, lotArtifactStore } from "./helpers/auction-lot-artifact.fixture.js";

test("T-L5-X1-MEM: só o recibo definitivo e persistido chama a passagem", async (t) => {
  for (const result of ["accepted", "rejected", "inconclusive"] as const) {
    await t.test(result, async () => {
      const tenantId = randomUUID();
      const attemptId = randomUUID();
      const dispatchId = randomUUID();
      const now = new Date();
      const downloadId = randomUUID();
      const confirmId = randomUUID();
      const download = await issueLotLink({ tenantId, tokenId: downloadId, kind: "DOWNLOAD", now });
      const confirm = await issueLotLink({ tenantId, tokenId: confirmId, kind: "CONFIRM", now });
      const row = {
        dispatch_id: dispatchId, attempt_id: attemptId, artifact_ref: "opaque/lote.zip",
        ...lotArtifactMetadata,
        recipient_email: "auctioneer@test.invalid", sender_email: "sender@test.invalid", cc_emails: [],
        subject: "Lote", has_withdrawn_lot: false,
        download_id: downloadId, download_hash: download.nonceHash, download_expires_at: download.expiresAt,
        confirm_id: confirmId, confirm_hash: confirm.nonceHash, confirm_expires_at: confirm.expiresAt,
      };
      let sentInTransaction = false;
      let receiptCommitted = false;
      const tx = {
        $queryRaw: async (sql: TemplateStringsArray) => sql.join("?").includes("FOR UPDATE OF o")
          ? [{ id: randomUUID(), protected_links: null }]
          : [row],
        $executeRaw: async (sql: TemplateStringsArray) => {
          if (sql.join("?").includes("SET status='SENT',message_id")) sentInTransaction = true;
          return 1;
        },
      };
      const client = {
        $transaction: async (callback: (executor: typeof tx) => Promise<unknown>) => {
          const output = await callback(tx);
          receiptCommitted = sentInTransaction;
          return output;
        },
      } as unknown as PrismaClient;

      const handOver = t.mock.fn(async (input: { tenantId: string; attemptId: string; dispatchId: string }) => {
        assert.deepEqual(input, { tenantId, attemptId, dispatchId });
        assert.equal(receiptCommitted, true, "a passagem precisa observar o recibo já confirmado");
      });
      const mailer = { send: async () => {
        assert.equal(handOver.mock.callCount(), 0, "o provedor ainda não respondeu");
        if (result === "rejected") throw new Error("provider_rejected");
        return { messageId: result === "accepted" ? "receipt" : " " };
      } };
      const handler = createAuctionLotDispatchSendJobHandler({
        client, mailer, store: lotArtifactStore, reserveDelivery: async () => true, handOver,
      });
      const job = { id: randomUUID(), tenantId, attempts: 0, maxAttempts: 3 } as JobEnvelope;
      const run = () => handler({ attempt_id: attemptId }, job);
      if (result === "accepted") {
        await run();
        assert.equal(handOver.mock.callCount(), 1);
      } else {
        await assert.rejects(run, result === "rejected" ? /provider_rejected/ : /lot_send_missing_provider_receipt/);
        assert.equal(handOver.mock.callCount(), 0);
        assert.equal(receiptCommitted, false);
      }
    });
  }
});

test("J1-L5 · o espião registra a queda do segundo veículo na promessa retornada", async (t) => {
  const repository = {
    async handOverToAuctioneerAtomic({ processId }: { processId: string }) {
      return processId;
    },
  };
  const interrupted = t.mock.method(repository, "handOverToAuctioneerAtomic", async ({ processId }) => {
    if (processId === "second") throw Object.assign(new Error("queda após as escritas do segundo veículo"), { code: "TEST_HANDOVER_CRASH" });
    return processId;
  });

  assert.equal(await repository.handOverToAuctioneerAtomic({ processId: "first" }), "first");
  await repository.handOverToAuctioneerAtomic({ processId: "second" }).catch(() => undefined);
  const call = interrupted.mock.calls.find(({ arguments: [input] }) => input.processId === "second");
  assert.ok(call);
  await assert.rejects(call.result, { code: "TEST_HANDOVER_CRASH", message: "queda após as escritas do segundo veículo" });
});
