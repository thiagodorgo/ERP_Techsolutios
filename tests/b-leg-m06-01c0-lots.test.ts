import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { toAuctionLotWithProcessDto } from "../src/modules/auction/auction.dto.js";
import {
  AuctionEventService,
  getMemoryAuctionEventRepositoryForTests,
} from "../src/modules/auction/auction.service.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { LegalRestrictionType } from "../src/modules/impound/impound.types.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function dateObj(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

async function seedProcess(tenantId: string, overrides: Record<string, unknown> = {}) {
  const id = randomUUID();
  getMemoryImpoundRepositoryForTests().seedProcessForTests({
    id,
    tenantId,
    vehicleUnidentified: false,
    profileId: randomUUID(),
    status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade",
    custodySeqHead: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as never);
  return id;
}

async function seedRestriction(tenantId: string, processId: string, type: LegalRestrictionType): Promise<void> {
  await getMemoryImpoundRepositoryForTests().createLegalRestriction({
    tenantId,
    processId,
    type,
    reason: `Restrição ${type} ativa`,
    origin: "MANUAL",
    validFrom: new Date(Date.now() - 24 * 60 * 60 * 1000),
    createdBy: randomUUID(),
  } as never);
}

function yReader(branchId: string, yardId: string): UserAccessScopeReader {
  return { listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: branchId }, { scope_type: "YARD", yard_id: yardId }] };
}

test("T-01c0-04 lote do leilão: placa, veículo, tipo, entrada e alertas só nos lotes do recorte", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const branches = getMemoryBranchRepositoryForTests();
  const branchA = (await branches.create({ tenantId, name: "Filial A", code: `LA-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const branchB = (await branches.create({ tenantId, name: "Filial B", code: `LB-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const vehicleTypes = getMemoryVehicleTypeRepositoryForTests();
  const typeCar = (await vehicleTypes.create({ tenantId, name: "Automóvel", category: "CAR" })).id;
  const typeBike = (await vehicleTypes.create({ tenantId, name: "Motocicleta", category: "MOTORCYCLE" })).id;
  const yardA = randomUUID();
  const yardB = randomUUID();

  const inA1 = await seedProcess(tenantId, {
    branchId: branchA,
    yardId: yardA,
    vehiclePlate: "ABC1D23",
    vehicleBrand: "Volkswagen",
    vehicleModel: "Gol",
    vehicleTypeId: typeCar,
    enteredAt: dateObj(addDays(deriveBusinessDate(new Date()), -20)),
  });
  await seedRestriction(tenantId, inA1, "RENAJUD");

  const inA2 = await seedProcess(tenantId, {
    branchId: branchA,
    yardId: yardA,
    vehiclePlate: "XYZ9K87",
    vehicleBrand: "Honda",
    vehicleModel: "CG 160",
    vehicleTypeId: typeBike,
    enteredAt: dateObj(addDays(deriveBusinessDate(new Date()), -10)),
  });

  const outB = await seedProcess(tenantId, {
    branchId: branchB,
    yardId: yardB,
    vehiclePlate: "FGH4I56",
    vehicleBrand: "Fiat",
    vehicleModel: "Palio",
    vehicleTypeId: typeCar,
    enteredAt: dateObj(addDays(deriveBusinessDate(new Date()), -5)),
  });
  await seedRestriction(tenantId, outB, "FINANCING");

  const event = await repo.create(tenantId, actorId, randomUUID(), {
    branchId: branchA,
    name: "Próximo leilão",
    auctionOn: dateObj(addDays(deriveBusinessDate(new Date()), 10)),
    edictOn: dateObj(addDays(deriveBusinessDate(new Date()), 3)),
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  await repo.addLot(tenantId, event.event.id, inA1, actorId, "CONSERVED", null);
  await repo.addLot(tenantId, event.event.id, inA2, actorId, "SCRAP", null);
  await repo.addLot(tenantId, event.event.id, outB, actorId, "UNRECOVERABLE", null);

  const service = new AuctionEventService(repo, yReader(branchA, yardA), undefined, undefined, {
    listYardBranches: async () => [{ yardId: yardA, branchId: branchA }],
  });
  const actor = { tenantId, userId: actorId, roles: ["manager"], permissions: ["impound:read"] };
  const lots = await service.listLots(actor, event.event.id, { page: "1", limit: "50" });
  assert.equal(lots.total, 2);

  const byProcessId = new Map(lots.items.map((item) => [item.lot.processId, item]));
  const rowA1 = byProcessId.get(inA1);
  const rowA2 = byProcessId.get(inA2);
  assert.ok(rowA1 && rowA2);
  assert.equal(byProcessId.has(outB), false);

  assert.equal(rowA1.process_restricted, false);
  assert.deepEqual(rowA1.process && {
    plate: rowA1.process.plate,
    vehicle_label: rowA1.process.vehicleLabel,
    vehicle_type_name: rowA1.process.vehicleTypeName,
    entered_at: rowA1.process.enteredAt ? rowA1.process.enteredAt.toISOString() : null,
    restriction_alerts: rowA1.process.restrictionAlerts,
  }, {
    plate: "ABC1D23",
    vehicle_label: "Volkswagen Gol",
    vehicle_type_name: "Automóvel",
    entered_at: dateObj(addDays(deriveBusinessDate(new Date()), -20)).toISOString(),
    restriction_alerts: [{ type: "RENAJUD", label: "Renajud" }],
  });

  assert.equal(rowA2.process_restricted, false);
  assert.deepEqual(rowA2.process && rowA2.process.restrictionAlerts, []);
  assert.equal(rowA2.process && rowA2.process.vehicleTypeName, "Motocicleta");

  const dtos = lots.items.map(({ lot, process, process_restricted }) => toAuctionLotWithProcessDto(lot, process, process_restricted));
  const json = JSON.stringify(dtos);
  for (const hidden of [tenantId, "authority_case_number", "caseNumber", "owner_name", "ownerName",
    "appraisal_amount", "appraisalAmount", "tenant_id"])
    assert.equal(json.includes(hidden), false, hidden);
  assert.deepEqual(Object.keys(dtos[0]).sort(), ["classification", "classification_pending", "close_reason", "closed_at", "created_at",
    "event_id", "id", "legacy_classification_label", "lot_number", "process", "process_id", "process_restricted", "status", "updated_at", "withdraw_reason", "withdrawn_at"]);
  assert.equal(dtos[0].close_reason, null);
  assert.equal(dtos[0].closed_at, null);

  const summary = await service.summary(actor, { month: deriveBusinessDate(new Date()).slice(0, 7) });
  assert.ok(summary.next_event);
  assert.equal(summary.next_event.id, event.event.id);
  assert.equal(summary.next_event.restriction_alert_count, 1);
});

test("T-01c0-06 lista de lotes expõe estado FSM e congelamento das diárias (B-LEG-M06-04)", async () => {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const repo = getMemoryAuctionEventRepositoryForTests();
  const branches = getMemoryBranchRepositoryForTests();
  const branch = (await branches.create({ tenantId, name: "Filial", code: `LF-${randomUUID().slice(0, 8)}`, kind: "FILIAL", status: "active" })).id;
  const vehicleTypes = getMemoryVehicleTypeRepositoryForTests();
  const typeCar = (await vehicleTypes.create({ tenantId, name: "Automóvel", category: "CAR" })).id;
  const yard = randomUUID();
  const frozenAt = dateObj(addDays(deriveBusinessDate(new Date()), -7));

  const processId = await seedProcess(tenantId, {
    branchId: branch,
    yardId: yard,
    vehiclePlate: "QWE2E34",
    vehicleBrand: "Ford",
    vehicleModel: "Ka",
    vehicleTypeId: typeCar,
    enteredAt: dateObj(addDays(deriveBusinessDate(new Date()), -20)),
    status: "ACTIVE_CUSTODY",
    frozenAt,
  });

  const event = await repo.create(tenantId, actorId, randomUUID(), {
    branchId: branch,
    name: "Leilão 06",
    auctionOn: dateObj(addDays(deriveBusinessDate(new Date()), 10)),
    edictOn: dateObj(addDays(deriveBusinessDate(new Date()), 3)),
    classification: "CONSERVED",
    legacyClassificationLabel: null,
  });
  await repo.addLot(tenantId, event.event.id, processId, actorId, "CONSERVED", null);

  const service = new AuctionEventService(repo, yReader(branch, yard), undefined, undefined, {
    listYardBranches: async () => [{ yardId: yard, branchId: branch }],
  });
  const actor = { tenantId, userId: actorId, roles: ["manager"], permissions: ["impound:read"] };
  const lots = await service.listLots(actor, event.event.id, { page: "1", limit: "50" });
  assert.equal(lots.total, 1);

  const dto = toAuctionLotWithProcessDto(lots.items[0].lot, lots.items[0].process, lots.items[0].process_restricted);
  assert.equal(dto.process?.status, "ACTIVE_CUSTODY");
  assert.equal(dto.process?.frozen_at, frozenAt.toISOString());

  // Sem congelamento, o campo deve emergir como null (não ausente), para a tela não quebrar o contrato.
  const unfrozen = await seedProcess(tenantId, {
    branchId: branch,
    yardId: yard,
    vehiclePlate: "RTY5U67",
    vehicleBrand: "Chevrolet",
    vehicleModel: "Onix",
    vehicleTypeId: typeCar,
    enteredAt: dateObj(addDays(deriveBusinessDate(new Date()), -15)),
    status: "ACTIVE_CUSTODY",
  });
  await repo.addLot(tenantId, event.event.id, unfrozen, actorId, "CONSERVED", null);
  const lots2 = await service.listLots(actor, event.event.id, { page: "1", limit: "50" });
  const dto2 = lots2.items.map(({ lot, process, process_restricted }) => toAuctionLotWithProcessDto(lot, process, process_restricted))
    .find((item) => item.process_id === unfrozen);
  assert.ok(dto2);
  assert.equal(dto2.process?.status, "ACTIVE_CUSTODY");
  assert.equal(dto2.process?.frozen_at, null);
});
