import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-B2-04..13 DB exigem PostgreSQL próprio.");

test("T-B2-04..13 DB: consulta única reconcilia série/destino/faixa/vara/pátio/tendência e isola organização", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  try {
    const tenantA = await admin.tenant.create({ data: { name: `B2 agg A ${randomUUID()}`, slug: `b2aa-${randomUUID()}` } });
    const tenantB = await admin.tenant.create({ data: { name: `B2 agg B ${randomUUID()}`, slug: `b2ab-${randomUUID()}` } });
    const profileA = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantA.id, name: "Perfil A", scope: "PUBLIC_AGREEMENT" } });
    const profileB = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: "Perfil B", scope: "PUBLIC_AGREEMENT" } });
    const yardA = await admin.yard.create({ data: { tenant_id: tenantA.id, name: "Pátio Alfa", address: "A" } });
    const yardB = await admin.yard.create({ data: { tenant_id: tenantB.id, name: "Pátio Beta", address: "B" } });
    const seed = async (tenantId: string, profile: typeof profileA, yardId: string, at: string, days: number, kind: "OTHER_DESTINATION" | "JUDICIAL", destinationType: string, courtName?: string) => {
      const exitAt = new Date(at);
      const process = await admin.impoundProcess.create({ data: {
        tenant_id: tenantId, yard_id: yardId, profile_id: profile.id,
        regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
        regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
        status: kind === "JUDICIAL" ? "RELEASED_BY_COURT" : "TRANSFERRED_OUT", entered_at: new Date(exitAt.getTime() - days * 86_400_000),
        origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Veículo de teste sem identificação",
      } });
      await admin.processExit.create({ data: {
        tenant_id: tenantId, process_id: process.id, kind, destination_type: destinationType, destination_label: destinationType,
        exit_at: exitAt, recorded_at: exitAt, ...(courtName ? { court_name: courtName, court_case_number: randomUUID(), officer_name: "Oficial", order_reference: "Ofício" } : {}),
      } });
      return process;
    };
    await seed(tenantA.id, profileA, yardA.id, "2026-11-10T12:00:00Z", 90, "OTHER_DESTINATION", "OTHER");
    await seed(tenantA.id, profileA, yardA.id, "2026-12-05T12:00:00Z", 91, "OTHER_DESTINATION", "REPAIR");
    await seed(tenantA.id, profileA, yardA.id, "2026-12-08T12:00:00Z", 12, "JUDICIAL", "AUTHORITY", "1ª Vara");
    await seed(tenantB.id, profileB, yardB.id, "2026-12-08T12:00:00Z", 12, "JUDICIAL", "AUTHORITY", "Vara B");

    const repository = new RlsPrismaImpoundRepository(role.client);
    const input = {
      tenantId: tenantA.id, exitKinds: ["OTHER_DESTINATION", "JUDICIAL"] as const,
      periodStart: new Date("2026-07-01T00:00:00Z"), periodEnd: new Date("2026-12-31T00:00:00Z"), asOf: new Date("2026-12-14T23:59:59Z"),
      allowedYardIds: [yardA.id], allowedProfileIds: [] as string[], allowedBranchIds: [] as string[],
    };
    const result = await repository.aggregateExits(input);
    const list = await repository.listProcesses({
      tenantId: tenantA.id, statuses: ["TRANSFERRED_OUT", "RELEASED_BY_COURT"], exitKinds: input.exitKinds,
      periodField: "exit", periodStart: input.periodStart, periodEnd: input.periodEnd,
      allowedYardIds: [yardA.id], allowedProfileIds: [], allowedBranchIds: [], includeListColumns: true, limit: 100, offset: 0,
    });
    assert.equal(result.total, list.total);
    assert.equal(result.total, 3);
    assert.equal(result.byDestination.reduce((sum, row) => sum + row.count, 0), 3);
    assert.equal(result.byYardDays.find((row) => row.key === "61_90")?.count, 1);
    assert.equal(result.byYardDays.find((row) => row.key === "over_90")?.count, 1);
    assert.equal(result.byCourt.find((row) => row.key === "1ª Vara")?.count, 1);
    assert.equal(result.byYard.find((row) => row.key === yardA.id)?.count, 3);
    assert.equal(result.monthlySeries.find((row) => row.month === "2026-12")?.judicial, 1);
    assert.deepEqual(result.trend, { current: 2, previous: 1, delta: 1, direction: "up" });
    assert.equal(result.byCourt.some((row) => row.key === "Vara B"), false);
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
