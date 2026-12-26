import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { RlsPrismaPayoutRepository } from "../src/modules/payouts/payout-prisma.repository.js";

function harness(fail: "none" | "audit" | "commit" = "none") {
  const persisted: { recipients: Record<string, unknown>[]; audits: Record<string, unknown>[] } = { recipients: [], audits: [] };
  const txClient = {
    async $transaction(work: (tx: unknown) => Promise<unknown>) {
      const recipients: Record<string, unknown>[] = [];
      const audits: Record<string, unknown>[] = [];
      const tx = {
        async $executeRaw() { return 1; },
        payoutRecipient: { async create({ data }: { data: Record<string, unknown> }) {
          const row = { ...data, id: randomUUID(), account_confirmed_at: null };
          recipients.push(row);
          return row;
        } },
        auditLog: { async create({ data }: { data: Record<string, unknown> }) {
          if (fail === "audit") throw new Error("audit failure");
          audits.push(data);
          return data;
        } },
      };
      const result = await work(tx);
      if (fail === "commit") throw new Error("commit failure");
      persisted.recipients.push(...recipients);
      persisted.audits.push(...audits);
      return result;
    },
  };
  return { repository: new RlsPrismaPayoutRepository(txClient as never), persisted };
}

const input = () => ({ tenantId: randomUUID(), yardId: randomUUID(), actorId: randomUUID(),
  displayName: "Recebedor sintético", paymentAccountRef: "secret-synthetic", occurredAt: new Date("2026-01-01T00:00:00Z") });

test("T-12: criação de recebedor audita dados permitidos na mesma transação", async () => {
  const { repository, persisted } = harness();
  const record = input();
  const recipient = await repository.createRecipient(record);
  assert.equal(persisted.recipients.length, 1);
  assert.equal(persisted.audits.length, 1);
  assert.deepEqual(persisted.audits[0], {
    tenant_id: record.tenantId, actor_user_id: record.actorId, action: "payout_recipient.create",
    entity: "payout_recipient", entity_id: recipient.id,
    metadata: { before: null, after: { status: "PENDING_ACCOUNT", account_confirmed: false }, reason: null, outcome: "success" },
  });
  assert.equal(JSON.stringify(persisted.audits).includes("secret-synthetic"), false);
});

test("T-12: erro de auditoria reverte cadastro de recebedor", async () => {
  const { repository, persisted } = harness("audit");
  await assert.rejects(repository.createRecipient(input()), /audit failure/);
  assert.deepEqual(persisted, { recipients: [], audits: [] });
});

test("T-12: erro após auditoria reverte cadastro e auditoria", async () => {
  const { repository, persisted } = harness("commit");
  await assert.rejects(repository.createRecipient(input()), /commit failure/);
  assert.deepEqual(persisted, { recipients: [], audits: [] });
});
