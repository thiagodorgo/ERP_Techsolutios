import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createAuctionLotOutboxConsumer, PrismaAuctionLotOutboxRepository } from "../src/modules/auction/auction-lot-outbox.job.js";
import { buildAuctionLotWithdrawalNotice } from "../src/modules/auction/auction-lot-withdrawal-notice.js";
import type { LotMail } from "../src/modules/auction/auction-lot-mailer.js";

for (const kind of ["manual_withdrawal", "restriction"]) {
  for (const confirmed of [true, false]) {
    test(`T-Y5-L6 ${kind} ${confirmed ? "aceite" : "inconclusivo"} e repetição`, async () => {
      const now = new Date();
      const eventType = `auction.lot_dispatch.${kind}_notice_requested`;
      const notice = buildAuctionLotWithdrawalNotice({
        event: kind === "restriction" ? "theft" : "withdrawal", plate: "ABC1D23", lotNumber: "42",
      });
      const row = {
        tenantId: "A", id: "event", dispatchId: "dispatch", eventType, createdAt: now,
        next_attempt_at: null as Date | null, attempts: 0, status: "PENDING", lastErrorCode: null as string | null,
        noticeTitle: notice.title, noticeMessage: notice.message, sender: "a@example.org", recipient: "b@example.org",
      };
      let context = "";
      const tx = {
        $executeRaw(_sql: TemplateStringsArray, tenant: string) { context = tenant; },
        $queryRaw(sql: TemplateStringsArray, ...values: unknown[]) {
          assert.match(sql.join("?"), /WHERE tenant_id=\?::uuid/);
          if (context !== row.tenantId || values[0] !== row.tenantId || !values.includes(eventType)
            || row.status !== "PENDING" || row.next_attempt_at) return [];
          return [{ ...row, nextAttemptAt: row.next_attempt_at }];
        },
        auctionLotDispatchOutbox: {
          update({ data }: { data: object }) { Object.assign(row, data); },
          updateMany({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) {
            if (where.tenant_id !== row.tenantId || where.id !== row.id || where.status !== row.status
              || where.last_error_code !== row.lastErrorCode || where.next_attempt_at !== row.next_attempt_at) return { count: 0 };
            row.status = String(data.status);
            row.lastErrorCode = data.last_error_code as string | null;
            row.next_attempt_at = data.next_attempt_at as Date | null;
            return { count: 1 };
          },
        },
      };
      const client = { $transaction: (work: (db: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
      const messages: LotMail[] = [];
      const consume = createAuctionLotOutboxConsumer({
        repository: new PrismaAuctionLotOutboxRepository(client),
        prepare: async () => assert.fail("preparação indevida"),
        noticeMailer: {
          async send(mail: LotMail) {
            messages.push(mail);
            return { messageId: confirmed ? "receipt" : "" };
          },
        },
      });
      await consume("B");
      assert.equal(row.next_attempt_at, null);
      assert.equal(messages.length, 0);
      await consume("A");
      await consume("A");
      assert.deepEqual(messages, [{ from: row.sender, to: row.recipient, cc: [], attachments: [],
        subject: notice.title, text: notice.message }]);
      assert.equal(row.status, confirmed ? "COMPLETED" : "FAILED");
      assert.equal(row.lastErrorCode, confirmed ? null : "lot_notice_requires_review");
    });
  }
}

test("T-Y5-L6 transporte desligado preserva avisos para a próxima varredura", async () => {
  const { DisabledAuctionLotMailer } = await import("../src/modules/auction/auction-lot-mailer.js");
  const repository = new PrismaAuctionLotOutboxRepository({} as PrismaClient);
  const enabled: boolean[] = [];
  repository.claim = async (_tenant, _now, _send, noticesEnabled = false) => {
    enabled.push(noticesEnabled);
    return undefined;
  };
  await createAuctionLotOutboxConsumer({
    repository, prepare: async () => assert.fail(), noticeMailer: new DisabledAuctionLotMailer(),
  })("A");
  assert.deepEqual(enabled, [false]);
});
