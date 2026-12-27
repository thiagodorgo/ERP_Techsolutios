import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { PrismaImpoundPaymentLedgerRepository } from "../src/modules/impound-payments/impound-payment-ledger.prisma.js";
import { buildLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { PrismaProviderReconciliationRepository } from "../src/modules/subscription-billing/providers/provider-reconciliation.prisma.js";
import { ProviderReconciliationService } from "../src/modules/subscription-billing/providers/provider-reconciliation.service.js";
import { PrismaProviderTariffRepository } from "../src/modules/subscription-billing/providers/provider-tariff.prisma.js";
import { ProviderTariffService } from "../src/modules/subscription-billing/providers/provider-tariff.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M05-11 provider-reconciliation-db exige DATABASE_URL", { skip: "Defina DATABASE_URL para a suíte -db." });
} else {
  let adminPromise: Promise<import("@prisma/client").PrismaClient> | undefined;
  let rolePromise: ReturnType<typeof createEphemeralRole> | undefined;
  let reconciliationId: string | undefined;
  const admin = () => (adminPromise ??= import("@prisma/client")
    .then((prisma) => new prisma.PrismaClient({ adapter: createPgAdapter(connectionString) })));
  const runtimeRole = async () => (rolePromise ??= createEphemeralRole(await admin(), connectionString));
  after(async () => {
    if (rolePromise) await (await rolePromise).drop();
    if (adminPromise) await (await adminPromise).$disconnect();
  });

  async function ensureLedger(tenantId?: string) {
    const db = await admin();
    const tenant = tenantId ?? (await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name,slug) VALUES ($1,$2) RETURNING id", "M0511 reconciliation", `m0511-rec-${randomUUID().slice(0, 8)}`,
    ))[0]!.id;
    const yard = (await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO yards (tenant_id,name,address) VALUES ($1::uuid,'Pátio reconciliação','Rua Sintética, 2') RETURNING id", tenant))[0]!.id;
    const profile = (await db.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id,name,scope) VALUES ($1::uuid,$2,'PUBLIC_AGREEMENT') RETURNING id",
      tenant, `Perfil reconciliação ${randomUUID()}`,
    ))[0]!.id;
    const process = (await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id,profile_id,origin_authority,vehicle_unidentified,unidentified_reason,status,entered_at,frozen_at,custody_seq_head,custody_hash_head)
       VALUES ($1::uuid,$2::uuid,'Autoridade',true,'Placa ilegível','RELEASE_IN_PROGRESS',now(),now(),0,NULL) RETURNING id`, tenant, profile,
    ))[0]!.id;
    const connection = (await db.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO payment_connections (tenant_id,provider,scope,active,methods) VALUES ($1::uuid,'stripe','organization',true,ARRAY['pix','credit_card','debit_card']) RETURNING id", tenant))[0]!.id;
    const intent = (await db.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_payment_intents (tenant_id,process_id,status,amount,methods,payer_name,payer_document,provider,payment_connection_id,expires_at,settled_charge_ids)
       VALUES ($1::uuid,$2::uuid,'pending','106.16',ARRAY['pix'],'Pagador Sintético','00000000000','stripe',$3::uuid,now()+interval '1 day','{}'::uuid[]) RETURNING id`, tenant, process, connection,
    ))[0]!.id;
    await db.billingProviderConfig.upsert({ where: { provider: "stripe" }, create: { provider: "stripe", kind: "payment", environment: "sandbox" }, update: {} });
    const tariffs = new ProviderTariffService(new PrismaProviderTariffRepository(db));
    const tariff = await tariffs.create("stripe", {
      currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0,
      fixedFeeCents: 100, percentageRateMicros: 2500000, calculationRule: "gross_up_minimum_net_v1", effectiveFrom: "2029-01-01T00:00:00.000Z",
    }, null).catch(async (error) => {
      if ((error as { code?: string }).code !== "P2002") throw error;
      return tariffs.resolve({ provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0 }, new Date("2030-01-02T00:00:00.000Z"));
    });
    return (await new PrismaImpoundPaymentLedgerRepository(db).createOrReplay(buildLedgerSnapshot({
      tenantId: tenant, yardId: yard, intentId: intent, operation: "charge", serviceDueCents: 10000,
      platformMarginPercentage: "2.5", yardAmountCents: 8000, managerAmountCents: 2000,
      yardRecipientRef: "yard:server", managerRecipientRef: "manager:server", platformRecipientRef: "platform:server",
      tariff, chargeBusinessAt: new Date("2030-01-02T00:00:00.000Z"), createdBy: null,
    }))).snapshot;
  }

  test("T-957-01 fila e decisão funcionam pelo papel NOSUPERUSER NOBYPASSRLS", async () => {
    const db = await admin();
    const role = await runtimeRole();
    const h = { admin: db, role };
    const repository = new PrismaProviderReconciliationRepository(h.role.client);
    // Sentinela: mede o cliente que o PRÓPRIO repositório usa (M-957-02), não o role.client solto.
    const measured = (repository as unknown as { prisma: import("@prisma/client").PrismaClient }).prisma;
    const [identity] = await measured.$queryRaw<Array<{ current_user: string }>>`SELECT current_user`;
    assert.equal(identity?.current_user, role.roleName, "o repositório medido deve usar o papel efêmero");
    const [attributes] = await db.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${role.roleName}
    `;
    assert.deepEqual(attributes, { rolsuper: false, rolbypassrls: false });

    const seeded = await ensureLedger();
    const ledger = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: seeded.id }, include: { parts: true } });
    const before = { status: ledger.status, amount: ledger.amount_cents, parts: ledger.parts.map((part) => [part.kind, part.amount_cents]) };
    const service = new ProviderReconciliationService(
      repository,
      () => new Date("2030-03-01T00:00:00.000Z"),
    );
    const base = {
      ledgerId: ledger.id,
      provider: "stripe" as const,
      tenantId: ledger.tenant_id,
      yardId: ledger.yard_id,
      intentId: ledger.intent_id,
      expectedProviderFeeCents: ledger.provider_fee_cents,
    };
    const opened = await service.recordFeeDifference({ ...base, actualProviderFeeCents: null });
    const reopened = await service.recordFeeDifference({ ...base, actualProviderFeeCents: ledger.provider_fee_cents + 1 });
    assert.equal(reopened?.id, opened?.id);
    assert.equal((await service.list()).some((row) => row.id === opened?.id), true);
    assert.equal((await service.get(opened!.id)).id, opened!.id);
    const closed = await service.decide(opened!.id, "50000000-0000-4000-8000-000000000001", "Conferência pelo papel de runtime.");
    assert.equal(closed.status, "CLOSED");
    assert.equal(await db.billingProviderReconciliation.count({ where: { ledger_id: ledger.id } }), 1);
    assert.equal(await db.billingProviderReconciliationDecision.count({ where: { reconciliation_id: opened!.id } }), 1);
    const current = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: ledger.id }, include: { parts: true } });
    assert.deepEqual({ status: current.status, amount: current.amount_cents, parts: current.parts.map((part) => [part.kind, part.amount_cents]) }, before);
  });

  test("T-TAR-04 fee ausente seguida de divergente mantém uma pendência e não altera ledger ou partes", async () => {
    const db = await admin();
    const role = await runtimeRole();
    const seeded = await ensureLedger();
    const ledger = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: seeded.id }, include: { parts: true } });
    const before = { status: ledger.status, amount: ledger.amount_cents, parts: ledger.parts.map((part) => [part.kind, part.amount_cents]) };
    const service = new ProviderReconciliationService(new PrismaProviderReconciliationRepository(role.client), () => new Date("2030-03-01T00:00:00.000Z"));
    const base = {
      ledgerId: ledger.id,
      provider: "stripe" as const,
      tenantId: ledger.tenant_id,
      yardId: ledger.yard_id,
      intentId: ledger.intent_id,
      expectedProviderFeeCents: ledger.provider_fee_cents,
    };
    const missing = await service.recordFeeDifference({ ...base, actualProviderFeeCents: null });
    const [left, right] = await Promise.all([
      service.recordFeeDifference({ ...base, actualProviderFeeCents: ledger.provider_fee_cents + 1 }),
      service.recordFeeDifference({ ...base, actualProviderFeeCents: ledger.provider_fee_cents + 1 }),
    ]);
    assert.equal(left?.id, missing?.id);
    assert.equal(right?.id, missing?.id);
    reconciliationId = missing!.id;
    assert.equal(await db.billingProviderReconciliation.count({ where: { ledger_id: ledger.id } }), 1);
    const current = await db.impoundPaymentLedger.findUniqueOrThrow({ where: { id: ledger.id }, include: { parts: true } });
    assert.deepEqual({ status: current.status, amount: current.amount_cents, parts: current.parts.map((part) => [part.kind, part.amount_cents]) }, before);
  });

  test("T-TAR-06 decisão fecha uma vez, grava filha imutável e não escreve dinheiro", async () => {
    const db = await admin();
    const role = await runtimeRole();
    assert.ok(reconciliationId, "o teste T-TAR-04 prepara a pendência desta decisão");
    const row = await db.billingProviderReconciliation.findUniqueOrThrow({ where: { id: reconciliationId } });
    const service = new ProviderReconciliationService(new PrismaProviderReconciliationRepository(role.client), () => new Date("2030-03-02T00:00:00.000Z"));
    const closed = await service.decide(row.id, "50000000-0000-4000-8000-000000000001", "Conferência contábil sem efeito monetário.");
    assert.equal(closed.status, "CLOSED");
    assert.equal(await db.billingProviderReconciliationDecision.count({ where: { reconciliation_id: row.id } }), 1);
    await assert.rejects(service.decide(row.id, "50000000-0000-4000-8000-000000000001", "Segunda decisão proibida."), (error: unknown) => (error as { code?: string }).code === "reconciliation_already_closed");
    await assert.rejects(db.billingProviderReconciliationDecision.update({ where: { reconciliation_id: row.id }, data: { note: "mutação proibida" } }));
  });

  test("T-FILA-01-db Prisma lista somente a interseção de organização e estado", async () => {
    const repository = new PrismaProviderReconciliationRepository((await runtimeRole()).client);
    const service = new ProviderReconciliationService(repository);
    async function seed(status: "OPEN" | "CLOSED", tenantId?: string) {
      const ledger = await ensureLedger(tenantId);
      const opened = await service.recordFeeDifference({
        ledgerId: ledger.id, provider: "stripe", tenantId: ledger.tenantId, yardId: ledger.yardId,
        intentId: ledger.intentId, expectedProviderFeeCents: ledger.providerFeeCents, actualProviderFeeCents: null,
      });
      assert.ok(opened);
      return status === "OPEN" ? opened : service.decide(opened.id, randomUUID(), "Conferido no extrato.");
    }
    const openA = await seed("OPEN");
    const closedA = await seed("CLOSED", openA.tenantId);
    const openB = await seed("OPEN");
    const closedB = await seed("CLOSED", openB.tenantId);
    const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map(({ id }) => id).sort();

    assert.deepEqual(ids(await repository.list({ tenantId: openA.tenantId, status: "OPEN" })), [openA.id]);
    assert.deepEqual(ids(await repository.list({ tenantId: openB.tenantId, status: "CLOSED" })), [closedB.id]);
    assert.deepEqual(ids(await repository.list({ tenantId: openA.tenantId })), ids([openA, closedA]));
    assert.deepEqual(await repository.list({ tenantId: randomUUID() }), []);
    const fixtureIds = new Set(ids([openA, closedA, openB, closedB]));
    const fromFixture = (rows: Awaited<ReturnType<typeof repository.list>>) => rows.filter(({ id }) => fixtureIds.has(id));
    assert.deepEqual(ids(fromFixture(await repository.list({ status: "CLOSED" }))), ids([closedA, closedB]));
    assert.deepEqual(ids(fromFixture(await repository.list())), [...fixtureIds]);
  });
}
