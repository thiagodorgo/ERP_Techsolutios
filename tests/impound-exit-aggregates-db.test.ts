import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import type { ImpoundExitAggregateBucket, ImpoundExitAggregateQuery } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-B2-04..13 DB exigem PostgreSQL próprio.");

const MONTHS = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"] as const;
const OTHER_BY_MONTH = [11, 15, 17, 20, 19, 12] as const;
const JUDICIAL_BY_MONTH = [1, 2, 2, 2, 3, 2] as const;
const DESTINATIONS = [["AUTHORITY", 41], ["SAME_TENANT_YARD", 23], ["OTHER", 15], ["REPAIR", 9], ["THEFT_REPORT", 6]] as const;
const COURTS = [
  ["1ª Vara Cível da Comarca Exemplo", 4],
  ["2ª Vara Cível da Comarca Exemplo", 3],
  ["1ª Vara Criminal da Comarca Exemplo", 2],
  ["Vara da Fazenda Pública da Comarca Exemplo", 2],
  ["Juizado Especial Cível da Comarca Exemplo", 1],
] as const;

function repeat<T>(value: T, count: number): T[] {
  return Array.from({ length: count }, () => value);
}

function counts(rows: readonly ImpoundExitAggregateBucket[]): Record<string, number> {
  return Object.fromEntries(rows.map((row) => [row.key, row.count]));
}

test("T-B2-04..13 DB: consulta única fecha a referência 106/12, reconcilia listas e isola organização", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  try {
    const tenantA = await admin.tenant.create({ data: { name: `B2 agg A ${randomUUID()}`, slug: `b2aa-${randomUUID()}` } });
    const tenantB = await admin.tenant.create({ data: { name: `B2 agg B ${randomUUID()}`, slug: `b2ab-${randomUUID()}` } });
    const profileA = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantA.id, name: "Perfil A", scope: "PUBLIC_AGREEMENT" } });
    const profileB = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: "Perfil B", scope: "PUBLIC_AGREEMENT" } });
    const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA.id);
    const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB.id);
    const yardCentral = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA, name: "Pátio Central", address: "A" } });
    const yardNorth = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA, name: "Pátio Norte", address: "B" } });
    const yardB = await admin.yard.create({ data: { tenant_id: tenantB.id, branch_id: branchB, name: "Pátio de outra organização", address: "C" } });

    const otherDestinations = DESTINATIONS.flatMap(([destinationType, total]) => repeat(destinationType, total));
    const otherDays = [...repeat(7, 17), ...repeat(30, 30), ...repeat(60, 22), ...repeat(90, 11), ...repeat(91, 14)];
    const judicialDays = [7, 30, ...repeat(60, 2), ...repeat(90, 3), ...repeat(91, 5)];
    const judicialCourts = COURTS.flatMap(([court, total]) => repeat(court, total));
    let otherIndex = 0;
    let judicialIndex = 0;
    const records: Array<{ kind: "OTHER_DESTINATION" | "JUDICIAL"; destinationType: string; exitAt: Date; yardDays: number; courtName?: string }> = [];
    for (const [monthIndex, month] of MONTHS.entries()) {
      const monthDay = month === "2026-11" ? 10 : month === "2026-12" ? 8 : 12;
      for (let index = 0; index < OTHER_BY_MONTH[monthIndex]!; index += 1) {
        const day = month === "2026-11" && index >= 9 ? 20 : monthDay;
        records.push({
          kind: "OTHER_DESTINATION", destinationType: otherDestinations[otherIndex]!,
          exitAt: new Date(`${month}-${String(day).padStart(2, "0")}T12:00:00Z`), yardDays: otherDays[otherIndex]!,
        });
        otherIndex += 1;
      }
      for (let index = 0; index < JUDICIAL_BY_MONTH[monthIndex]!; index += 1) {
        records.push({
          kind: "JUDICIAL", destinationType: "AUTHORITY",
          exitAt: new Date(`${month}-${String(monthDay).padStart(2, "0")}T12:00:00Z`),
          yardDays: judicialDays[judicialIndex]!, courtName: judicialCourts[judicialIndex]!,
        });
        judicialIndex += 1;
      }
    }
    assert.equal(records.length, 106);

    const processRows = records.map((record, index) => ({
      id: randomUUID(), tenant_id: tenantA.id, yard_id: index < 64 ? yardCentral.id : yardNorth.id, profile_id: profileA.id,
      regime_scope: profileA.scope, regime_owner_notif_days: profileA.owner_notif_days, regime_notice_edict_day: profileA.notice_edict_day,
      regime_auction_eligible_day: profileA.auction_eligible_day, regime_auction_edict_business_days: profileA.auction_edict_business_days,
      regime_daily_model: profileA.daily_model, regime_daily_cap: profileA.daily_cap, regime_release_requirements: profileA.release_requirements,
      status: record.kind === "JUDICIAL" ? "RELEASED_BY_COURT" : "TRANSFERRED_OUT",
      entered_at: new Date(record.exitAt.getTime() - record.yardDays * 86_400_000), origin_authority: "Autoridade",
      vehicle_unidentified: true, unidentified_reason: "Veículo de teste sem identificação",
    }));
    await admin.impoundProcess.createMany({ data: processRows });
    await admin.processExit.createMany({ data: records.map((record, index) => ({
      tenant_id: tenantA.id, process_id: processRows[index]!.id, kind: record.kind,
      destination_type: record.destinationType, destination_label: record.destinationType,
      exit_at: record.exitAt, recorded_at: record.exitAt,
      ...(record.courtName ? { court_name: record.courtName, court_case_number: `000${index}`, officer_name: "Oficial", order_reference: `Ofício ${index}` } : {}),
    })) });

    const outsidePeriod = await admin.impoundProcess.create({ data: {
      tenant_id: tenantA.id, yard_id: yardCentral.id, profile_id: profileA.id,
      regime_scope: profileA.scope, regime_owner_notif_days: profileA.owner_notif_days, regime_notice_edict_day: profileA.notice_edict_day,
      regime_auction_eligible_day: profileA.auction_eligible_day, regime_auction_edict_business_days: profileA.auction_edict_business_days,
      regime_daily_model: profileA.daily_model, regime_daily_cap: profileA.daily_cap, regime_release_requirements: profileA.release_requirements,
      status: "TRANSFERRED_OUT", entered_at: new Date("2026-05-01T12:00:00Z"), origin_authority: "Autoridade",
      vehicle_unidentified: true, unidentified_reason: "Veículo de teste sem identificação",
    } });
    await admin.processExit.create({ data: {
      tenant_id: tenantA.id, process_id: outsidePeriod.id, kind: "OTHER_DESTINATION", destination_type: "OTHER",
      destination_label: "OTHER", exit_at: new Date("2026-06-15T12:00:00Z"), recorded_at: new Date("2026-06-15T12:00:00Z"),
    } });

    const foreignProcess = await admin.impoundProcess.create({ data: {
      tenant_id: tenantB.id, yard_id: yardB.id, profile_id: profileB.id,
      regime_scope: profileB.scope, regime_owner_notif_days: profileB.owner_notif_days, regime_notice_edict_day: profileB.notice_edict_day,
      regime_auction_eligible_day: profileB.auction_eligible_day, regime_auction_edict_business_days: profileB.auction_edict_business_days,
      regime_daily_model: profileB.daily_model, regime_daily_cap: profileB.daily_cap, regime_release_requirements: profileB.release_requirements,
      status: "RELEASED_BY_COURT", entered_at: new Date("2026-01-01T12:00:00Z"), origin_authority: "Autoridade",
      vehicle_unidentified: true, unidentified_reason: "Veículo de teste sem identificação",
    } });
    await admin.processExit.create({ data: {
      tenant_id: tenantB.id, process_id: foreignProcess.id, kind: "JUDICIAL", destination_type: "AUTHORITY",
      destination_label: "AUTHORITY", exit_at: new Date("2026-12-08T12:00:00Z"), recorded_at: new Date("2026-12-08T12:00:00Z"),
      court_name: "Vara B", court_case_number: "B-1", officer_name: "Oficial B", order_reference: "Ofício B",
    } });

    const repository = new RlsPrismaImpoundRepository(role.client);
    const common = {
      tenantId: tenantA.id, periodStart: new Date("2026-07-01T00:00:00Z"), periodEnd: new Date("2026-12-31T00:00:00Z"),
      asOf: new Date("2026-12-11T23:59:59Z"), allowedYardIds: [yardCentral.id, yardNorth.id],
      allowedProfileIds: [] as string[], allowedBranchIds: [] as string[],
    };
    const queueR: ImpoundExitAggregateQuery = { ...common, exitKinds: ["OTHER_DESTINATION", "JUDICIAL"] };
    const queueO: ImpoundExitAggregateQuery = { ...common, exitKinds: ["JUDICIAL"] };
    const [resultR, resultO] = await Promise.all([repository.aggregateExits(queueR), repository.aggregateExits(queueO)]);
    const list = async (exitKinds: ImpoundExitAggregateQuery["exitKinds"], extra: Record<string, unknown> = {}) => repository.listProcesses({
      tenantId: tenantA.id, statuses: ["TRANSFERRED_OUT", "RELEASED_BY_COURT"], exitKinds,
      periodField: "exit", periodStart: common.periodStart, periodEnd: common.periodEnd,
      allowedYardIds: common.allowedYardIds, allowedProfileIds: [], allowedBranchIds: [], includeListColumns: true, limit: 200, offset: 0, ...extra,
    });
    const [listR, listO] = await Promise.all([list(queueR.exitKinds), list(queueO.exitKinds)]);

    assert.equal(resultR.total, listR.total);
    assert.equal(resultR.total, 106);
    assert.equal(resultO.total, listO.total);
    assert.equal(resultO.total, 12);
    assert.deepEqual(resultR.monthlySeries.map((row) => [row.otherDestinations, row.judicial]), OTHER_BY_MONTH.map((other, index) => [other, JUDICIAL_BY_MONTH[index]]));
    assert.deepEqual(resultO.monthlySeries.map((row) => row.judicial), [...JUDICIAL_BY_MONTH]);
    assert.deepEqual(counts(resultR.byDestination), { AUTHORITY: 41, SAME_TENANT_YARD: 23, OTHER: 15, JUDICIAL: 12, REPAIR: 9, THEFT_REPORT: 6 });
    assert.deepEqual(counts(resultR.byYardDays), { "0_7": 18, "8_30": 31, "31_60": 24, "61_90": 14, over_90: 19 });
    assert.deepEqual(counts(resultO.byYardDays), { "0_30": 2, "31_60": 2, "61_90": 3, over_90: 5 });
    assert.deepEqual(counts(resultO.byCourt), Object.fromEntries(COURTS));
    assert.deepEqual(resultR.byCourt, []);
    assert.deepEqual(Object.fromEntries(resultR.byYard.map((row) => [row.label, row.count])), { "Pátio Central": 64, "Pátio Norte": 42 });
    assert.deepEqual(resultR.trend, { current: 14, previous: 12, delta: 2, direction: "up" });
    assert.deepEqual(resultO.trend, { current: 2, previous: 3, delta: -1, direction: "down" });
    assert.equal(resultO.byCourt.some((row) => row.key === "Vara B"), false);

    for (const [key, expected] of Object.entries(counts(resultR.byDestination))) {
      const derived = key === "JUDICIAL" ? await list(["JUDICIAL"]) : await list(["OTHER_DESTINATION"], { destinationType: key });
      assert.equal(derived.total, expected, `destino ${key} reconcilia com a lista`);
    }
    for (const [key, expected] of Object.entries(counts(resultR.byYardDays))) {
      const [min, max] = key === "over_90" ? [91, undefined] : key.split("_").map(Number);
      const derived = await list(queueR.exitKinds, { yardDaysMin: min, ...(max === undefined ? {} : { yardDaysMax: max }) });
      assert.equal(derived.total, expected, `faixa ${key} reconcilia com a lista`);
    }
    const centralOnly = await repository.aggregateExits({ ...queueR, allowedYardIds: [yardCentral.id] });
    assert.equal(centralOnly.total, 64);
    assert.equal((await list(queueR.exitKinds, { allowedYardIds: [yardCentral.id] })).total, 64);
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
