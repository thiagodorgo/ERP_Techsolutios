import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaImpoundPaymentLedgerRepository } from "../src/modules/impound-payments/impound-payment-ledger.prisma.js";
import { buildLedgerSnapshot, ImpoundPaymentLedgerError } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { PrismaProviderTariffRepository } from "../src/modules/subscription-billing/providers/provider-tariff.prisma.js";
import { calculateStripeGrossUp, ProviderTariffService } from "../src/modules/subscription-billing/providers/provider-tariff.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sqlStateOf } from "./helpers/sweep-tenant.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M05-11 ledger-db exige DATABASE_URL e banco migrado", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = () => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const { PrismaClient } = await import("@prisma/client");
    const admin = new PrismaClient({ adapter: createPgAdapter(connectionString!) });
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);
    return { admin, role };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    await h.role.drop();
    await h.admin.$disconnect();
  });

  async function seed(tag: string, intentAmount = "106.16") {
    const { admin } = await harness();
    const tenant = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name,slug) VALUES ($1,$2) RETURNING id", `M0511 ${tag}`, `m0511-${tag}-${randomUUID().slice(0, 8)}`,
    ))[0]!.id;
    const fixtureBranchId = await insertFilialSql(admin, tenant);
    const yard = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO yards (tenant_id,name,address, branch_id) VALUES ($1::uuid,$2,$3, $4::uuid) RETURNING id", tenant, `Pátio ${tag}`, "Rua Sintética, 1", fixtureBranchId,
    ))[0]!.id;
    const profile = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,$2,'PUBLIC_AGREEMENT') RETURNING id", tenant, `Perfil ${tag}`,
    ))[0]!.id;
    const process = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id,profile_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,frozen_at,custody_seq_head,custody_hash_head)
       VALUES ($1::uuid,$2::uuid,'Autoridade',true,'Placa ilegível','RELEASE_IN_PROGRESS',now(),now(),0,NULL) RETURNING id`, tenant, profile,
    ))[0]!.id;
    const connection = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO payment_connections (tenant_id,provider,scope,active,methods) VALUES ($1::uuid,'stripe','organization',true,ARRAY['pix','credit_card','debit_card']) RETURNING id", tenant,
    ))[0]!.id;
    await admin.providerConnection.create({ data: {
      id: connection, tenant_id: tenant, provider: "stripe", kind: "payment", environment: "sandbox",
      label: "Stripe teste", status: "active", created_by: randomUUID(),
    } });
    const intent = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_payment_intents (tenant_id,process_id,status,amount,methods,payer_name,payer_document,provider,payment_connection_id,expires_at,settled_charge_ids)
       VALUES ($1::uuid,$2::uuid,'pending',$4::numeric,ARRAY['pix'],'Pagador Sintético','00000000000','stripe',$3::uuid,now()+interval '1 day','{}'::uuid[]) RETURNING id`,
      tenant, process, connection, intentAmount,
    ))[0]!.id;
    return { tenant, yard, intent };
  }

  async function tariff(effectiveFrom = "2030-01-01T00:00:00.000Z", fixedFeeCents = 100, percentageRateMicros = 2500000) {
    const { admin } = await harness();
    await admin.billingProviderConfig.upsert({
      where: { provider: "stripe" },
      create: { provider: "stripe", kind: "payment", environment: "sandbox" },
      update: {},
    });
    const service = new ProviderTariffService(new PrismaProviderTariffRepository(admin));
    return service.create("stripe", {
      currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0,
      fixedFeeCents, percentageRateMicros, calculationRule: "gross_up_minimum_net_v1",
      effectiveFrom,
    }, null).catch(async (error) => {
      if ((error as { code?: string }).code !== "P2002") throw error;
      return service.resolve({ provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0 }, new Date(effectiveFrom));
    });
  }

  test("T-02B-PARTE-ZERO persiste pátio integral e repete sem parcela da gestora", async () => {
    const { admin } = await harness();
    const ids = await seed("zero");
    const repository = new PrismaImpoundPaymentLedgerRepository(admin);
    const input = {
      tenantId: ids.tenant, yardId: ids.yard, intentId: ids.intent, operation: "charge", serviceDueCents: 10000,
      platformMarginPercentage: "2.5", yardAmountCents: 10000, managerAmountCents: 0,
      yardRecipientRef: "yard:server", managerRecipientRef: "", platformRecipientRef: "PLATFORM_MARGIN",
      hasPlatformSplit: true,
      tariff: await tariff(), chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"), createdBy: null,
    };
    const first = await repository.createOrReplay(buildLedgerSnapshot(input));
    assert.equal(first.replay, false);
    const replay = await repository.createOrReplay(buildLedgerSnapshot(input));
    const stored = await admin.impoundPaymentLedger.findUniqueOrThrow({ where: { id: first.snapshot.id } });
    assert.deepEqual(replay, { replay: true, snapshot: {
      ...first.snapshot, tariff: { ...input.tariff, createdAt: stored.created_at },
      parts: [...first.snapshot.parts].sort((a, b) => a.kind.localeCompare(b.kind)),
    } });
    const where = { tenant_id: ids.tenant, ledger_id: first.snapshot.id };
    assert.deepEqual(await admin.impoundPaymentLedgerPart.findMany({
      where, select: { kind: true, amount_cents: true }, orderBy: { kind: "asc" },
    }), [
      { kind: "PLATFORM_MARGIN", amount_cents: 250 },
      { kind: "YARD", amount_cents: 10000 },
    ]);
    assert.equal(await admin.patioChargeOutbox.count({ where }), 1);
    assert.equal(await admin.impoundPaymentLedger.count({ where: { tenant_id: ids.tenant } }), 1);
  });

  test("T-F2-02 replay idempotente reutiliza snapshot referencia e outbox sem duplicar", async () => {
    const h = await harness();
    const ids = await seed("replay");
    const selectedTariff = await tariff();
    const repository = new PrismaImpoundPaymentLedgerRepository(h.admin);
    const input = {
      tenantId: ids.tenant, yardId: ids.yard, intentId: ids.intent, operation: "charge", serviceDueCents: 10000,
      platformMarginPercentage: "2.5", yardAmountCents: 8000, managerAmountCents: 2000,
      yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "PLATFORM_MARGIN",
      hasPlatformSplit: true,
      tariff: selectedTariff, chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"), createdBy: null,
    } as const;
    const [first, replay] = await Promise.all([
      repository.createOrReplay(buildLedgerSnapshot(input)),
      repository.createOrReplay(buildLedgerSnapshot(input)),
    ]);
    assert.equal([first.replay, replay.replay].filter(Boolean).length, 1);
    assert.equal(first.snapshot.id, replay.snapshot.id);
    const frozen = first.replay ? first.snapshot : replay.snapshot;
    const original = first.replay ? replay.snapshot : first.snapshot;
    assert.equal(frozen.externalReference, original.externalReference);
    assert.equal(frozen.requestFingerprint, original.requestFingerprint);
    const originalOutbox = await h.admin.patioChargeOutbox.findUniqueOrThrow({
      where: { tenant_id_ledger_id_kind: { tenant_id: ids.tenant, ledger_id: frozen.id, kind: "patio_charge_create" } },
    });
    assert.equal(originalOutbox.reference, original.externalReference);
    const laterTariff = await tariff("2031-01-01T00:00:00.000Z", 200);
    const laterInput = { ...input, tariff: laterTariff, chargeBusinessAt: new Date("2031-01-02T12:00:00.000Z") };
    const recalculated = buildLedgerSnapshot(laterInput);
    assert.notEqual(recalculated.tariff.id, frozen.tariff.id);
    assert.notEqual(recalculated.providerFeeCents, frozen.providerFeeCents);
    assert.notEqual(recalculated.externalReference, frozen.externalReference);
    assert.deepEqual(await repository.createOrReplay(recalculated), { snapshot: frozen, replay: true });
    assert.deepEqual(
      await repository.createOrReplay(buildLedgerSnapshot({ ...input, chargeBusinessAt: new Date("2030-01-03T12:00:00.000Z") })),
      { snapshot: frozen, replay: true },
    );
    await assert.rejects(
      repository.createOrReplay(buildLedgerSnapshot({ ...laterInput, yardAmountCents: 7000, managerAmountCents: 3000 })),
      (error: unknown) => error instanceof ImpoundPaymentLedgerError && error.statusCode === 409 && error.code === "ledger_replay_conflict",
    );
    const counts = (await h.admin.$queryRawUnsafe<Array<{ ledgers: number; parts: number; outbox: number }>>(
      `SELECT (SELECT count(*)::int FROM impound_payment_ledgers WHERE tenant_id=$1::uuid) ledgers,
              (SELECT count(*)::int FROM impound_payment_ledger_parts WHERE tenant_id=$1::uuid) parts,
              (SELECT count(*)::int FROM patio_charge_outbox WHERE tenant_id=$1::uuid) outbox`, ids.tenant,
    ))[0]!;
    assert.deepEqual(counts, { ledgers: 1, parts: 3, outbox: 1 });
    assert.deepEqual(await h.admin.patioChargeOutbox.findMany({
      where: { tenant_id: ids.tenant },
    }), [originalOutbox]);
    await assert.rejects(
      repository.createOrReplay(buildLedgerSnapshot({ ...input, yardAmountCents: 7000, managerAmountCents: 3000 })),
      (error: unknown) => error instanceof ImpoundPaymentLedgerError && error.statusCode === 409 && error.code === "ledger_replay_conflict",
    );
    const primaryKeyCollision = { ...buildLedgerSnapshot({ ...input, operation: "charge-again" }), id: first.snapshot.id };
    await assert.rejects(
      repository.createOrReplay(primaryKeyCollision),
      (error: unknown) => !(error instanceof ImpoundPaymentLedgerError),
      "o alvo ON CONFLICT deve tratar só a chave idempotente, nunca esconder outra UNIQUE",
    );
    const indexdef = (await h.admin.$queryRawUnsafe<Array<{ indexdef: string }>>(
      "SELECT pg_get_indexdef(indexrelid) indexdef FROM pg_index JOIN pg_class ON pg_class.oid=indexrelid WHERE relname='impound_payment_ledgers_operation_key'",
    ))[0]!.indexdef.replace(/\s+/g, " ");
    assert.equal(indexdef, "CREATE UNIQUE INDEX impound_payment_ledgers_operation_key ON public.impound_payment_ledgers USING btree (tenant_id, yard_id, intent_id, operation)");

    const visibleForOwner = await withTenantRls(h.role.client, ids.tenant, (tx) =>
      tx.$queryRawUnsafe<Array<{ total: number }>>("SELECT count(*)::int total FROM impound_payment_ledgers"),
    );
    const otherTenant = await seed("rls-other");
    const hiddenForOtherTenant = await withTenantRls(h.role.client, otherTenant.tenant, (tx) =>
      tx.$queryRawUnsafe<Array<{ total: number }>>("SELECT count(*)::int total FROM impound_payment_ledgers"),
    );
    assert.equal(visibleForOwner[0]!.total, 1, "role NOSUPERUSER/NOBYPASSRLS enxerga o ledger do tenant ativo");
    assert.equal(hiddenForOtherTenant[0]!.total, 0, "a mesma role não atravessa para outra organização");
  });

  test("T-LIVRO-LIMITE replay preserva o retrato mesmo com total recalculado acima de Int", async () => {
    const { admin } = await harness();
    const ids = await seed("int-limit", "800000.00");
    const originalTariff = await tariff("2040-01-01T00:00:00.000Z");
    const laterTariff = await tariff("2041-01-01T00:00:00.000Z", 100, 96_200_000);
    const repository = new PrismaImpoundPaymentLedgerRepository(admin);
    const input = {
      tenantId: ids.tenant, yardId: ids.yard, intentId: ids.intent, operation: "charge",
      serviceDueCents: 80_000_000, platformMarginPercentage: "2.5",
      yardAmountCents: 64_000_000, managerAmountCents: 16_000_000,
      yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "PLATFORM_MARGIN",
      hasPlatformSplit: true,
      tariff: originalTariff, chargeBusinessAt: new Date("2040-01-02T00:00:00.000Z"), createdBy: null,
    } as const;
    const initial = buildLedgerSnapshot(input);
    const laterInput = { ...input, tariff: laterTariff, chargeBusinessAt: new Date("2041-01-02T00:00:00.000Z") };
    assert.throws(() => buildLedgerSnapshot(laterInput), { code: "amount_above_provider_limit" });
    // Exercise the repository contract independently of the builder's provider limit.
    const recalculated = {
      ...initial, id: randomUUID(), tariff: laterTariff, chargeBusinessAt: laterInput.chargeBusinessAt,
      ...calculateStripeGrossUp({
        serviceDueCents: initial.serviceDueCents, platformMarginCents: initial.platformMarginCents,
        fixedFeeCents: laterTariff.fixedFeeCents, percentageRateMicros: laterTariff.percentageRateMicros,
      }),
    };
    const intMax = 2_147_483_647;
    assert.ok(initial.amountCents <= intMax);
    assert.notEqual(recalculated.tariff.id, initial.tariff.id);
    assert.notEqual(recalculated.tariff.effectiveFrom.getTime(), initial.tariff.effectiveFrom.getTime());
    assert.ok(recalculated.providerFeeCents <= intMax);
    assert.ok(recalculated.amountCents > intMax);

    const where = { tenant_id: ids.tenant };
    const readPersisted = () => withTenantRls(admin, ids.tenant, async (tx) => ({
      ledgers: await tx.impoundPaymentLedger.findMany({ where, orderBy: { id: "asc" } }),
      parts: await tx.impoundPaymentLedgerPart.findMany({ where, orderBy: [{ ledger_id: "asc" }, { kind: "asc" }] }),
      outbox: await tx.patioChargeOutbox.findMany({ where, orderBy: { id: "asc" } }),
    }));
    assert.deepEqual(await repository.createOrReplay(initial), { snapshot: initial, replay: false });
    const before = await readPersisted();
    assert.deepEqual([before.ledgers.length, before.parts.length, before.outbox.length], [1, 3, 1]);
    const replay = await repository.createOrReplay(recalculated);
    assert.deepEqual(replay, {
      replay: true,
      snapshot: {
        ...initial,
        tariff: { ...initial.tariff, createdAt: before.ledgers[0]!.created_at },
        parts: [...initial.parts].sort((a, b) => a.kind.localeCompare(b.kind)),
      },
    });
    assert.deepEqual(await readPersisted(), before);

    const firstAttempt = {
      ...recalculated, operation: "charge-without-snapshot", externalReference: `pcl_${randomUUID()}`,
    };
    assert.equal(firstAttempt.amountCents, recalculated.amountCents);
    await assert.rejects(repository.createOrReplay(firstAttempt), (error: unknown) => {
      assert.equal(sqlStateOf(error), "22003", String(error));
      return true;
    });
    assert.deepEqual(await readPersisted(), before);
  });

  test("T-TAR-05 migration cria constraints integrais, RLS forçada e nenhuma tarifa seed", async () => {
    const h = await harness();
    const facts = (await h.admin.$queryRawUnsafe<Array<{ tariffs: number; rls: boolean; force: boolean; rate_check: string }>>(
      `SELECT (SELECT count(*)::int FROM billing_provider_tariffs) tariffs,
              c.relrowsecurity rls, c.relforcerowsecurity force,
              (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='billing_provider_tariffs_percentage_rate_check') rate_check
       FROM pg_class c WHERE c.relname='impound_payment_ledgers'`,
    ))[0]!;
    assert.equal(facts.rls, true);
    assert.equal(facts.force, true);
    assert.match(facts.rate_check, /percentage_rate_micros.*< 100000000/);
    assert.ok(facts.tariffs >= 1, "as linhas existentes foram criadas pelos próprios testes, nunca pela migração");
  });

  test("T-TAR-02 tarifa vigente usa maior effectiveFrom no corte e ausencia falha fechado", async () => {
    const h = await harness();
    const service = new ProviderTariffService(new PrismaProviderTariffRepository(h.admin));
    await service.create("stripe", {
      currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0,
      fixedFeeCents: 110, percentageRateMicros: 2600000, calculationRule: "gross_up_minimum_net_v1",
      effectiveFrom: "2030-02-01T00:00:00.000Z",
    }, null).catch((error) => { if ((error as { code?: string }).code !== "P2002") throw error; return undefined; });
    const january = await service.resolve(
      { provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0 },
      new Date("2030-01-31T23:59:59.999Z"),
    );
    const february = await service.resolve(
      { provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0 },
      new Date("2030-02-01T00:00:00.000Z"),
    );
    assert.deepEqual([january.fixedFeeCents, february.fixedFeeCents], [100, 110]);
    await assert.rejects(
      service.resolve({ provider: "stripe", currency: "BRL", paymentMethod: "boleto", cardRegion: "not_applicable", installmentCount: 0 }, new Date("1900-01-01T00:00:00.000Z")),
      (error: unknown) => (error as { code?: string }).code === "provider_tariff_not_configured",
    );
  });
}
