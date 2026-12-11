import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import type { RegisterEntryCompositionInput } from "../src/modules/charging/charge.types.js";
import {
  createEphemeralRole,
  type EphemeralRole,
} from "./helpers/auth-identity-fixture.js";

const adminUrl = process.env.DATABASE_URL;

if (!adminUrl) {
  test("charging-entry-idempotency-db requires DATABASE_URL", {
    skip: "PostgreSQL fixture required",
  });
} else {
  let admin: PrismaClient;
  let role: EphemeralRole;
  let repository: RlsPrismaChargeRepository;

  before(async () => {
    admin = new PrismaClient({ adapter: createPgAdapter(adminUrl) });
    role = await createEphemeralRole(admin, adminUrl);
    repository = new RlsPrismaChargeRepository(role.client);
  });
  after(async () => {
    await role.drop();
    await admin.$disconnect();
  });

  test("charging-entry-idempotency-db — replay idêntico", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    const first = await repository.registerEntryComposition(input);
    const replay = await repository.registerEntryComposition(input);
    assert.equal(first.idempotentReplay, false);
    assert.equal(replay.idempotentReplay, true);
    assert.deepEqual(replay.receipt.chargeIds, first.receipt.chargeIds);
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });
  });

  test("charging-entry-idempotency-db — hash/processo divergente", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    await repository.registerEntryComposition(input);
    await assert.rejects(
      repository.registerEntryComposition({
        ...input,
        requestHash: "b".repeat(64),
      }),
      (error: any) => error.reason === "idempotency_key_reused",
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });
  });

  test("charging-entry-idempotency-db — outro ator mesmo clientActionId", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    await repository.registerEntryComposition(input);
    const actor = await insertUser(fixture.tenantId);
    await assert.rejects(
      repository.registerEntryComposition({ ...input, actorUserId: actor }),
      (error: any) => error.reason === "entry_composition_already_registered",
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });
  });

  test("charging-entry-idempotency-db — corridas com barreira", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    const results = await Promise.all([
      repository.registerEntryComposition(input),
      repository.registerEntryComposition(input),
    ]);
    assert.deepEqual(results.map((result) => result.idempotentReplay).sort(), [
      false,
      true,
    ]);
    assert.deepEqual(await counts(fixture.processId), {
      charges: 1,
      receipts: 1,
      events: 1,
    });

    // 201/409 (a): mesma chave (ator + clientActionId) em DOIS processos. A trava é por processo, então os dois
    // passam da busca do recibo; a barreira (o ator travado pelo admin) segura os dois DEPOIS da busca e só a PK
    // decide. O perdedor recebe 409 idempotency_key_reused (nunca 500) e não deixa encargo, evento nem recibo.
    const first = await seedProcess(fixture);
    const other = await seedProcess(fixture);
    const sameKey = draft({ ...fixture, processId: first });
    const onOther: RegisterEntryCompositionInput = {
      ...sameKey,
      processId: other,
      charges: sameKey.charges.map((charge) => ({ ...charge, processId: other })),
    };
    const settled = await withActorBarrier(fixture.actorUserId, 2, () => [
      repository.registerEntryComposition(sameKey),
      repository.registerEntryComposition(onOther),
    ]);
    assert.deepEqual(settled.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    const lost = settled.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(lost.reason?.reason, "idempotency_key_reused");
    assert.equal(lost.reason?.statusCode, 409);
    const [a, b] = [await counts(sameKey.processId), await counts(other)];
    assert.deepEqual(
      [a, b].map((row) => `${row.charges}/${row.receipts}/${row.events}`).sort(),
      ["0/0/0", "1/1/1"],
    );

    // 201/409 (b): dois atores no MESMO processo — a trava do processo serializa; o segundo vê o recibo.
    const third = await seedProcess(fixture);
    const secondActor = await insertUser(fixture.tenantId);
    const byFirstActor = draft({ ...fixture, processId: third });
    const bySecondActor = draft({ ...fixture, processId: third, actorUserId: secondActor });
    const pair = await Promise.allSettled([
      repository.registerEntryComposition(byFirstActor),
      repository.registerEntryComposition(bySecondActor),
    ]);
    assert.deepEqual(pair.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    const loser = pair.find((result) => result.status === "rejected") as PromiseRejectedResult;
    assert.equal(loser.reason?.reason, "entry_composition_already_registered");
    assert.deepEqual(await counts(third), { charges: 1, receipts: 1, events: 1 });
  });

  test("charging-entry-idempotency-db — atomicidade pela rota", async () => {
    const fixture = await seed();
    const input = draft(fixture);
    const duplicateRemoval = { ...input.charges[0]!, kind: "REMOVAL" as const };
    await assert.rejects(
      repository.registerEntryComposition({
        ...input,
        charges: [input.charges[0]!, duplicateRemoval],
      }),
      (error: any) => error.reason === "removal_already_charged",
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 0,
      receipts: 0,
      events: 0,
    });

    // Revalidação R-4 SOB a trava: a tarifa virou DISTANCE com franquia 10 depois que o serviço montou o
    // rascunho (UNIT, 1). Os termos relidos na transação recusam (1 < 10) e nada é gravado.
    await admin.tariff.update({ where: { id: fixture.tariffId }, data: { billing_mode: "DISTANCE" } });
    await admin.serviceCatalog.update({ where: { id: fixture.serviceCatalogId }, data: { free_allowance: "10" } });
    await assert.rejects(
      repository.registerEntryComposition(draft(fixture)),
      (error: any) => error.reason === "quantity_below_allowance" && error.statusCode === 422,
    );
    assert.deepEqual(await counts(fixture.processId), {
      charges: 0,
      receipts: 0,
      events: 0,
    });
  });

  async function seed() {
    const slug = `m0303c-${randomUUID()}`;
    const tenant = await admin.tenant.create({ data: { name: slug, slug } });
    const actor = await insertUser(tenant.id);
    const profile = await admin.jurisdictionProfile.create({
      data: {
        tenant_id: tenant.id,
        name: "Perfil",
        scope: "PUBLIC_AGREEMENT",
        release_requirements: [],
      },
    });
    const catalog = await admin.serviceCatalog.create({
      data: { tenant_id: tenant.id, name: "Entrada", status: "active" },
    });
    const priceTable = await admin.priceTable.create({
      data: { tenant_id: tenant.id, name: "Tabela", status: "published" },
    });
    const tariff = await admin.tariff.create({
      data: {
        tenant_id: tenant.id,
        price_table_id: priceTable.id,
        service_catalog_id: catalog.id,
        name: "Tarifa",
        unit_price: "10.00",
        currency: "BRL",
        origin: "test",
        status: "active",
        billing_mode: "UNIT",
      },
    });
    const process = await admin.impoundProcess.create({
      data: {
        tenant_id: tenant.id,
        profile_id: profile.id,
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria",
        origin_authority: "Autoridade",
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
      },
    });
    return {
      tenantId: tenant.id,
      actorUserId: actor,
      processId: process.id,
      serviceCatalogId: catalog.id,
      tariffId: tariff.id,
    };
  }

  async function seedProcess(fixture: { tenantId: string; processId: string }): Promise<string> {
    const base = await admin.impoundProcess.findUniqueOrThrow({ where: { id: fixture.processId } });
    const created = await admin.impoundProcess.create({
      data: {
        tenant_id: fixture.tenantId,
        profile_id: base.profile_id,
        vehicle_unidentified: true,
        unidentified_reason: "Aguardando vistoria",
        origin_authority: "Autoridade",
        regime_scope: "PUBLIC_AGREEMENT",
        regime_owner_notif_days: 10,
        regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60,
        regime_auction_edict_business_days: 15,
        regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS",
        regime_release_requirements: [],
      },
    });
    return created.id;
  }

  // Barreira determinística: o admin trava a linha do ator (FOR UPDATE); a FK dos inserts que citam o ator
  // (evento de custódia, recibo) espera por ela. Só soltamos quando `waiters` sessões do papel efêmero estão
  // em espera de trava (pg_stat_activity), ou seja, todas já passaram da busca do recibo.
  async function withActorBarrier<T>(
    actorUserId: string,
    waiters: number,
    start: () => Promise<T>[],
  ): Promise<PromiseSettledResult<T>[]> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockHeld = new Promise<void>((resolve) => { locked = resolve; });
    const holder = admin.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${actorUserId}::uuid FOR UPDATE`;
      locked();
      await released;
    }, { timeout: 60_000, maxWait: 10_000 });
    await lockHeld;
    const racers = Promise.allSettled(start());
    try {
      const deadline = Date.now() + 4_000; // abaixo do timeout de 5 s da transação interativa
      for (;;) {
        const [row] = await admin.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE usename = ${role.roleName} AND wait_event_type = 'Lock'
        `;
        if ((row?.n ?? 0) >= waiters) break;
        if (Date.now() > deadline) {
          const sessions = await admin.$queryRaw<Array<Record<string, unknown>>>`
            SELECT state, wait_event_type, wait_event, left(query, 80) AS query FROM pg_stat_activity
            WHERE usename = ${role.roleName}
          `;
          release();
          await holder;
          const outcome = (await racers).map((r) => r.status === "fulfilled" ? "ok" : String((r.reason as Error)?.message ?? r.reason));
          throw new Error(`barreira: ${row?.n ?? 0}/${waiters} sessões em espera ${JSON.stringify(sessions)} ${JSON.stringify(outcome)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    } finally {
      release();
      await holder;
    }
    return racers;
  }

  async function insertUser(tenantId: string): Promise<string> {
    return (
      await admin.user.create({
        data: {
          tenant_id: tenantId,
          name: "Operador",
          email: `${randomUUID()}@example.test`,
        },
      })
    ).id;
  }

  function draft(fixture: {
    tenantId: string;
    actorUserId: string;
    processId: string;
    serviceCatalogId: string;
    tariffId: string;
  }): RegisterEntryCompositionInput {
    return {
      ...fixture,
      clientActionId: randomUUID(),
      requestHash: "a".repeat(64),
      charges: [
        {
          tenantId: fixture.tenantId,
          processId: fixture.processId,
          kind: "REMOVAL",
          serviceCatalogId: fixture.serviceCatalogId,
          tariffId: fixture.tariffId,
          billingMode: "UNIT",
          informedQuantity: "1.00",
          franchise: null,
          itemCap: null,
          unitAmount: "10.00",
          currency: "BRL",
          actorId: fixture.actorUserId,
          occurredAt: new Date(),
        },
      ],
    };
  }

  async function counts(processId: string) {
    const [row] = await admin.$queryRaw<
      Array<{ charges: number; receipts: number; events: number }>
    >`
      SELECT
        (SELECT count(*)::int FROM process_charges WHERE process_id = ${processId}::uuid) charges,
        (SELECT count(*)::int FROM charge_entry_receipts WHERE process_id = ${processId}::uuid) receipts,
        (SELECT count(*)::int FROM custody_events WHERE process_id = ${processId}::uuid AND type = 'CHARGE_ACCRUAL') events
    `;
    return row!;
  }
}
