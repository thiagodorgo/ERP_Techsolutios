import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment-prisma.repository.js";
import { createPatioRecoveryIngress } from "../src/modules/subscription-billing/webhooks/patio-recovery-ingress.js";
import { PrismaWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.prisma.js";
import { seedReferencedPaymentIntent } from "./helpers/referenced-payment-intent-seed.js";

test("T-REC-INGRESS-DB: consulta e webhook disputam o índice existente e a primeira gravação prevalece", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL é necessária para T-REC-INGRESS-DB");
  const db = createPrismaClient(url);
  const key = randomUUID();
  const intentId = randomUUID();
  const reference = `patio:${intentId}`;
  const stripeIntent = `pi_${key}`;
  const session = `cs_${key}`;
  const charge = `ch_${key}`;
  const externalEventId = `evt_${key}`;
  const signedFirstId = `evt_signed_${key}`;
  const conflictId = `evt_conflict_${key}`;
  const receivedAt = new Date("2026-12-20T08:01:00.000Z");
  const account = { scope: "organization", connectionId: randomUUID() } as const;
  const events = new PrismaWebhookEventRepository(db);
  let tenantId: string | undefined;
  const signature = {
    provider: "stripe", bodyDigest: "a".repeat(64), signatureOk: true,
    externalReference: reference, externalResourceId: stripeIntent,
  };

  try {
    const [tenant] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO tenants (name, slug) VALUES ('Ingress test', ${"ingress-" + key}) RETURNING id
    `;
    assert.ok(tenant);
    tenantId = tenant.id;
    await withTenantRls(db, tenant.id, async (tx) => {
      await seedReferencedPaymentIntent(tx, tenant.id, account.connectionId, intentId);
      await tx.impoundPaymentRef.create({ data: {
        intent_id: intentId, tenant_id: tenant.id, provider: "stripe", payment_connection_id: account.connectionId,
      } });
    });
    const refs = new RlsPrismaImpoundPaymentRepository(db);
    const ingest = createPatioRecoveryIngress({
      events,
      resolveReference: (ref) => refs.resolveImpoundPaymentReference(ref),
      readBinding: async (resolved) => {
        assert.deepEqual(resolved, { tenantId: tenant.id, intentId });
        return {
          intent: { id: intentId, tenantId: tenant.id, provider: "stripe", account },
          ref: { provider: "stripe", account },
          ledger: { providerChargeId: session },
          receipts: [],
        };
      },
      port: {
        async readPatioEvent(target, eventId) {
          assert.deepEqual(target, { resourceId: session, externalReference: reference });
          return {
            eventId, kind: "payment_intent.succeeded", occurredAt: "2026-12-19T10:20:30.000Z",
            externalReference: reference, chargeId: session, providerIntentId: stripeIntent, providerChargeId: charge,
          };
        },
      },
      now: () => receivedAt,
    });

    assert.deepEqual(await ingest({ externalReference: reference, externalEventId }), { kind: "created", externalEventId });
    const saved = await events.find("stripe", externalEventId);
    assert.ok(saved);
    assert.equal(saved.provenance, "stripe_api");
    assert.equal(saved.signatureOk, false);
    assert.equal(saved.externalResourceId, session);
    assert.deepEqual(saved.receivedAt, receivedAt);

    const processed = await events.markStatus(saved.id, { status: "processed", incrementAttempts: true, resolvedTenantId: tenant.id });
    assert.ok(processed);
    const subsequent = await events.insertIfAbsent({ ...signature, externalEventId }, new Date());
    assert.deepEqual(subsequent, { event: processed, created: false });

    const signed = await events.insertIfAbsent({ ...signature, externalEventId: signedFirstId }, receivedAt);
    assert.equal(signed.event.provenance, "webhook");
    assert.equal(signed.event.signatureOk, true);
    assert.deepEqual(await ingest({ externalReference: reference, externalEventId: signedFirstId }), {
      kind: "replay", externalEventId: signedFirstId,
    });
    assert.deepEqual(await events.find("stripe", signedFirstId), signed.event);

    const conflict = await events.insertIfAbsent({ ...signature, externalEventId: conflictId, externalReference: `patio:${randomUUID()}` }, receivedAt);
    assert.equal((await ingest({ externalReference: reference, externalEventId: conflictId })).kind, "conflict");
    assert.deepEqual(await events.find("stripe", conflictId), conflict.event);
    assert.equal(await db.billingWebhookEvent.count({ where: { provider: "stripe", external_event_id: externalEventId } }), 1);
  } finally {
    try {
      await db.billingWebhookEvent.deleteMany({ where: { provider: "stripe", external_event_id: { in: [externalEventId, signedFirstId, conflictId] } } });
      if (tenantId) {
        const id = tenantId;
        await withTenantRls(db, id, async (tx) => {
          const where = { tenant_id: id };
          await tx.impoundPaymentRef.deleteMany({ where });
          await tx.impoundPaymentIntent.deleteMany({ where });
          await tx.providerConnection.deleteMany({ where });
          await tx.impoundProcess.deleteMany({ where });
          await tx.jurisdictionProfile.deleteMany({ where });
          await tx.yard.deleteMany({ where });
          await tx.branch.deleteMany({ where });
          await tx.tenant.delete({ where: { id } });
        });
      }
    } finally {
      await db.$disconnect();
    }
  }
});
