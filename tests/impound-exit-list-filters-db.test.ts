import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "T-B2-01/T-B2-02 DB exigem PostgreSQL próprio.");

test("T-B2-01/T-B2-02 DB: filtros, total/página, origem e termo emitido sob role sem bypass", async () => {
  const admin = createPrismaClient(connectionString);
  const role = await createEphemeralRole(admin, connectionString);
  try {
    const tenantA = await admin.tenant.create({ data: { name: `B2 filtros A ${randomUUID()}`, slug: `b2fa-${randomUUID()}` } });
    const tenantB = await admin.tenant.create({ data: { name: `B2 filtros B ${randomUUID()}`, slug: `b2fb-${randomUUID()}` } });
    const profileA = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantA.id, name: "Perfil A", scope: "PUBLIC_AGREEMENT" } });
    const profileB = await admin.jurisdictionProfile.create({ data: { tenant_id: tenantB.id, name: "Perfil B", scope: "PUBLIC_AGREEMENT" } });
    const branchA = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantA.id);
    const branchB = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantB.id);
    const yardA = await admin.yard.create({ data: { tenant_id: tenantA.id, branch_id: branchA, name: "Pátio A", address: "A" } });
    const yardB = await admin.yard.create({ data: { tenant_id: tenantB.id, branch_id: branchB, name: "Pátio B", address: "B" } });
    const createProcess = async (tenantId: string, profile: typeof profileA, yardId: string, days: number, kind: "OTHER_DESTINATION" | "JUDICIAL", destinationType: string) => {
      const exitAt = new Date("2026-12-01T12:00:00Z");
      const process = await admin.impoundProcess.create({ data: {
        tenant_id: tenantId, yard_id: yardId, profile_id: profile.id, origin_process_id: null,
        regime_scope: profile.scope, regime_owner_notif_days: profile.owner_notif_days, regime_notice_edict_day: profile.notice_edict_day,
        regime_auction_eligible_day: profile.auction_eligible_day, regime_auction_edict_business_days: profile.auction_edict_business_days,
        regime_daily_model: profile.daily_model, regime_daily_cap: profile.daily_cap, regime_release_requirements: profile.release_requirements,
        status: kind === "JUDICIAL" ? "RELEASED_BY_COURT" : "TRANSFERRED_OUT", entered_at: new Date(exitAt.getTime() - days * 86_400_000),
        origin_authority: "Autoridade", vehicle_unidentified: true, unidentified_reason: "Veículo de teste sem identificação",
      } });
      await admin.processExit.create({ data: {
        tenant_id: tenantId, process_id: process.id, kind, destination_type: destinationType,
        destination_label: destinationType, exit_at: exitAt, recorded_at: exitAt,
        ...(kind === "JUDICIAL" ? { court_case_number: "0001", court_name: "1ª Vara", officer_name: "Oficial", order_reference: "Ofício 1" } : {}),
      } });
      return process;
    };
    const origin = await createProcess(tenantA.id, profileA, yardA.id, 7, "OTHER_DESTINATION", "OTHER");
    const judicial = await createProcess(tenantA.id, profileA, yardA.id, 91, "JUDICIAL", "AUTHORITY");
    await admin.impoundProcess.update({ where: { id: judicial.id }, data: { origin_process_id: origin.id } });
    await admin.impoundProcessDocument.create({ data: {
      tenant_id: tenantA.id, document_id: randomUUID(), process_id: judicial.id, document_type: "JUDICIAL_RELEASE_TERM",
      title: "Termo", version: 1, payload: {}, issued_at: new Date("2026-12-01T12:01:00Z"),
    } });
    const otherDocumentOnly = await createProcess(tenantA.id, profileA, yardA.id, 91, "OTHER_DESTINATION", "OTHER");
    await admin.impoundProcessDocument.create({ data: {
      tenant_id: tenantA.id, document_id: randomUUID(), process_id: otherDocumentOnly.id, document_type: "OTHER_DESTINATION_TERM",
      title: "Outro documento", version: 1, payload: {}, issued_at: new Date("2026-12-01T12:01:00Z"),
    } });
    await createProcess(tenantB.id, profileB, yardB.id, 91, "JUDICIAL", "AUTHORITY");

    const repository = new RlsPrismaImpoundRepository(role.client);
    const result = await repository.listProcesses({
      tenantId: tenantA.id, statuses: ["TRANSFERRED_OUT", "RELEASED_BY_COURT"], exitKinds: ["OTHER_DESTINATION", "JUDICIAL"],
      yardDaysMin: 91, destinationType: "AUTHORITY", includeListColumns: true, limit: 1, offset: 0,
    });
    assert.equal(result.total, 1);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]?.id, judicial.id);
    assert.equal(result.items[0]?.originProcessId, origin.id);
    assert.equal(result.items[0]?.termIssued, true);
    const withoutJudicialTerm = await repository.listProcesses({
      tenantId: tenantA.id, statuses: ["TRANSFERRED_OUT"], exitKinds: ["OTHER_DESTINATION"],
      yardDaysMin: 91, destinationType: "OTHER", includeListColumns: true, limit: 10, offset: 0,
    });
    assert.equal(withoutJudicialTerm.total, 1);
    assert.equal(withoutJudicialTerm.items[0]?.termIssued, false);
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
