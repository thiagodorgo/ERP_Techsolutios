import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { InMemoryImpoundChecklistLinkRepository } from "../src/modules/impound/impound.checklist-link.repository.js";
import { InMemoryReportRepository, buildFinancialScopePredicate } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { FinancialReportFilters, FinancialReportRow, ReportActor } from "../src/modules/reports/report.types.js";

function title(id: string, yardId: string, teamId: string): FinancialReportRow {
  return {
    id, yardId, teamId, direction: "receivable", status: "open", partyName: "Contraparte de teste",
    document: null, category: null, description: null, installment: "1/1", documentType: null,
    history: null, costCenter: null, origin: null, account: null, amount: "10.00", paidAmount: "0.00",
    currency: "BRL", issueDate: new Date("2026-12-01T12:00:00Z"),
    dueDate: new Date("2026-12-02T12:00:00Z"), paymentDate: null,
  };
}

test("T-8: filtro de UOP estreita relatório sem exigir concessão de equipe", async () => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const uopId = randomUUID();
  const actor = { tenantId, userId: randomUUID(), permissions: ["reports:read"] } as ReportActor;
  const repository = new InMemoryReportRepository();
  repository.setRows(tenantId, [title("visible", yardId, uopId), title("outside", randomUUID(), uopId)]);
  repository.setRows(randomUUID(), [title("another-organization", yardId, uopId)]);
  const reports = new ReportService(repository, {
    listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yardId }],
  });
  const filters: FinancialReportFilters = { view: "receivable_open", dateType: "due", teamId: uopId };
  const result = await reports.listFinancialTitles(actor, filters, { limit: 10, offset: 0 });
  assert.deepEqual(result.items.map((row) => row.id), ["visible"]);
  const query = repository.lastQuery!;
  assert.equal(query.teamId, uopId);
  assert.deepEqual(query.allowedYardIds, [yardId]);
  assert.deepEqual(query.allowedBranchIds, []);
  assert.deepEqual(query.allowedTeamIds, []);
  assert.deepEqual(query.allowedAuthorityIds, []);
  assert.deepEqual(buildFinancialScopePredicate(query), { AND: [
    { work_order: { impound_processes: { some: { tenant_id: tenantId, OR: [{ authority_unit_id: uopId }, { uop_id: uopId }] } } } },
    { yard_id: { in: [yardId] } },
  ] });
  const exported = await reports.requestExport(actor, filters, "csv");
  assert.equal(exported.status, 200);
  assert.equal(repository.audits.length, 1);
  assert.equal(repository.audits[0]?.metadata.record_count, 1);
  assert.equal(repository.audits[0]?.metadata.uop_id, uopId);
  assert.ok(repository.financialQueries.every((entry) => entry.teamId === uopId && entry.allowedYardIds?.length === 1 && entry.allowedYardIds[0] === yardId));
  const noGrant = new ReportService(repository, { listByUserForTenant: async () => [] });
  assert.equal((await noGrant.listFinancialTitles(actor, filters, { limit: 10, offset: 0 })).total, 0);
});

test("T-10: memória filtra a unidade nova e preserva a UOP antiga", async () => {
  const repository = new InMemoryImpoundChecklistLinkRepository();
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const unitId = (await getMemoryAuthorityUnitRepository().create({ tenantId, kind: "UOP", name: "Unidade de teste", parentUnitId: null, defaultYardId: yardId, createdBy: null })).id;
  const formerId = randomUUID();
  const fresh = randomUUID();
  const old = randomUUID();
  repository.registerYardProcessForTests(tenantId, fresh, "CAR", { yardId, authorityUnitId: unitId });
  repository.registerYardProcessForTests(tenantId, old, "CAR", { yardId, uopId: formerId });
  repository.registerYardProcessForTests(randomUUID(), randomUUID(), "CAR", { yardId, authorityUnitId: unitId });
  const scope = { branchIds: [], yardIds: [yardId], authorityIds: [] };
  const list = (uopId: string) => repository.listYardProcesses(tenantId, { uopId, scope, limit: 10, offset: 0 });
  assert.deepEqual((await list(unitId)).items.map((row) => [row.id, row.uopId, row.uopName]), [[fresh, unitId, "Unidade de teste"]]);
  assert.deepEqual((await list(formerId)).items.map((row) => row.id), [old]);
  assert.equal((await repository.listYardProcesses(tenantId, { uopId: unitId, scope: { ...scope, yardIds: [] }, limit: 10, offset: 0 })).total, 0);
  assert.equal((await repository.listYardProcesses(tenantId, {
    uopId: unitId, scope: { ...scope, branchIds: [unitId], yardIds: [] }, limit: 10, offset: 0,
  })).total, 0, "id de unidade não se transforma em concessão de filial");
});
