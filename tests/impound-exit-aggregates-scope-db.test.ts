import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import type { ImpoundExitAggregateQuery } from "../src/modules/impound/impound.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "G-1 exige PostgreSQL próprio.");

async function seedExits(
  admin: ReturnType<typeof createPrismaClient>,
  tenantId: string,
  yardId: string,
  branchId: string,
  count: number,
  kind: "OTHER_DESTINATION" | "JUDICIAL",
): Promise<void> {
  const profile = await admin.jurisdictionProfile.create({
    data: { tenant_id: tenantId, name: `Perfil ${randomUUID()}`, scope: "PUBLIC_AGREEMENT" },
  });
  for (let index = 0; index < count; index += 1) {
    const process = await admin.impoundProcess.create({
      data: {
        tenant_id: tenantId,
        yard_id: yardId,
        profile_id: profile.id,
        branch_id: branchId,
        regime_scope: profile.scope,
        regime_owner_notif_days: profile.owner_notif_days,
        regime_notice_edict_day: profile.notice_edict_day,
        regime_auction_eligible_day: profile.auction_eligible_day,
        regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model,
        regime_daily_cap: profile.daily_cap,
        regime_release_requirements: profile.release_requirements,
        status: kind === "JUDICIAL" ? "RELEASED_BY_COURT" : "TRANSFERRED_OUT",
        entered_at: new Date("2026-11-01T12:00:00Z"),
        origin_authority: "Autoridade",
        vehicle_unidentified: true,
        unidentified_reason: "teste",
      },
    });
    await admin.processExit.create({
      data: {
        tenant_id: tenantId,
        process_id: process.id,
        kind,
        destination_type: "AUTHORITY",
        destination_label: "Órgão público",
        exit_at: new Date("2026-12-05T12:00:00Z"),
        recorded_at: new Date("2026-12-05T12:00:00Z"),
        ...(kind === "JUDICIAL"
          ? { court_name: "Vara A", court_case_number: "X", officer_name: "Oficial", order_reference: "R" }
          : {}),
      },
    });
  }
}

test("G-1: agregado recorta pela filial do pátio, como a lista", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  try {
    const tenant = await admin.tenant.create({ data: { name: `G-1 ${randomUUID()}`, slug: `g1-${randomUUID()}` } });
    const allowedBranch = await admin.branch.create({ data: { tenant_id: tenant.id, name: "Filial 1", code: `F1${Date.now()}` } });
    const outsideBranch = await admin.branch.create({ data: { tenant_id: tenant.id, name: "Filial 2", code: `F2${Date.now()}` } });
    const allowedYard = await admin.yard.create({ data: { tenant_id: tenant.id, name: "Pátio A1", address: "A", branch_id: allowedBranch.id } });
    const outsideYard = await admin.yard.create({ data: { tenant_id: tenant.id, name: "Pátio A2 (fora do recorte)", address: "B", branch_id: outsideBranch.id } });

    await seedExits(admin, tenant.id, allowedYard.id, allowedBranch.id, 3, "OTHER_DESTINATION");
    await seedExits(admin, tenant.id, allowedYard.id, allowedBranch.id, 2, "JUDICIAL");
    // O setor do processo é a Filial 1, mas o pátio pertence à Filial 2.
    await seedExits(admin, tenant.id, outsideYard.id, allowedBranch.id, 4, "OTHER_DESTINATION");

    const repository = new RlsPrismaImpoundRepository(role.client);
    const periodStart = new Date("2026-07-01T00:00:00Z");
    const periodEnd = new Date("2026-12-31T00:00:00Z");
    const scope = { allowedBranchIds: [allowedBranch.id], allowedYardIds: [] as string[], allowedProfileIds: [] as string[] };
    const query: ImpoundExitAggregateQuery = {
      tenantId: tenant.id,
      exitKinds: ["OTHER_DESTINATION", "JUDICIAL"],
      periodStart,
      periodEnd,
      asOf: new Date("2026-12-11T23:59:59Z"),
      ...scope,
    };

    const aggregate = await repository.aggregateExits(query);
    const list = await repository.listProcesses({
      tenantId: tenant.id,
      statuses: ["TRANSFERRED_OUT", "RELEASED_BY_COURT"],
      exitKinds: query.exitKinds,
      periodField: "exit",
      periodStart,
      periodEnd,
      includeListColumns: true,
      limit: 200,
      offset: 0,
      ...scope,
    });

    assert.equal(list.total, 5, "controle: a lista usa a filial do pátio");
    assert.equal(aggregate.total, list.total, "agregado e lista aplicam o mesmo recorte por filial");
    assert.equal(aggregate.byYard.some((yard) => yard.key === outsideYard.id), false, "byYard não expõe pátio fora do recorte");
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
