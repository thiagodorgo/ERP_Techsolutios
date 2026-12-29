import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { ReleaseQueueReport } from "../src/modules/reports/report.release-queue.js";
import { createMemoryReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";

function fixture() {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const actor: ReportActor = {
    tenantId, userId: randomUUID(), roles: ["manager"], explicitPermissions: true,
    permissions: ["impound:read", "reports:read", "reports:export"],
  };
  const repository = getMemoryImpoundRepositoryForTests();
  const now = new Date();
  function seed(plate: string, options: Partial<ImpoundProcess> = {}) {
    repository.seedProcessForTests({
      id: randomUUID(), tenantId, profileId: randomUUID(), yardId, vehiclePlate: plate,
      vehicleUnidentified: false, originAuthority: "Polícia", status: "RELEASE_IN_PROGRESS",
      ownerName: "Pessoa Sigilosa", custodySeqHead: 0, enteredAt: now, createdAt: now, updatedAt: now,
      ...options,
    });
  }
  const impound = createMemoryImpoundService();
  return { actor, yardId, seed, impound, resolver: async () => impound, reports: async () => createMemoryReportService() };
}

test("Liberações: planilha, impressão e busca respeitam a seleção e a mesma máscara da lista", async () => {
  const { actor, yardId, seed, impound, resolver, reports } = fixture();
  seed("ABC1A23", { removalDocumentNumber: "<termo>" });
  seed("ABC1A24", { originAuthority: "Polícia Rodoviária" });
  seed("ABC1A25", { yardId: randomUUID() });
  seed("ABC1A26", { status: "ACTIVE_CUSTODY" });
  seed("ABC1A27", { status: "RELEASED" });
  const report = new ReleaseQueueReport(resolver, reports);
  const filters = { yard_id: yardId, authority: "Polícia", status: "RELEASE_IN_PROGRESS" };
  const queue = await impound.list(actor, filters);
  assert.deepEqual(queue.items.filter((row) => row.originAuthority === filters.authority).map((row) => row.vehiclePlate), ["ABC1A23"]);

  const csv = await report.request(actor, { ...filters, format: "csv" });
  assert.equal(csv.status, 200);
  if (csv.status !== 200) return;
  assert.equal(csv.file.rowCount, 1);
  assert.match(csv.file.body.toString(), /ABC1A23.*P\. S\./);
  assert.doesNotMatch(csv.file.body.toString(), /Pessoa Sigilosa|ABC1A2[4-7]/);

  const print = await report.request(actor, { ...filters, search: "p. s.", format: "print" });
  assert.equal(print.status, 200);
  if (print.status !== 200) return;
  assert.equal(print.file.rowCount, 1);
  assert.match(print.file.body.toString(), /&lt;termo&gt;/);
  assert.doesNotMatch(print.file.body.toString(), /<termo>|Pessoa Sigilosa/);

  const hidden = await report.request(actor, { ...filters, search: "Sigilosa", format: "csv" });
  assert.equal(hidden.status === 200 && hidden.file.rowCount, 0);
  const eligible = await report.request(actor, { yard_id: yardId, include_eligible: "true", status: "ACTIVE_CUSTODY", format: "xlsx" });
  assert.equal(eligible.status, 200);
  if (eligible.status === 200) {
    assert.equal(eligible.file.rowCount, 1);
    assert.equal(eligible.file.body.subarray(0, 2).toString(), "PK");
  }
});

test("Liberações: excedente gera arquivo em fila vinculado à visibilidade da sessão", async () => {
  const { actor, seed, resolver, reports } = fixture();
  seed("ABC1A23");
  seed("ABC1A24");
  let work: (() => Promise<void>) | undefined;
  const report = new ReleaseQueueReport(resolver, reports, undefined, { schedule(task) { work = task; } }, 1);
  const personal: ReportActor = { ...actor, permissions: [...actor.permissions, "parties:read_personal"] };
  const queued = await report.request(personal, { format: "csv" });
  assert.equal(queued.status, 202);
  if (queued.status !== 202) return;
  assert.equal((await report.get(personal, queued.jobId)).status, 202);
  assert.ok(work);
  await work();
  const ready = await report.get(personal, queued.jobId);
  assert.equal(ready.status === 200 && ready.file.rowCount, 2);
  await assert.rejects(report.get(actor, queued.jobId), { reason: "export_not_found" });
});
