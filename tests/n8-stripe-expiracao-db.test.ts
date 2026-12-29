import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { runImpoundPaymentExpiry } from "../src/modules/impound-payments/impound-payment.expiry.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";

import { insertFilialSql } from "./helpers/yard-branch-seed.js";

const connectionString = process.env.DATABASE_URL;

function barrier() {
  let open!: () => void;
  const reached = new Promise<void>((resolve) => { open = resolve; });
  return { reached, open };
}

test("duas passadas Prisma simultâneas pedem um único cancelamento", { skip: !connectionString }, async () => {
  const client = createPrismaClient(connectionString!);
  try {
    const slug = `n8-expiry-${randomUUID()}`;
    const tenant = await client.tenant.create({ data: { name: slug, slug, modules: ["patios"] } });
    const [profile] = await client.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenant.id}::uuid, 'Perfil de teste', 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const branchId = await insertFilialSql(client, tenant.id);
    const [yard] = await client.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address)
      VALUES (${tenant.id}::uuid, ${branchId}::uuid, 'Pátio de teste', 'Endereço de teste') RETURNING id
    `;
    const [process] = await client.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at,
         frozen_at, custody_seq_head, custody_hash_head, yard_id)
      VALUES (${tenant.id}::uuid, ${profile!.id}::uuid, 'Autoridade', true, 'Placa ilegível', 'RELEASE_IN_PROGRESS',
              now() - interval '3 days', now(), 0, NULL, ${yard!.id}::uuid)
      RETURNING id
    `;
    const account = randomUUID();
    await client.providerConnection.create({ data: {
      id: account, tenant_id: tenant.id, provider: "stripe", kind: "payment", environment: "sandbox",
      label: "Stripe teste", status: "active", created_by: randomUUID(),
    } });
    const externalChargeId = `cs_${randomUUID()}`;
    const [intent] = await client.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_payment_intents
        (tenant_id, process_id, amount, methods, payer_name, payer_document, provider, payment_connection_id,
         external_charge_id, expires_at, settled_charge_ids)
      VALUES (${tenant.id}::uuid, ${process!.id}::uuid, 10, ARRAY['pix']::text[], 'Pagador Sintético', '11144477735',
              'stripe', ${account}::uuid, ${externalChargeId}, now() - interval '1 minute', ARRAY[]::uuid[])
      RETURNING id
    `;
    await client.impoundPaymentRef.create({ data: {
      intent_id: intent!.id, tenant_id: tenant.id, provider: "stripe", payment_connection_id: account,
    } });

    const repo = new RlsPrismaImpoundPaymentRepository(client);
    let cancelled = false;
    let calls = 0;
    let reads = 0;
    const entered = barrier();
    const release = barrier();
    const deps = {
      repo,
      resolvePort: async () => ({
        getCharge: async () => {
          if (cancelled) return { status: "cancelled" as const, raw: {} };
          if (++reads === 1) {
            entered.open();
            await release.reached;
          }
          return { status: "pending" as const, raw: {} };
        },
        cancelCharge: async (chargeId: string) => {
          calls += 1;
          cancelled = true;
          return { chargeId, status: "cancelled" as const };
        },
      }),
    };
    const now = new Date();
    const first = runImpoundPaymentExpiry(deps, tenant.id, now);
    try {
      await Promise.race([
        entered.reached,
        first.then(() => { throw new Error("a primeira passada precisa consultar a cobrança"); }),
      ]);
      await runImpoundPaymentExpiry(deps, tenant.id, now);
    } finally {
      release.open();
      await first;
    }

    assert.equal(calls, 1);
    const current = await repo.findById(tenant.id, intent!.id);
    assert.equal(current?.status, "cancelled");
    assert.equal(current?.cancelReason, "expire");
    assert.equal(current?.paidCents, 0);
    const ref = await client.impoundPaymentRef.findUniqueOrThrow({ where: { intent_id: intent!.id } });
    assert.equal(ref.watch, "none");
    assert.equal(ref.next_check_at, null);
    assert.equal(ref.external_charge_id, externalChargeId);
  } finally {
    await client.$disconnect();
  }
});
