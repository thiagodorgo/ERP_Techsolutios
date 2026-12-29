import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { installFinalErrorHandler } from "../src/infra/http/final-error-handler.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { createPrismaAuctionPorts } from "../src/modules/auction/auction-prisma.repository.js";
import { PrismaRemovalUnitRunner, RlsPrismaChargeRepository } from "../src/modules/charging/charge-prisma.repository.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { ChargeService } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { registerLegacyCheckInTx } from "../src/modules/release/legacy-billed-period-check-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const url = process.env.DATABASE_URL;
const enteredAt = new Date("2026-06-01T12:00:00Z");
const checkedAt = new Date("2026-06-04T12:00:00Z");
const through = new Date("2026-06-03T00:00:00Z");

test("T-P13: remoção de veículo do antigo só pela conferência, pelas duas rotas HTTP", {
  skip: url ? false : "backend-postgres fornece DATABASE_URL",
}, async (t) => {
  assert.ok(url);
  const admin = createPrismaClient(url);
  t.after(() => admin.$disconnect());
  const role = await createEphemeralRole(admin, url);
  const globalPrisma = globalThis as { prisma?: PrismaClient };
  const previousPrisma = globalPrisma.prisma;
  globalPrisma.prisma = role.client;
  let server: Server | undefined;
  try {
    const tag = randomUUID();
    const tenant = await admin.tenant.create({ data: { name: "Conferência de remoção", slug: `p5-${tag}`, modules: ["patios"] } });
    const tenantId = tenant.id;
    const permissions = ["charging:create", "charging:read", "screen:impound_charges"] as const;
    const permissionRows = await Promise.all(permissions.map((key) => ensurePermission(admin, key)));
    const seeded = await withTenantRls(admin, tenantId, async (tx) => {
      const user = await tx.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `p5-${tag}@example.com` } });
      const manager = await tx.role.create({ data: { tenant_id: tenantId, key: "manager", name: "Gestão", scope: "tenant" } });
      await tx.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: manager.id } });
      for (const permission of permissionRows) {
        await tx.rolePermission.create({ data: { role_id: manager.id, permission_id: permission.id } });
      }
      await tx.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
      } });
      const profile = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: "Perfil", scope: "PUBLIC_AGREEMENT", release_requirements: [],
      } });
      const catalog = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Guincho", custody_profile_id: profile.id } });
      const table = await tx.priceTable.create({ data: { tenant_id: tenantId, name: "Tabela", currency: "BRL", status: "published", is_active: true } });
      const tariff = await tx.tariff.create({ data: {
        tenant_id: tenantId, service_catalog_id: catalog.id, price_table_id: table.id,
        origin: "test", unit_price: "40.00", currency: "BRL", billing_mode: "UNIT", status: "active", is_active: true,
      } });
      const batch = await tx.legacyImportBatch.create({ data: {
        tenant_id: tenantId, source_snapshot: "p5", extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
      } });
      return { user, profile, catalog, tariff, batch };
    });
    const actor: ChargeActorContext = {
      tenantId, userId: seeded.user.id, roles: ["manager"], permissions,
    };
    const repo = new RlsPrismaChargeRepository(role.client);
    const runner = new PrismaRemovalUnitRunner(role.client);
    const service = new ChargeService(
      repo,
      async () => ({
        id: seeded.tariff.id, tenantId, priceTableId: seeded.tariff.price_table_id, serviceCatalogId: seeded.catalog.id,
        unitPrice: 40, currency: "BRL", billingMode: "UNIT", origin: "test", status: "active", isActive: true,
        createdAt: seeded.tariff.created_at, updatedAt: seeded.tariff.updated_at,
      }),
      async () => ({ freeAllowance: null, quantityCap: null }),
      undefined, undefined, undefined, async () => runner,
      async (_actor, processId) => withTenantRls(role.client, tenantId, (tx) =>
        tx.impoundProcess.findUniqueOrThrow({ where: { tenant_id_id: { tenant_id: tenantId, id: processId } } })),
    );
    const app = express();
    const token = await signAccessToken({ user_id: seeded.user.id, tenant_id: tenantId, email: seeded.user.email, roles: actor.roles });
    app.use(express.json(), attachAuthenticatedActor(), createChargeRouter(async () => service));
    installFinalErrorHandler(app, { error: () => undefined });
    const listening = app.listen(0, "127.0.0.1");
    server = listening;
    await new Promise<void>((resolve) => listening.once("listening", resolve));
    const base = `http://127.0.0.1:${(listening.address() as AddressInfo).port}/impound-processes`;

    async function seed(origin: "common" | "mapped" | "promoted") {
      return withTenantRls(admin, tenantId, async (tx) => {
        const sourceKey = randomUUID();
        const process = await tx.impoundProcess.create({ data: {
          tenant_id: tenantId, profile_id: seeded.profile.id, origin_authority: "Autoridade",
          vehicle_plate: sourceKey.slice(0, 7).toUpperCase(), vehicle_brand: "Marca", vehicle_model: "Modelo",
          status: "ACTIVE_CUSTODY", entered_at: enteredAt, regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10,
          regime_notice_edict_day: 30, regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15,
          regime_daily_model: "ROLLING_24H", regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
        } });
        if (origin === "mapped") {
          await tx.legacyRecordMap.create({ data: {
            tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos",
            source_key: sourceKey, source_key_normalized: sourceKey, target_model: "ImpoundProcess", target_id: process.id,
            relation_type: "1:1", import_batch_id: seeded.batch.id,
          } });
        }
        if (origin === "promoted") {
          const record = await tx.historicalRecord.create({ data: {
            tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", source_key: sourceKey,
            record_class: "work", period_state: "historical", payload: {}, payload_schema_version: "veiculos@1", import_batch_id: seeded.batch.id,
          } });
          await tx.historicalLink.create({ data: {
            tenant_id: tenantId, historical_record_id: record.id, target_entity_type: "impound_process", target_entity_id: process.id,
            relation: "promoted_to_work", match_confidence: "exact", import_batch_id: seeded.batch.id,
          } });
        }
        return process.id;
      });
    }

    async function post(processId: string, direct: boolean, action = randomUUID(), kind: "REMOVAL" | "ADDITIONAL" = "REMOVAL") {
      const response = await fetch(`${base}/${processId}/charges${direct ? "/removal" : ""}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(direct ? { client_action_id: action } : { client_action_id: action, kind, serviceCatalogId: seeded.catalog.id }),
      });
      const body = await response.json() as { error?: { reason: string }; data?: { id: string } };
      return { status: response.status, body };
    }

    const ledger = (processId: string) => repo.listCharges({ tenantId, processId });
    const check = (processId: string, status: "confirmed" | "divergent", date: Date | null) =>
      withTenantRls(admin, tenantId, (tx) => tx.legacyBilledPeriodCheck.create({ data: {
        tenant_id: tenantId, impound_process_id: processId, status, legacy_billed_through: date,
        checked_by: actor.userId, checked_at: checkedAt, other_charges: status === "confirmed" ? "none" : null,
      } }));

    const settled = await seed("mapped");
    await check(settled, "confirmed", through);
    const missing = await seed("mapped");
    const divergent = await seed("mapped");
    await check(divergent, "confirmed", through);
    await check(divergent, "divergent", null);
    const contradictory = await seed("mapped");
    await check(contradictory, "confirmed", null);
    const promoted = await seed("promoted");
    const posted = await seed("mapped");
    await withTenantRls(role.client, tenantId, (tx) => registerLegacyCheckInTx(tx, {
      tenantId, processId: posted, actor, now: checkedAt, status: "confirmed",
      legacyBilledThrough: null, expectedCheckId: null, note: null, prepaid: false,
      otherCharges: {
        answer: "posted", newItems: [{ serviceCatalogId: seeded.catalog.id, quantity: "1.00", seenUnitPriceCents: 4000 }], existingChargeIds: [],
      },
    }));
    assert.deepEqual((await ledger(posted)).map((line) => line.kind), ["REMOVAL"]);

    await t.test("T-P14: porta do leilão reconhece remoção paga no antigo sem lançar débito", async () => {
      const ports = await createPrismaAuctionPorts();
      const common = await seed("common");
      for (const [processId, expected] of [
        [settled, true], [posted, true], [missing, false], [divergent, false],
        [contradictory, false], [promoted, false], [common, false],
      ] as const) {
        const before = await ledger(processId);
        assert.equal(await ports.removalPosted(tenantId, processId), expected, processId);
        assert.deepEqual(await ledger(processId), before);
      }
      assert.deepEqual(await ledger(settled), []);
    });

    await t.test("T-Y5-L14: a guia devolve o estado canônico sem alterar o ledger", async () => {
      const common = await seed("common");
      for (const [processId, expected] of [
        [settled, "settled_in_legacy"],
        [missing, "unconfirmed"],
        [divergent, "unconfirmed"],
        [contradictory, "needs_correction"],
        [promoted, "unconfirmed"],
        [posted, "already_charged"],
        [common, "not_applicable"],
      ] as const) {
        const before = await ledger(processId);
        const response = await fetch(`${base}/${processId}/charges/statement`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const body = await response.json();
        assert.equal(response.status, 200, JSON.stringify(body));
        assert.equal(body.legacyRemovalState, expected);
        assert.deepEqual(await ledger(processId), before);
      }
    });

    for (const direct of [true, false]) {
      const door = direct ? "direta" : "com item";
      for (const [processId, reason] of [
        [settled, "legacy_removal_settled_in_legacy"],
        [missing, "legacy_billed_period_unconfirmed"],
        [divergent, "legacy_billed_period_unconfirmed"],
        [contradictory, "legacy_removal_needs_check_correction"],
        [promoted, "legacy_billed_period_unconfirmed"],
        [posted, "removal_already_charged"],
      ] as const) {
        await t.test(`${door}: ${reason}`, async () => {
          const before = await ledger(processId);
          const response = await post(processId, direct);
          assert.deepEqual([response.status, response.body.error?.reason], [409, reason]);
          assert.deepEqual(await ledger(processId), before);
        });
      }
      await t.test(`${door}: veículo comum lança só uma vez`, async () => {
        const common = await seed("common");
        const action = randomUUID();
        const first = await post(common, direct, action);
        assert.equal(first.status, 201, JSON.stringify(first.body));
        const replay = await post(common, direct, action);
        assert.equal(replay.status, direct ? 201 : 200, JSON.stringify(replay.body));
        assert.equal(replay.body.data?.id, first.body.data?.id);
        assert.deepEqual((await ledger(common)).map((line) => line.id), [first.body.data?.id]);
      });
    }

    await t.test("pendência da conferência não impede lançamento adicional com item", async () => {
      const response = await post(missing, false, randomUUID(), "ADDITIONAL");
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.deepEqual((await ledger(missing)).map((line) => line.kind), ["ADDITIONAL"]);
    });
  } finally {
    try {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    } finally {
      globalPrisma.prisma = previousPrisma;
      await role.drop();
    }
  }
});
