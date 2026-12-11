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
