import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { ReleaseQueueReport } from "../src/modules/reports/report.release-queue.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { createMemoryReportService, ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { abrirArnesDoGate } from "./helpers/san3-18-gate.js";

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

test("T-05F-LIMITE · limite síncrono usa os registros selecionados, inclusive além da primeira página", async () => {
  const { actor, seed, resolver, reports } = fixture();
  const older = new Date("2026-12-15T12:00:00Z");
  const newer = new Date("2026-12-16T12:00:00Z");
  seed("ABC1A23", { enteredAt: older, originAuthority: "Polícia" });
  for (let index = 0; index < 100; index++) {
    seed("ABC2A" + index.toString().padStart(2, "0"), { enteredAt: newer, originAuthority: "Polícia Rodoviária" });
  }
  const queued: (() => Promise<void>)[] = [];
  const report = new ReleaseQueueReport(resolver, reports, undefined, {
    schedule(task) { queued.push(task); },
  }, 1);

  const byAuthority = await report.request(actor, { format: "csv", authority: "Polícia" });
  const bySearch = await report.request(actor, { format: "csv", search: "ABC1A23" });
  for (const result of [byAuthority, bySearch]) {
    assert.equal(result.status, 200);
    if (result.status === 200) {
      assert.equal(result.file.rowCount, 1);
      assert.match(result.file.body.toString(), /ABC1A23/);
      assert.doesNotMatch(result.file.body.toString(), /ABC2A/);
    }
  }
  assert.equal(queued.length, 0);

  const large = await report.request(actor, { format: "csv", search: "ABC2A" });
  assert.equal(large.status, 202);
  assert.equal(queued.length, 1);
  if (large.status === 202) {
    await queued[0]!();
    const ready = await report.get(actor, large.jobId);
    assert.equal(ready.status === 200 && ready.file.rowCount, 100);
    if (ready.status === 200) {
      const csv = ready.file.body.toString();
      assert.equal(new Set(csv.match(/ABC2A[0-9]{2}/g)).size, 100);
      assert.doesNotMatch(csv, /ABC1A23/);
    }
  }
});

test("J1-3 · busca da fila, contagem e arquivos encontram placa e autoridade após a linha 500", async () => {
  const { actor, yardId, seed, impound, resolver, reports } = fixture();
  const target = "XYZ9Z99";
  seed(target, { enteredAt: new Date("2026-12-01"), originAuthority: "Polícia do Interior" });
  seed("XYZ9Z98", { enteredAt: new Date("2026-12-02"), originAuthority: "Polícia do Interior", yardId: randomUUID() });
  seed("XYZ9Z97", { enteredAt: new Date("2026-12-02"), originAuthority: "Polícia do Interior", status: "ACTIVE_CUSTODY" });
  for (let index = 0; index < 501; index++) {
    seed(`NVO${index}`, { enteredAt: new Date("2026-12-02"), originAuthority: "Polícia Regional" });
  }
  const report = new ReleaseQueueReport(resolver, reports);
  for (const search of [target, "do Interior"]) {
    const filters = { yard_id: yardId, search, include_eligible: "false" };
    const queue = await impound.list(actor, { ...filters, release_queue: "true", queue_totals: "true", limit: "1" });
    assert.deepEqual(queue.items.map(({ vehiclePlate }) => vehiclePlate), [target]);
    assert.equal(queue.total, 1);
    assert.equal(queue.queueTotals?.[0]?.total, 1);
    for (const format of ["csv", "print"]) {
      const output = await report.request(actor, { ...filters, format });
      assert.equal(output.status, 200);
      if (output.status !== 200) continue;
      assert.equal(output.file.rowCount, 1);
      assert.match(output.file.body.toString(), /XYZ9Z99/);
      assert.doesNotMatch(output.file.body.toString(), /XYZ9Z9[78]|NVO/);
    }
  }

  const regional = { yard_id: yardId, search: "regional" };
  const lastPage = await impound.list(actor, { ...regional, release_queue: "true", limit: "100", offset: "500" });
  assert.equal(lastPage.total, 501);
  assert.equal(lastPage.items.length, 1);
  const regionalFile = await report.request(actor, { ...regional, format: "print" });
  assert.equal(regionalFile.status === 200 && regionalFile.file.rowCount, lastPage.total);
});

test("Liberações: excedente gera arquivo em fila vinculado à visibilidade da sessão", async () => {
  const { actor, seed, resolver } = fixture();
  seed("ABC1A23");
  seed("ABC1A24");
  const repository = new InMemoryReportRepository();
  const reports = async () => new ReportService(repository);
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
  assert.equal((await report.get(personal, queued.jobId)).status, 200);
  assert.deepEqual(repository.audits, [{
    tenantId: actor.tenantId, actorUserId: actor.userId,
    metadata: { report: "release_queue", format: "csv", record_count: 2 },
  }]);
  await assert.rejects(report.get(actor, queued.jobId), { reason: "export_not_found" });
});

test("Liberações: arquivo só fica pronto após a auditoria do relatório", async () => {
  const { actor, seed, resolver } = fixture();
  seed("ABC1A23");
  const repository = new InMemoryReportRepository();
  let attempts = 0;
  repository.recordExport = async () => {
    attempts += 1;
    throw new Error("auditoria indisponível");
  };
  const reports = async () => new ReportService(repository);
  const synchronous = new ReleaseQueueReport(resolver, reports);
  await assert.rejects(synchronous.request(actor, { format: "xlsx" }), { reason: "export_failed" });
  assert.equal(attempts, 1);

  const scheduled: (() => Promise<void>)[] = [];
  const queued = new ReleaseQueueReport(resolver, reports, undefined, { schedule(task) { scheduled.push(task); } }, 0);
  const result = await queued.request(actor, { format: "print" });
  assert.equal(result.status, 202);
  assert.ok(result.status === 202);
  await scheduled[0]!();
  assert.equal(attempts, 2);
  await assert.rejects(queued.get(actor, result.jobId), { reason: "export_failed" });
});

test("Liberações: rotas HTTP sob JWT exigem Pátios e entregam impressão protegida", async () => {
  const gate = await abrirArnesDoGate();
  try {
    const active = gate.criarOrganizacao(["dashboard", "patios"]);
    const inactive = gate.criarOrganizacao(["dashboard"]);
    const session = async (tenantId: string, role: string) => {
      const user = gate.criarUsuario(tenantId, [role]);
      return gate.token({ tenantId, userId: user.id, email: user.email, roles: [role] });
    };
    const [manager, support, noPatios] = await Promise.all([
      session(active.id, "manager"),
      session(active.id, "support"),
      session(inactive.id, "manager"),
    ]);
    const path = "/api/v1/reports/release-queue/export?format=print";
    const download = "/api/v1/reports/release-queue/exports/" + randomUUID();
    for (const route of [path, download]) {
      const withoutPermission = await gate.chamar("GET", route, { token: support });
      assert.equal(withoutPermission.status, 403);
      assert.equal(withoutPermission.reason, "permission_required");
      const withoutModule = await gate.chamar("GET", route, { token: noPatios });
      assert.equal(withoutModule.status, 403);
      assert.equal(withoutModule.reason, "module_not_enabled");
    }

    const print = await fetch(gate.baseUrl + path, { headers: { authorization: "Bearer " + manager }, signal: AbortSignal.timeout(5000) });
    assert.equal(print.status, 200);
    assert.equal(print.headers.get("content-security-policy"), "sandbox");
    assert.equal(print.headers.get("cache-control"), "private, no-store");
    assert.equal(print.headers.get("content-disposition"), 'attachment; filename="liberacoes.html"');
    assert.match(await print.text(), /<title>Liberações<\/title>/);
    assert.equal((await gate.chamar("GET", download, { token: manager })).reason, "export_not_found");
  } finally {
    await gate.fechar();
  }
});
