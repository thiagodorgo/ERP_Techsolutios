import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { chargeId, fakeStripe } from "./helpers/n8-stripe-refund-server.js";
import { seedReferencedPaymentIntent } from "./helpers/referenced-payment-intent-seed.js";

const connectionString = process.env.DATABASE_URL;

test("T-N8-DB-01 referência Stripe persistida permite repetir o parcial após perder a resposta", {
  skip: !connectionString,
}, async (t) => {
  const prisma = createPrismaClient(connectionString!);
  t.after(() => prisma.$disconnect());
  const slug = `n8-stripe-refund-${randomUUID()}`;
  const tenant = await prisma.tenant.create({ data: { name: slug, slug, modules: ["patios"] } });
  const connection = await prisma.paymentConnection.create({ data: {
    tenant_id: tenant.id, provider: "stripe", scope: "organization", active: true, methods: ["pix"],
  } });
  const intentId = randomUUID();
  await withTenantRls(prisma, tenant.id, async (tx) => {
    await seedReferencedPaymentIntent(tx, tenant.id, connection.id, intentId);
    await tx.impoundPaymentRef.create({ data: {
      intent_id: intentId, tenant_id: tenant.id, payment_connection_id: connection.id,
      provider: "stripe", external_charge_id: chargeId,
    } });
  });

  const stripe = await fakeStripe(t, "lost");
  const retryClient = createPrismaClient(connectionString!);
  t.after(() => retryClient.$disconnect());
  const refund = async (db: typeof prisma) => {
    const ref = await db.impoundPaymentRef.findFirstOrThrow({ where: { intent_id: intentId, tenant_id: tenant.id } });
    assert.equal(ref.provider, "stripe");
    assert.equal(ref.external_charge_id, chargeId);
    return stripe.newAdapter().refund(ref.external_charge_id, 5_000, { idempotencyKey: "first-partial" });
  };

  await assert.rejects(refund(prisma));
  assert.equal(stripe.applied(), 1);
  stripe.forgetKeys();
  assert.deepEqual(await refund(retryClient), { chargeId, status: "partially_refunded" });
  assert.equal(stripe.applied(), 1);
  assert.equal(stripe.refunded(), 5_000);
  assert.equal(stripe.posts.length, 1);
});
