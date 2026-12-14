import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext, ImpoundProcess, ProcessExit } from "../src/modules/impound/impound.types.js";

function actor(tenantId: string, permissions: readonly string[]): ImpoundActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions };
}

function seed(tenantId: string, at: string, kind: ProcessExit["kind"], destinationType: ProcessExit["destinationType"], days: number, courtName?: string) {
  const repo = getMemoryImpoundRepositoryForTests();
  const exitAt = new Date(at);
  const process: ImpoundProcess = {
    id: randomUUID(), tenantId, yardId: randomUUID(), vehicleUnidentified: false, profileId: randomUUID(),
    status: kind === "JUDICIAL" ? "RELEASED_BY_COURT" : "TRANSFERRED_OUT", originAuthority: "Autoridade",
    enteredAt: new Date(exitAt.getTime() - days * 86_400_000), custodySeqHead: 0, createdAt: exitAt, updatedAt: exitAt,
  };
  repo.seedProcessForTests(process);
  repo.seedProcessExitForTests({
    id: randomUUID(), tenantId, processId: process.id, kind, destinationType, destinationLabel: destinationType,
    exitAt, recordedAt: exitAt, ...(courtName ? { courtName } : {}), createdAt: exitAt,
  });
}

test("T-B2-03/T-B2-04..10: agregado usa um port, reconcilia total/baldes e exige a permissão exata", async () => {
  resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  seed(tenantId, "2026-11-10T12:00:00Z", "OTHER_DESTINATION", "OTHER", 90);
  seed(tenantId, "2026-12-05T12:00:00Z", "OTHER_DESTINATION", "REPAIR", 91);
  seed(tenantId, "2026-12-08T12:00:00Z", "JUDICIAL", "AUTHORITY", 12, "1ª Vara");
  const repository = getMemoryImpoundRepositoryForTests();
  const aggregate = repository.aggregateExits.bind(repository);
  let aggregateCalls = 0;
  repository.aggregateExits = async (input) => { aggregateCalls += 1; return aggregate(input); };
  const service = new ImpoundService(repository);
  const permissions = ["impound:read", "impound:read_other_destinations", "impound:read_judicial_removals"];
  const result = await service.exitAggregates(actor(tenantId, permissions), {
    queue: "other_destinations", period_start: "2026-07-01", period_end: "2026-12-31", as_of: "2026-12-14",
  });
  assert.equal(result.total, 3);
  assert.equal(result.byDestination.reduce((sum, item) => sum + item.count, 0), result.total);
  assert.equal(result.byYardDays.find((item) => item.key === "61_90")?.count, 1);
  assert.equal(result.byYardDays.find((item) => item.key === "over_90")?.count, 1);
  assert.equal(result.byCourt.find((item) => item.key === "1ª Vara")?.count, 1);
  assert.equal(result.monthlySeries.find((item) => item.month === "2026-12")?.judicial, 1);
  assert.deepEqual(result.trend, { current: 2, previous: 1, delta: 1, direction: "up" });
  assert.equal(aggregateCalls, 1, "o serviço faz uma única chamada ao port agregado");

  await assert.rejects(
    () => service.exitAggregates(actor(tenantId, ["impound:read", "impound:read_other_destinations"]), { queue: "judicial" }),
    (error: any) => error.reason === "judicial_queue_forbidden",
  );
  resetImpoundRuntimeForTests();
});
