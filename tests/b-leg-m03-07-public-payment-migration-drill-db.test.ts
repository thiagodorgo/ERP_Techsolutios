
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const sql = readFileSync(new URL(
  "../prisma/migrations/20270110140900_m03_07_owner_payment_principal/migration.sql", import.meta.url,
), "utf8");
const databaseUrl = process.env.DATABASE_URL;

test("CA-X1 migration drill: historical authors, public action uniqueness and settlement author", { skip: !databaseUrl }, async () => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE process_party_roles (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, process_id uuid NOT NULL);
      CREATE TEMP TABLE impound_payment_intents (
        id uuid PRIMARY KEY, tenant_id uuid NOT NULL, process_id uuid NOT NULL, created_by uuid, client_action_id text
      );
      CREATE TEMP TABLE impound_manual_settlements (
        tenant_id uuid NOT NULL, payment_intent_id uuid, process_id uuid NOT NULL,
        actor_user_id uuid NOT NULL, created_by uuid NOT NULL, origin text NOT NULL
      );
    `);
    const tenant = randomUUID(), process = randomUUID(), author = randomUUID(), role = randomUUID(), intent = randomUUID();
    const legacy = randomUUID();
    await db.query("INSERT INTO process_party_roles VALUES ($1, $2, $3)", [role, tenant, process]);
    await db.query("INSERT INTO impound_payment_intents VALUES ($1, $2, $3, NULL, NULL)", [legacy, tenant, process]);
    await db.query("INSERT INTO impound_manual_settlements VALUES ($1, NULL, $2, $3, $3, 'counter')", [tenant, process, author]);
    const beforeCommit = sql.slice(0, sql.lastIndexOf("COMMIT;"));
    await db.query(beforeCommit);
    await assert.rejects(db.query("SELECT 1 / 0"), { code: "22012" });
    await db.query("ROLLBACK");
    const reverted = await db.query("SELECT to_regclass('pg_temp.impound_payment_intents_public_action_key') AS name");
    assert.deepEqual(reverted.rows, [{ name: null }]);
    await db.query(sql);
    const insertIntent = (id: string, createdBy: string | null, action: string | null) =>
      db.query("INSERT INTO impound_payment_intents VALUES ($1, $2, $3, $4, $5, $6)", [id, tenant, process, createdBy, action, role]);
    await insertIntent(intent, null, "first-click");
    await assert.rejects(insertIntent(randomUUID(), null, "first-click"),
      { code: "23505", constraint: "impound_payment_intents_public_action_key" });
    await assert.rejects(insertIntent(randomUUID(), author, "second-click"),
      { code: "23514", constraint: "impound_payment_intents_public_author_chk" });
    await assert.rejects(insertIntent(randomUUID(), null, null),
      { code: "23514", constraint: "impound_payment_intents_public_author_chk" });
    const insertAct = (createdBy: string | null, publicPrincipal: string | null) =>
      db.query("INSERT INTO impound_manual_settlements VALUES ($1, $2, $3, $4, $4, 'online', $5)",
        [tenant, intent, process, createdBy, publicPrincipal]);
    await insertAct(null, role);
    await assert.rejects(insertAct(author, role), { code: "23514", constraint: "impound_manual_settlements_author_chk" });
    await assert.rejects(insertAct(null, null), { code: "23514", constraint: "impound_manual_settlements_author_chk" });
    const catalog = await db.query<{ indexdef: string }>(`
      SELECT pg_get_indexdef(index_class.oid) AS indexdef
      FROM pg_class index_class JOIN pg_index ON indexrelid = index_class.oid
      WHERE indrelid = 'pg_temp.impound_payment_intents'::regclass
        AND index_class.relname = 'impound_payment_intents_public_action_key'
    `);
    assert.equal(catalog.rowCount, 1);
    assert.equal(catalog.rows[0].indexdef.replace(/\bpg_temp(?:_[0-9]+)?\./, "").replace(/\s+/g, " "),
      "CREATE UNIQUE INDEX impound_payment_intents_public_action_key ON impound_payment_intents USING btree (tenant_id, process_id, public_principal_id, client_action_id) WHERE (public_principal_id IS NOT NULL)");
    assert.equal((await db.query("SELECT id FROM impound_payment_intents WHERE id = $1 AND public_principal_id IS NULL", [legacy])).rowCount, 1);
  } finally {
    await db.end();
  }
});

test("T-R2-D03 / T-R1-D02: public domain replay and projection on the migrated database", { skip: !databaseUrl }, async () => {
  const [{ createPrismaClient }, { withTenantRls }, { buildPrismaImpoundPaymentService }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("../src/modules/impound-payments/impound-payment.service.js"),
  ]);
  const db = createPrismaClient(databaseUrl!);
  const marker = randomUUID();
  const now = new Date();
  const effectiveFrom = new Date(now.getTime() - 60_000);
  const tariffId = randomUUID();
  try {
    await db.billingProviderConfig.upsert({
      where: { provider: "stripe" },
      create: { provider: "stripe", kind: "payment" },
      update: {},
    });
    await db.$executeRaw`
      INSERT INTO billing_provider_tariffs
        (id, provider, currency, payment_method, card_region, installment_count,
         fixed_fee_cents, percentage_rate_micros, calculation_rule, effective_from)
      VALUES (${tariffId}::uuid, 'stripe', 'BRL', 'pix', 'not_applicable', 0, 100, 0, 'gross_up_minimum_net_v1', ${effectiveFrom})
    `;
    const { id: tenantId } = await db.tenant.create({ data: { name: marker, slug: marker } });
    const { insertFilialSql } = await import("./helpers/yard-branch-seed.js");
    const ids = await withTenantRls(db, tenantId, async tx => {
      const branchId = await insertFilialSql(tx, tenantId);
      const account = await tx.financialAccount.create({ data: { tenant_id: tenantId, name: "Pátio" } });
      const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id)
        VALUES (${tenantId}::uuid, ${branchId}::uuid, 'Pátio', 'Rua de teste', ${account.id}::uuid) RETURNING id
      `;
      const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
        VALUES (${tenantId}::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id
      `;
      const [process] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO impound_processes
          (tenant_id, profile_id, yard_id, owner_name, vehicle_plate, vehicle_model, vehicle_color, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, frozen_at)
        VALUES (${tenantId}::uuid, ${profile.id}::uuid, ${yard.id}::uuid, 'Pessoa proprietaria', 'ABC1D23', 'Modelo sintetico', 'Prata', 'Autoridade', true, 'Placa ilegível',
          'RELEASE_IN_PROGRESS', now() - interval '3 days', now()) RETURNING id
      `;
      await tx.$executeRaw`
        INSERT INTO impound_releases (tenant_id, process_id) VALUES (${tenantId}::uuid, ${process.id}::uuid)
      `;
      await tx.$executeRaw`
        INSERT INTO process_charges (tenant_id, process_id, kind, unit_amount, total_amount)
        VALUES (${tenantId}::uuid, ${process.id}::uuid, 'REMOVAL', 100, 100)
      `;
      const party = await tx.party.create({ data: {
        tenant_id: tenantId, kind: "PERSON", display_name: "Pagador de teste", document_type: "CPF",
        document_key: "11144477735", identity_confidence: "CONFIRMED",
      } });
      const role = await tx.processPartyRole.create({ data: {
        tenant_id: tenantId, process_id: process.id, party_id: party.id, role: "PAYER", source: "portal",
        snapshot: { displayName: party.display_name, documentType: "CPF", documentKey: party.document_key, documents: [], contacts: [] },
      } });
      const [connection] = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO payment_connections (tenant_id, provider, scope, methods)
        VALUES (${tenantId}::uuid, 'stripe', 'organization', ARRAY['pix']) RETURNING id
      `;
      await tx.providerConnection.create({ data: {
        id: connection.id, tenant_id: tenantId, kind: "payment", provider: "stripe",
        environment: "sandbox", label: "Stripe sintético", status: "active", created_by: randomUUID(),
      } });
      return { processId: process.id, principalId: role.id, connectionId: connection.id };
    });
    const service = await buildPrismaImpoundPaymentService(db, {
      gate: { isEnabled: async () => true },
      clock: () => now,
      connections: { resolve: async () => ({
        ok: true, provider: "stripe", methods: ["pix"],
        account: { scope: "organization", connectionId: ids.connectionId, ownerTenantId: tenantId },
      }) },
      ledgerInputs: { resolve: async request => ({ ok: true, value: {
        yardId: request.yardId, serviceDueCents: request.serviceDueCents, platformMarginPercentage: "2.5",
        yardAmountCents: 8_000, managerAmountCents: 2_000, yardRecipientRef: "yard:fixture",
        managerRecipientRef: "manager:fixture", platformRecipientRef: "PLATFORM_MARGIN", chargeBusinessAt: now,
        tariff: { id: tariffId, provider: "stripe", currency: "BRL", paymentMethod: "pix",
          cardRegion: "not_applicable", installmentCount: 0, fixedFeeCents: 100, percentageRateMicros: 0,
          calculationRule: "gross_up_minimum_net_v1", effectiveFrom, createdAt: now, createdBy: null },
      } }) },
    });
    const session = { tenantId, processId: ids.processId };
    const snapshot = () => withTenantRls(db, tenantId, async tx => {
      const where = { tenant_id: tenantId };
      return {
        intents: await tx.impoundPaymentIntent.findMany({ where }),
        refs: await tx.impoundPaymentRef.count({ where }),
        ledgers: await tx.impoundPaymentLedger.findMany({ where }),
        queue: await tx.patioChargeOutbox.count({ where }),
      };
    });
    const initial = await snapshot();
    const liveIndex = await db.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'impound_payment_intents'
        AND indexname = 'impound_payment_intents_live_link_key'
    `;
    assert.equal(liveIndex.length, 1);
    assert.equal(liveIndex[0].indexdef.replace(/\s+/g, " "),
      "CREATE UNIQUE INDEX impound_payment_intents_live_link_key ON public.impound_payment_intents USING btree (tenant_id, process_id) WHERE (status = ANY (ARRAY['pending'::text, 'cancel_requested'::text]))");
    assert.deepEqual(await service.projectPublicPayment(session, "pix"),
      { yardAmountCents: 10_000, platformFeeCents: 0, providerFeeCents: 100, totalPayableCents: 10_100, currency: "BRL" });
    assert.deepEqual(await snapshot(), initial);
    const action = { method: "pix", clientActionId: "same-click" } as const;
    const [first, replay] = await Promise.all([service.createOrReplayPublic(session, action), service.createOrReplayPublic(session, action)]);
    assert.equal(first.id, replay.id);
    const written = await snapshot();
    assert.deepEqual(await service.readPublicPayment(session), {
      method: "pix", status: "pending", expiresAt: first.expiresAt.toISOString(),
      yardAmountCents: 10_000, platformFeeCents: 0, providerFeeCents: 100,
      totalPayableCents: 10_100, currency: "BRL", checkoutAvailable: false,
    });
    assert.equal(written.intents.length, 1);
    assert.equal(written.intents[0].public_principal_id, ids.principalId);
    assert.equal(written.intents[0].created_by, null);
    assert.equal(written.refs, 1);
    assert.equal(written.ledgers.length, 1);
    assert.equal(Number(written.ledgers[0].amount_cents), 10_100);
    assert.equal(written.queue, 1);
    await assert.rejects(service.createOrReplayPublic(session, { ...action, method: "credit_card" }),
      { statusCode: 409, reason: "duplicate_action" });
    assert.deepEqual(await snapshot(), written);

    const [{ PrismaSettlementUnitRunner }, { applyOnlinePayment }, { projectConfirmedStripe05bFee }] = await Promise.all([
      import("../src/modules/charging/charge-prisma.repository.js"),
      import("../src/modules/impound-payments/impound-payment.online-apply.js"),
      import("../src/modules/subscription-billing/providers/provider-reconciliation.service.js"),
    ]);
    const runner = new PrismaSettlementUnitRunner(db);
    const ledger = written.ledgers[0];
    const chargeId = "ch_" + marker;
    const providerIntentId = "pi_" + marker;
    const paidAt = new Date();
    const result = await applyOnlinePayment(runner, {
      tenantId, intentId: first.id, provider: "stripe", reference: "patio:" + first.id,
      ledgerReference: ledger.external_reference, providerIntentId, chargeId, account: first.account,
      grossCents: 10_100, method: "pix", registeredAt: paidAt,
      captures: [{ providerFactKey: chargeId, grossCents: 10_100, occurredAt: paidAt }],
    });
    assert.ok(result.outcome === "applied" && result.kind === "settled", JSON.stringify(result));
    const settlementId = result.receipt.settlementId;
    await runner.run(tenantId, unit => projectConfirmedStripe05bFee({ tenantId, unit, now: paidAt }, settlementId));

    const { trails, fee } = await withTenantRls(db, tenantId, async tx => ({
      trails: await tx.auditLog.findMany({
        where: { tenant_id: tenantId, entity: "impound_payment_intent", entity_id: first.id, action: "impound_payment.applied" },
        select: { actor_user_id: true, metadata: true },
      }),
      fee: await tx.billingProviderReconciliation.findFirst({
        where: { tenant_id: tenantId, ledger_id: ledger.id, intent_id: first.id },
        select: { fee_basis: true, reason: true, expected_provider_fee_cents: true },
      }),
    }));
    assert.deepEqual(trails, [{
      actor_user_id: null,
      metadata: {
        origin: "owner_portal", publicPrincipalId: ids.principalId, providerChargeId: chargeId,
        providerPaidAt: paidAt.toISOString(), appliedCents: 10_000, heldCents: 0, reason: null,
      },
    }]);
    assert.equal(fee?.reason, "provider_fee_missing");
    assert.equal(fee.expected_provider_fee_cents, 100);
    const basis = fee.fee_basis;
    assert.ok(basis && typeof basis === "object" && !Array.isArray(basis));
    assert.equal(basis.settlementId, settlementId);
    assert.equal(basis.providerIntentId, providerIntentId);
    assert.equal(basis.providerChargeId, chargeId);
    assert.equal(basis.publicPrincipalId, ids.principalId);
  } finally {
    await db.$disconnect();
  }
});
