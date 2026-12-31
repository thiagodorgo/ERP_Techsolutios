import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { toImpoundProcessListDto } from "../src/modules/impound/impound.dto.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext, ImpoundProcess, ProcessExit } from "../src/modules/impound/impound.types.js";

const DAY = 86_400_000;

function actor(tenantId: string, permissions = ["impound:read", "impound:read_other_destinations", "impound:read_judicial_removals"]): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions };
}

function seedExit(tenantId: string, days: number, destinationType: ProcessExit["destinationType"], kind: ProcessExit["kind"] = "OTHER_DESTINATION") {
  const repo = getMemoryImpoundRepositoryForTests();
  const exitAt = new Date("2026-12-01T12:00:00.000Z");
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId, originProcessId: randomUUID(), vehicleUnidentified: false, profileId: randomUUID(),
    status: kind === "JUDICIAL" ? "RELEASED_BY_COURT" : "TRANSFERRED_OUT", originAuthority: "Autoridade",
    enteredAt: new Date(exitAt.getTime() - days * DAY), custodySeqHead: 0, createdAt: exitAt, updatedAt: exitAt,
  };
  const exit: ProcessExit = {
    id: randomUUID(), tenantId, processId: process.id, kind, destinationType,
    destinationLabel: destinationType, exitAt, recordedAt: exitAt,
    ...(kind === "JUDICIAL" ? { courtCaseNumber: "0001", courtName: "1ª Vara" } : {}),
    createdAt: exitAt,
  };
  repo.seedProcessForTests(process);
  repo.seedProcessExitForTests(exit);
  return process;
}

test("T-B2-01/T-B2-02: filtros de destino/kind/permanência e campos derivados da linha", async () => {
  resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const service = new ImpoundService(getMemoryImpoundRepositoryForTests());
  for (const days of [0, 7, 8, 30, 31, 60, 61, 90, 91]) seedExit(tenantId, days, days === 91 ? "REPAIR" : "OTHER");
  const judicial = seedExit(tenantId, 12, "AUTHORITY", "JUDICIAL");

  const over90 = await service.list(actor(tenantId), { queue: "other_destinations", yard_days_min: "91", limit: "100" });
  assert.equal(over90.total, 1);
  assert.equal(over90.items[0]?.exit?.destinationType, "REPAIR");

  const sixtyOneToNinety = await service.list(actor(tenantId), { queue: "other_destinations", yard_days_min: "61", yard_days_max: "90", limit: "100" });
  assert.deepEqual(sixtyOneToNinety.items.map((item) => Math.floor((item.exit!.exitAt.getTime() - item.enteredAt!.getTime()) / DAY)).sort((a, b) => a - b), [61, 90]);

  const byDestination = await service.list(actor(tenantId), { queue: "other_destinations", destination_type: "repair", limit: "100" });
  assert.equal(byDestination.total, 1);

  const byKind = await service.list(actor(tenantId), { queue: "other_destinations", kind: "judicial", limit: "100" });
  assert.equal(byKind.total, 1);
  assert.equal(byKind.items[0]?.id, judicial.id);

  const dto = toImpoundProcessListDto(byKind, { canReadJudicial: true });
  assert.equal(dto.items[0]?.originProcessId, judicial.originProcessId);
  assert.equal(dto.items[0]?.termIssued, true);

  await assert.rejects(() => service.list(actor(tenantId), { queue: "other_destinations", destination_type: "INVALID" }), (error: any) => error.reason === "invalid_destination_type");
  await assert.rejects(() => service.list(actor(tenantId), { queue: "other_destinations", yard_days_min: "91", yard_days_max: "90" }), (error: any) => error.reason === "invalid_yard_days_range");
  await assert.rejects(() => service.list(actor(tenantId), { queue: "in_yard", yard_days_min: "1" }), (error: any) => error.reason === "exit_queue_required");
  resetImpoundRuntimeForTests();
});

test("fila judicial: termo a imprimir conta no servidor e os dados da ordem respeitam quem vê", async () => {
  resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const repo = getMemoryImpoundRepositoryForTests();
  const service = new ImpoundService(repo);
  const printed = seedExit(tenantId, 5, "AUTHORITY", "JUDICIAL");
  const pending = seedExit(tenantId, 6, "AUTHORITY", "JUDICIAL");
  repo.setJudicialTermPrintLookup((_tenantId, processId) => processId === printed.id);

  const result = await service.list(actor(tenantId), { queue: "judicial", term_pending: "true" });
  assert.deepEqual(result.items.map((item) => item.id), [pending.id]);
  await assert.rejects(() => service.list(actor(tenantId), { queue: "other_destinations", term_pending: "true" }), (error: any) => error.reason === "exit_queue_required");

  assert.equal(toImpoundProcessListDto(result, { canReadJudicial: true }).items[0]?.exit?.courtName, "1ª Vara");
  assert.equal("debtOpenAmount" in toImpoundProcessListDto(result, { canReadJudicial: true }).items[0]!.exit!, false);
  assert.equal("debtOpenAmount" in toImpoundProcessListDto(result, { canReadJudicial: true, chargingRead: true }).items[0]!.exit!, true);
  assert.equal("courtName" in toImpoundProcessListDto(result, { chargingRead: true }).items[0]!.exit!, false);
  repo.setJudicialTermPrintLookup(() => false);
  resetImpoundRuntimeForTests();
});
