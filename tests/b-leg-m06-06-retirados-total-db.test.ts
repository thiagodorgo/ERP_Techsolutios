import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma } from "@prisma/client";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

const databaseUrl = process.env.DATABASE_URL;

test("T-ADB05 (PostgreSQL) — venda efetiva e soma Decimal no recorte completo", {
  skip: databaseUrl ? false : "DATABASE_URL do PostgreSQL de teste é necessária.",
}, async () => {
  const { createPrismaClient } = await import("../src/database/pg-connection.js");
  const { setTenantRlsContext } = await import("../src/database/rls.js");
  const { PrismaAuctionPickupReportRepository } = await import("../src/modules/auction/auction-pickup-report.repository.js");
  const { AuctionPickupReportService } = await import("../src/modules/auction/auction-pickup-report.service.js");

  const client = createPrismaClient(databaseUrl!);
  const maxSale = "9999999999.99";
  const date = new Date("2026-07-15T15:00:00Z");

  try {
    const { id: tenantId } = await client.tenant.create({
      data: { name: "Total de retiradas de teste", slug: `total-retiradas-${randomUUID()}` },
    });
    const { userId, yardId } = await client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      return seed(tx, tenantId);
    }, { timeout: 60_000 });
    const report = new AuctionPickupReportService(
      new PrismaAuctionPickupReportRepository(client),
      { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yardId }]; } },
    );
    const reader: AuthenticatedActor = {
      tenantId, userId, roles: ["legacy_yard_supervisor"], explicitPermissions: true,
      permissions: ["impound:read", "screen:patios.auctions"],
    };
    const moneyReader: AuthenticatedActor = { ...reader, permissions: [...reader.permissions, "reports:money:read"] };
    const first = await report.list(moneyReader, { limit: "1", sort: "plate", order: "asc" });
    const afterEnd = await report.list(moneyReader, { limit: "1", offset: "1001" });
    assert.deepEqual(
      [first.total, first.items[0]?.plate, first.items[0]?.sold_amount, first.total_sold_amount],
      [1001, "AAAA000", maxSale, "9999999999990.00"],
    );
    assert.deepEqual([afterEnd.total, afterEnd.items, afterEnd.total_sold_amount], [1001, [], "9999999999990.00"]);

    const filtered = await report.list(moneyReader, { plate: "AAAA000" });
    assert.deepEqual([filtered.total, filtered.items[0]?.sold_amount, filtered.total_sold_amount], [1, maxSale, maxSale]);

    const missing = await report.list(moneyReader, { plate: "ZZZ9Z99" });
    assert.deepEqual([missing.total, missing.items[0]?.sold_amount, missing.total_sold_amount], [1, null, null]);

    const empty = await report.list(moneyReader, { plate: "XXX9X99" });
    assert.deepEqual([empty.total, empty.items, empty.total_sold_amount], [0, [], "0.00"]);

    const restricted = await report.list(reader, { limit: "1", sort: "plate", order: "asc" });
    assert.deepEqual(
      [restricted.total, restricted.items[0]?.sold_amount, restricted.total_sold_amount, restricted.money_restricted],
      [1001, null, null, true],
    );
  } finally {
    await client.$disconnect();
  }

  async function seed(tx: Prisma.TransactionClient, tenantId: string) {
    const tenant = { tenant_id: tenantId };
    const user = await tx.user.create({
      data: { ...tenant, name: "Consulta", email: `${randomUUID()}@example.invalid`, status: "active" },
    });
    const yard = await tx.yard.create({
      data: { ...tenant, name: "Pátio A", address: "Rua A", timezone: "America/Sao_Paulo" },
    });
    const [{ id: profileId }] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
      VALUES (${tenantId}::uuid, 'Autoridade A', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb)
      RETURNING id`;
    const party = await tx.party.create({ data: {
      ...tenant, kind: "PERSON", display_name: "Pessoa sintética", document_type: "NONE",
      identity_confidence: "CONFIRMED", is_active: true,
    } });

    const sales = Array.from({ length: 1001 }, (_, index) => ({
      ...tenant,
      process_id: randomUUID(),
      plate: index === 1000 ? "ZZZ9Z99" : "AAAA" + String(index).padStart(3, "0"),
      amount: index === 1000 ? null : maxSale,
      roleId: randomUUID(),
      authorizationId: randomUUID(),
      exitId: randomUUID(),
    }));

    // Os campos de regime são congelados na inserção pelo gatilho do perfil.
    await tx.$executeRaw`
      INSERT INTO impound_processes
        (id, tenant_id, profile_id, yard_id, origin_authority, vehicle_plate, status, entered_at)
      SELECT seed.id, ${tenantId}::uuid, ${profileId}::uuid, ${yard.id}::uuid, 'Autoridade',
             seed.plate, 'TRANSFERRED_OUT', ${date}
      FROM unnest(${sales.map((sale) => sale.process_id)}::uuid[], ${sales.map((sale) => sale.plate)}::text[]) AS seed(id, plate)`;

    await tx.auctionAttempt.createMany({ data: sales.map(({ process_id, amount }) => ({
      ...tenant, process_id, round_number: 1, outcome: "SOLD", sold_amount: amount,
    })) });
    const superseded = { ...tenant, process_id: sales[0]!.process_id };
    await tx.auctionAttempt.createMany({ data: [
      { ...superseded, round_number: 2, outcome: "SOLD", sold_amount: "500.01" },
      { ...superseded, round_number: 3, outcome: "NO_PAYMENT", defaulted_sale_round: 2 },
    ] });
    await tx.processPartyRole.createMany({ data: sales.map(({ process_id, roleId }) => ({
      ...tenant, id: roleId, process_id, party_id: party.id, role: "AUCTION_WINNER", snapshot: {}, source: "MANUAL",
    })) });
    await tx.auctionPickupAuthorization.createMany({ data: sales.map(({ process_id, roleId, authorizationId }) => ({
      ...tenant, id: authorizationId, process_id, sold_round: 1, winner_party_id: party.id, winner_role_id: roleId,
      collector_party_id: party.id, collector_role_id: roleId, party_snapshot: {}, transport_snapshot: { modality: "DRIVEN" },
      restriction_alerts_snapshot: [], authorized_by: user.id, authorized_at: date, term_template_version: "auction-pickup-v1",
    })) });
    await tx.processExit.createMany({ data: sales.map(({ process_id, exitId }) => ({
      ...tenant, id: exitId, process_id, kind: "AUCTION_PICKUP", destination_type: "AUCTION_WINNER",
      destination_label: "Arrematante", exit_at: date, recorded_at: date, created_by: user.id,
    })) });
    await tx.auctionPickup.createMany({ data: sales.map(({ process_id, authorizationId, exitId }) => ({
      ...tenant, process_id, authorization_id: authorizationId, process_exit_id: exitId, picked_up_by_party_id: party.id,
      picked_up_at: date, recorded_by: user.id, term_template_version: "auction-pickup-v1",
    })) });
    return { userId: user.id, yardId: yard.id };
  }
});
