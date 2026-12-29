import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { createPgAdapter } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaPayoutObligationRepository } from "../src/modules/payouts/payout-obligation-prisma.repository.js";
import { persistPayoutObligationReceipt } from "../src/modules/payouts/payout-settlement.service.js";
import type { LegacyObligationConfirmationPort } from "../src/modules/payouts/payout-legacy-confirmation.port.js";
import type { PayoutObligationPaymentConfirmation } from "../src/modules/payouts/payout-obligation.types.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const databaseUrl = process.env.DATABASE_URL;

test("T-27 confirma em ambas as ordens, consulta o extrato uma vez e preserva recibo e caso no replay", {
  skip: !databaseUrl && "DATABASE_URL ausente",
}, async () => {
  const db = new PrismaClient({ adapter: createPgAdapter(databaseUrl!) });
  try {
    for (const legacyFirst of [false, true]) {
      const tenantId = randomUUID();
      const yardId = randomUUID();
      const profileId = randomUUID();
      const processId = randomUUID();
      const obligationKey = `${tenantId}:acervo:titulo-1`;
      await withTenantRls(db, tenantId, async (tx) => {
        await tx.$executeRaw`INSERT INTO tenants (id, name, slug) VALUES (${tenantId}::uuid, 'T-27', ${tenantId})`;
        const fixtureBranchId = await insertFilialSql(tx, tenantId);
        await tx.$executeRaw`INSERT INTO yards (id, tenant_id, name, address, branch_id)
          VALUES (${yardId}::uuid, ${tenantId}::uuid, 'Pátio sintético', 'Rua Sintética, 1', ${fixtureBranchId}::uuid)`;
        await tx.$executeRaw`INSERT INTO jurisdiction_profiles (id, tenant_id, name, scope)
          VALUES (${profileId}::uuid, ${tenantId}::uuid, 'Perfil sintético', 'PUBLIC_AGREEMENT')`;
        await tx.$executeRaw`INSERT INTO impound_processes (
          id, tenant_id, yard_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
          entered_at, frozen_at, custody_seq_head
        ) VALUES (
          ${processId}::uuid, ${tenantId}::uuid, ${yardId}::uuid, ${profileId}::uuid,
          'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS', now(), now(), 0
        )`;
      });
      const scope = { tenantId, yardId, obligationKey };
      const facts = {
        state: "PAID" as const, currency: "BRL", accumulatedCents: 10_000,
        confirmedAt: "2026-12-28T12:00:00Z", evidenceRef: "extrato-fixture",
        recipientCredits: [{ recipientRef: "parceiro", creditRef: "credito", creditedCents: 6000, creditedAt: "2026-12-28T12:00:00Z" }],
      };
      const legacy = { ...scope, channel: "LEGACY", paymentRef: "old", expectedCents: 10_000 } as const;
      const modern = {
        ...scope, ...facts, channel: "NEW", paymentRef: "new", expectedCents: 10_000, recipientCredits: [],
      } as const;
      const calls: string[] = [];
      const port: LegacyObligationConfirmationPort = {
        async findBySource(source) {
          assert.deepEqual(source, { ...scope, paymentRef: legacy.paymentRef });
          calls.push(source.paymentRef);
          return { ...source, ...facts };
        },
      };
      const confirm = (payment: PayoutObligationPaymentConfirmation, legacyConfirmation = port) =>
        withTenantRls(db, tenantId, (tx) => persistPayoutObligationReceipt(
          { payment }, { receipts: new PrismaPayoutObligationRepository(tx, processId), legacyConfirmation },
        ));
      const snapshot = () => withTenantRls(db, tenantId, async (tx) => ({
        receipts: await tx.$queryRaw<Array<{ kind: string; payout: string; obligation_key: string }>>`
          SELECT * FROM payout_obligation_receipts WHERE tenant_id = ${tenantId}::uuid ORDER BY kind
        `,
        cases: await tx.$queryRaw<Array<{ status: string }>>`
          SELECT * FROM duplicate_payment_refund_cases WHERE tenant_id = ${tenantId}::uuid
        `,
      }));

      const denied = await confirm(legacy, { async findBySource() { return undefined; } });
      assert.deepEqual(denied, { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" });
      assert.deepEqual(await snapshot(), { receipts: [], cases: [] });
      const [first, second] = legacyFirst ? [legacy, modern] : [modern, legacy];
      const primary = await confirm(first);
      const primaryOnly = await snapshot();
      await assert.rejects(withTenantRls(db, tenantId, async (tx) => {
        const result = await persistPayoutObligationReceipt(
          { payment: second }, { receipts: new PrismaPayoutObligationRepository(tx, processId), legacyConfirmation: port },
        );
        assert.equal(result.status, "NEW_RECEIPT");
        throw new Error("fixture: rollback do produtor");
      }), /rollback do produtor/);
      assert.deepEqual(await snapshot(), primaryOnly);
      const callsBeforeConfirmation = calls.length;
      const duplicate = await confirm(second);
      assert.equal(primary.status, "NEW_RECEIPT");
      assert.equal(duplicate.status, "NEW_RECEIPT");
      if (primary.status !== "NEW_RECEIPT" || duplicate.status !== "NEW_RECEIPT") return;
      assert.equal(primary.receipt.kind, "PRIMARY");
      assert.equal(duplicate.receipt.kind, "DUPLICATE_HELD");
      assert.equal(duplicate.payout, "NO_NEW_PAYOUT");
      const before = await snapshot();
      assert.deepEqual(before.receipts.map(({ kind, payout, obligation_key }) => [kind, payout, obligation_key]), [
        ["DUPLICATE_HELD", "NO_NEW_PAYOUT", obligationKey],
        ["PRIMARY", legacyFirst ? "LEGACY_RECONCILIATION" : "HELD", obligationKey],
      ]);
      assert.deepEqual(before.cases.map((row) => row.status), [legacyFirst ? "OPEN" : "RECOVERY_REQUIRED"]);
      const callsBeforeReplay = calls.length;
      assert.deepEqual(await confirm(first), { status: "REPLAY", receipt: primary.receipt });
      assert.deepEqual(await confirm(second), { status: "REPLAY", receipt: duplicate.receipt });
      assert.equal(calls.length, callsBeforeReplay);
      assert.equal(callsBeforeReplay - callsBeforeConfirmation, legacyFirst ? 0 : 1);
      assert.deepEqual(calls, legacyFirst ? ["old"] : ["old", "old"]);
      assert.deepEqual(await snapshot(), before);

      // M54: a segunda PRIMARY tem outra referência de pagamento; só o predicado da obrigação a recusa.
      await assert.rejects(withTenantRls(db, tenantId, (tx) => tx.$executeRaw`
        INSERT INTO payout_obligation_receipts (
          tenant_id, yard_id, process_id, obligation_key, channel, payment_ref, kind, payout,
          expected_cents, accumulated_cents, currency, confirmed_at, evidence_ref, recipient_credits
        )
        SELECT tenant_id, yard_id, process_id, obligation_key, channel, 'third', kind, payout,
          expected_cents, accumulated_cents, currency, confirmed_at, evidence_ref, recipient_credits
        FROM payout_obligation_receipts WHERE tenant_id = ${tenantId}::uuid AND kind = 'PRIMARY'
      `), (error: unknown) => {
        assert.match(String(error), /payout_obligation_receipt_primary_partial/);
        return true;
      });
      assert.deepEqual(await snapshot(), before);
    }
  } finally {
    await db.$disconnect();
  }
});
