import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { AUCTION_PICKUP_EXPORT_PERMISSION, AuctionPickupExportJobs, createAuctionPickupExportAuthorization } from "../src/modules/auction/auction-pickup-report.jobs.js";
import type { AuctionPickupReportRepository } from "../src/modules/auction/auction-pickup-report.repository.js";
import { AuctionPickupReportService } from "../src/modules/auction/auction-pickup-report.service.js";
import type { AuctionPickupReportRow } from "../src/modules/auction/auction-pickup-report.types.js";
import { AuctionError } from "../src/modules/auction/auction.types.js";
import { createAuctionRouter } from "../src/modules/auction/auction.routes.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { ExportJobStore, ImmediateExportExecutor } from "../src/modules/reports/report.export-jobs.js";

const actor: AuthenticatedActor = {
  tenantId: "tenant-a", userId: "user-a", roles: [],
  permissions: ["impound:read", "screen:patios.auctions"], explicitPermissions: true,
};

const personalActor: AuthenticatedActor = {
  ...actor, permissions: [...actor.permissions, "parties:read_personal"],
};

function setup(count = 1, usePersistentPort = false) {
  const rows: AuctionPickupReportRow[] = Array.from({ length: count }, (_, index) => ({
    id: String(index), processId: null, eventId: null, lotNumber: null,
    seal: null, vehicleType: null, removalDocument: null, chassis: null, processStatus: null,
    ownerName: null, uopName: null, plate: "P" + String(index).padStart(6, "0"), brand: null, model: null, color: null,
    yardId: null, yardName: null, branchId: null, branchName: null, enteredAt: null,
    releasedAt: new Date("2026-07-15T15:00:00Z"), dfe: null, transportModality: null, soldAmount: "512.34",
  }));
  const pages: number[] = [];
  const summary = { exactTotal: null };
  const repo: AuctionPickupReportRepository = {
    async assertFilterReach(_tenantId, _scope, filters) {
      if (filters.yardId) throw new AuctionError(404, "NOT_FOUND", "not_found", "Recurso não encontrado.");
    },
    async list(_tenantId, _scope, { limit, offset, releasedFrom, releasedToExclusive }) {
      const selected = rows.filter((row) =>
        (!releasedFrom || row.releasedAt >= releasedFrom) && (!releasedToExclusive || row.releasedAt < releasedToExclusive));
      return { items: selected.slice(offset, offset + limit), total: selected.length, summary };
    },
    async withExportPages(tenantId, scope, filters, read) {
      assert.equal(tenantId, actor.tenantId);
      assert.equal(scope.organizationWide, true);
      return read(async (limit, offset) => {
        pages.push(offset);
        return repo.list(tenantId, scope, { ...filters, limit, offset });
      });
    },
  };
  let scopes: PersistedUserAccessScope[] = [{ scope_type: "ORGANIZATION" }];
  let grant: { actor: AuthenticatedActor; key: string } | null = { actor, key: "decisao-1" };
  let record: ConstructorParameters<typeof AuctionPickupExportJobs>[2] = async () => {};
  const events: Parameters<typeof record>[0][] = [];
  const scheduled: Array<() => Promise<void>> = [];
  let now = 0;
  const store = new ExportJobStore(() => now);
  const report = new AuctionPickupReportService(repo, { async listByUserForTenant() { return scopes; } });
  const authorization = usePersistentPort ? createAuctionPickupExportAuthorization(async () => ({
    permissions: grant?.actor.permissions ?? [],
    roles: grant?.actor.roles ?? [],
    source: "persistent_rbac",
  })) : { async resolve() { return grant; } };
  const jobs = new AuctionPickupExportJobs(report, authorization, async (event) => {
    await record(event);
    events.push(event);
  }, store, { schedule(task) { scheduled.push(task); } });

  return {
    jobs, pages, events, scheduled, store, rows,
    setGrant(value: typeof grant) { grant = value; },
    setScopes(value: typeof scopes) { scopes = value; },
    setRecorder(value: typeof record) { record = value; },
    advanceTime(ms: number) { now += ms; },
    async run() {
      const task = scheduled.shift();
      assert.ok(task);
      await task();
    },
  };
}

test("T-PERM01 · só os três administradores recebem de fábrica a chave de exportação de retiradas", () => {
  const defaults = Object.entries(ROLE_PERMISSIONS)
    .filter(([, permissions]) => permissions.includes(AUCTION_PICKUP_EXPORT_PERMISSION))
    .map(([role]) => role).sort();
  assert.deepEqual(defaults, ["platform_admin", "super_admin", "tenant_admin"]);
});

test("T-0606-EXPORT-HTTP · agenda, revalida a permissão no trabalho e só entrega o arquivo depois da trilha", async () => {
  const ctx = setup(2, true);
  const dedicatedActor = {
    ...actor, permissions: [...actor.permissions, AUCTION_PICKUP_EXPORT_PERMISSION],
  };
  const app = express();
  let role = "tenant_admin";
  app.use((request, _response, next) => {
    request.actor = { authType: "jwt", tenantId: actor.tenantId, userId: actor.userId, email: "teste@example.invalid", roles: [role] };
    next();
  });
  app.use("/api/v1", createAuctionRouter(undefined, undefined, undefined, undefined, undefined, async () => ctx.jobs));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => server.once("listening", resolve).once("error", reject));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auction-pickups`;
  try {
    role = "legacy_yard_supervisor";
    assert.equal((await fetch(`${base}/export?format=csv`)).status, 403);
    role = "tenant_admin";
    assert.equal((await fetch(`${base}/export?format=csv`)).status, 403);
    assert.equal(ctx.scheduled.length, 0);

    ctx.setGrant({ actor: dedicatedActor, key: "vigente" });
    assert.equal((await fetch(`${base}/export?format=csv&yard_id=${randomUUID()}`)).status, 404);
    assert.equal(ctx.scheduled.length, 0);
    assert.equal((await fetch(`${base}/export?format=txt`)).status, 400);
    const start = await fetch(`${base}/export?format=csv&limit=1`);
    assert.equal(start.status, 202);
    const { data: { export_job_id: jobId } } = await start.json() as { data: { export_job_id: string } };
    const url = `${base}/exports/${jobId}`;
    assert.equal((await fetch(url)).status, 202);
    assert.deepEqual(ctx.pages, []);
    await ctx.run();
    const result = await fetch(url);
    assert.equal(result.status, 200);
    assert.match(result.headers.get("content-disposition") ?? "", /attachment/);
    assert.equal(result.headers.get("cache-control"), "private, no-store");
    assert.match(await result.text(), /P000001/);
    assert.equal(ctx.events[0].rowCount, 2);

    const queued = await fetch(`${base}/export?format=csv`);
    const { data: { export_job_id: revokedId } } = await queued.json() as { data: { export_job_id: string } };
    ctx.setGrant({ actor, key: "revogada" });
    assert.equal((await fetch(url)).status, 404);
    await ctx.run();
    ctx.setGrant({ actor: dedicatedActor, key: "reconcedida" });
    const failed = await fetch(`${base}/exports/${revokedId}`);
    assert.deepEqual(await failed.json(), { data: { status: "failed" } });
    assert.equal(ctx.events.length, 1);

    ctx.setRecorder(async () => { throw new Error("audit unavailable"); });
    const pendingAudit = await fetch(`${base}/export?format=pdf`);
    assert.equal(pendingAudit.status, 202);
    const { data: { export_job_id: auditId } } = await pendingAudit.json() as { data: { export_job_id: string } };
    await ctx.run();

    const withoutAudit = await fetch(`${base}/exports/${auditId}`);
    assert.equal(withoutAudit.status, 200);
    assert.equal(withoutAudit.headers.get("content-disposition"), null);
    assert.deepEqual(await withoutAudit.json(), { data: { status: "failed" } });
    assert.equal(ctx.events.length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-EXP-JOB01 — exporta do início ao fim acima de 10 mil linhas e libera depois da trilha", async () => {
  const count = 10_001;
  const ctx = setup(count);
  const { jobId } = await ctx.jobs.requestExport(actor, { limit: "1", offset: "10" }, "csv");
  assert.deepEqual(await ctx.jobs.getExport(actor, jobId), { status: "queued" });
  assert.deepEqual(ctx.pages, []);
  ctx.setRecorder(async () => {
    assert.deepEqual(await ctx.jobs.getExport(actor, jobId), { status: "queued" });
    assert.equal(ctx.store.get(jobId, actor, "auction_pickups")?.file, undefined);
  });
  await ctx.run();
  const outcome = await ctx.jobs.getExport(actor, jobId);
  assert.ok(outcome?.status === "ready");
  assert.equal(outcome.file.rowCount, count);
  assert.deepEqual(ctx.pages, Array.from({ length: 11 }, (_, index) => index * 1_000));
  const lines = outcome.file.body.toString("utf8").split("\r\n");
  assert.equal(lines.length, count + 2);
  assert.equal(lines[1].split(";")[2], "P000000");
  assert.equal(lines[count].split(";")[2], "P010000");
  assert.equal(lines[count + 1].split(";")[0], "TOTAL");
  assert.doesNotMatch(outcome.file.body.toString("utf8"), /512\.34/);
  assert.equal(ctx.events.length, 1);
  assert.equal(ctx.events[0].rowCount, count);
  assert.equal(ctx.events[0].moneyRestricted, true);
});

function pdfText(value: string): string {
  return "<" + Buffer.from(value, "latin1").toString("hex") + "> Tj";
}

test("T-0606-PDFJOB — usa todas as páginas filtradas, a projeção autorizada e a coluna efetiva", async () => {
  const ctx = setup(1_003);
  ctx.rows[0] = { ...ctx.rows[0], releasedAt: new Date("2026-07-14T15:00:00Z") };
  for (const index of [1, 1_001]) {
    ctx.rows[index] = { ...ctx.rows[index], ownerName: "Dona Exemplo", ownerPartyId: "party-a" };
  }
  ctx.rows[1_002] = { ...ctx.rows[1_002], ownerName: "Pessoa Final", ownerPartyId: "party-b" };
  ctx.rows[2] = { ...ctx.rows[2], ownerName: "  ", ownerPartyId: "party-unprinted" };

  const query = { released_from: "2026-07-15", released_to_exclusive: "2026-07-16", limit: "1", offset: "80" };
  for (const variant of ["default", "chassis", "restricted", "empty"] as const) {
    const authorized = variant !== "restricted";
    const caller = authorized ? personalActor : actor;
    const empty = variant === "empty";
    const nominative = variant === "default";
    ctx.setGrant({ actor: caller, key: "decisao-1" });
    ctx.pages.length = 0;
    const { jobId } = await ctx.jobs.requestExport(caller,
      empty ? { ...query, released_from: "2026-07-16", released_to_exclusive: "2026-07-17" } : query,
      "pdf", { showChassis: variant === "chassis" });
    await ctx.run();
    const result = await ctx.jobs.getExport(caller, jobId);
    assert.ok(result?.status === "ready");
    assert.equal(result.file.rowCount, empty ? 0 : 1_002);
    assert.equal(result.file.contentType, "application/pdf");
    assert.equal(result.file.fileName, "retirados-leilao.pdf");
    const pdf = result.file.body.toString("latin1");
    assert.match(pdf, /^%PDF-/);
    assert.equal(pdf.includes(pdfText("Proprietário")), variant !== "chassis");
    assert.equal(pdf.includes(pdfText("N.Chassi")), variant === "chassis");
    assert.equal(pdf.includes(pdfText("Dona Exemplo")), nominative);
    assert.equal(pdf.includes(pdfText("Pessoa Final")), nominative);
    assert.equal(pdf.includes(pdfText("512.34")), false);
    assert.equal(pdf.includes(pdfText("P000000")), false);
    assert.deepEqual(ctx.pages, empty ? [0] : [0, 1_000]);
    if (!empty) {
      const first = pdf.indexOf(pdfText("P000001"));
      const last = pdf.indexOf(pdfText("P001002"));
      assert.ok(first >= 0 && last > first);
      assert.ok((pdf.match(/\/Type \/Page\b/g) ?? []).length > 1);
      assert.ok(pdf.includes(pdfText("1002")));
    }
    const event = ctx.events.at(-1);
    assert.equal(event?.rowCount, result.file.rowCount);
    assert.equal(event?.personalData, nominative);
    assert.deepEqual(event?.personalPartyIds, nominative ? ["party-a", "party-b"] : []);
    assert.equal(event?.filters.releasedToExclusive?.toISOString(),
      empty ? "2026-07-17T03:00:00.000Z" : "2026-07-16T03:00:00.000Z");
    assert.doesNotMatch(JSON.stringify(event), /Dona Exemplo|Pessoa Final/);
  }
});

test("T-0606-PDFJOB — revogação e falha de trilha mantêm o PDF nominativo indisponível", async () => {
  const ctx = setup();
  ctx.rows[0] = { ...ctx.rows[0], ownerName: "Dona Exemplo", ownerPartyId: "party-a" };
  const grant = { actor: personalActor, key: "decisao-1" };
  ctx.setGrant(grant);
  const revoked = await ctx.jobs.requestExport(personalActor, {}, "pdf");
  ctx.setGrant({ ...grant, actor });
  await ctx.run();
  assert.deepEqual(ctx.pages, []);
  assert.equal(await ctx.jobs.getExport(personalActor, revoked.jobId), null);
  ctx.setGrant(grant);
  assert.deepEqual(await ctx.jobs.getExport(personalActor, revoked.jobId), { status: "failed" });

  const failed = await ctx.jobs.requestExport(personalActor, {}, "pdf");
  let attempts = 0;
  ctx.setRecorder(async (event) => {
    attempts++;
    assert.deepEqual(event.personalPartyIds, ["party-a"]);
    assert.deepEqual(await ctx.jobs.getExport(personalActor, failed.jobId), { status: "queued" });
    assert.equal(ctx.store.get(failed.jobId, personalActor, "auction_pickups")?.file, undefined);
    throw new Error("trilha indisponível");
  });
  await ctx.run();
  assert.equal(attempts, 1);
  assert.deepEqual(await ctx.jobs.getExport(personalActor, failed.jobId), { status: "failed" });
  assert.deepEqual(ctx.events, []);

  const during = await ctx.jobs.requestExport(personalActor, {}, "pdf");
  ctx.setRecorder(async () => { ctx.setGrant({ ...grant, actor }); });
  await ctx.run();
  assert.equal(await ctx.jobs.getExport(personalActor, during.jobId), null);
  ctx.setGrant(grant);
  assert.deepEqual(await ctx.jobs.getExport(personalActor, during.jobId), { status: "failed" });
  assert.equal(ctx.store.get(during.jobId, personalActor, "auction_pickups")?.file, undefined);

  ctx.setRecorder(async () => {});
  const ready = await ctx.jobs.requestExport(personalActor, {}, "pdf");
  await ctx.run();
  assert.equal((await ctx.jobs.getExport(personalActor, ready.jobId))?.status, "ready");
  ctx.setGrant({ ...grant, actor });
  assert.equal(await ctx.jobs.getExport(personalActor, ready.jobId), null);
});

test("T-ADB09b — proprietário sem referência rastreável impede disponibilizar PDF", async () => {
  const ctx = setup();
  ctx.rows[0] = { ...ctx.rows[0], ownerName: "Proprietário sem vínculo" };
  ctx.setGrant({ actor: personalActor, key: "decisao-1" });
  const { jobId } = await ctx.jobs.requestExport(personalActor, {}, "pdf");
  await ctx.run();
  assert.deepEqual(await ctx.jobs.getExport(personalActor, jobId), { status: "failed" });
  assert.deepEqual(ctx.events, []);
});

test("T-EXP-JOB02 — acompanha somente com dono, organização, alcance e autorização atuais", async () => {
  const ctx = setup();
  ctx.setGrant(null);
  await assert.rejects(ctx.jobs.requestExport(actor, {}, "csv"), (error: unknown) =>
    error instanceof AuctionError && error.statusCode === 403);
  ctx.setGrant({ actor, key: "" });
  await assert.rejects(ctx.jobs.requestExport(actor, {}, "csv"), AuctionError);
  assert.deepEqual(ctx.scheduled, []);
  assert.deepEqual(ctx.pages, []);

  const withMoney: AuthenticatedActor = { ...actor, permissions: [...actor.permissions, "reports:money:read"] };
  ctx.setGrant({ actor: withMoney, key: "decisao-1" });
  const { jobId } = await ctx.jobs.requestExport(withMoney, {}, "csv");
  await ctx.run();
  const file = await ctx.jobs.getExport(withMoney, jobId);
  assert.ok(file?.status === "ready");
  assert.match(file.file.body.toString("utf8"), /512\.34/);
  assert.equal(await ctx.jobs.getExport({ ...actor, tenantId: "tenant-b" }, jobId), null);
  assert.equal(await ctx.jobs.getExport({ ...actor, userId: "user-b" }, jobId), null);

  ctx.setGrant({ actor, key: "decisao-1" });
  assert.equal(await ctx.jobs.getExport(withMoney, jobId), null);
  const withPersonal: AuthenticatedActor = { ...withMoney, permissions: [...withMoney.permissions, "parties:read_personal"] };
  ctx.setGrant({ actor: withPersonal, key: "decisao-1" });
  const personalJob = await ctx.jobs.requestExport(withPersonal, {}, "csv");
  await ctx.run();
  assert.equal((await ctx.jobs.getExport(withPersonal, personalJob.jobId))?.status, "ready");
  ctx.setGrant({ actor: withMoney, key: "decisao-1" });
  assert.equal(await ctx.jobs.getExport(withMoney, personalJob.jobId), null);
  ctx.setGrant({ actor: withMoney, key: "decisao-2" });
  assert.equal(await ctx.jobs.getExport(withMoney, jobId), null);
  ctx.setGrant({ actor: withMoney, key: "decisao-1" });
  ctx.setScopes([{ scope_type: "YARD", yard_id: "yard-a" }]);
  assert.equal(await ctx.jobs.getExport(withMoney, jobId), null);
  ctx.setScopes([{ scope_type: "ORGANIZATION" }]);
  ctx.setGrant(null);
  assert.equal(await ctx.jobs.getExport(withMoney, jobId), null);
});

test("T-EXP-JOB03 — revogação antes de executar e falha na trilha deixam o trabalho sem arquivo", async () => {
  const ctx = setup();
  const revoked = await ctx.jobs.requestExport(actor, {}, "csv");
  ctx.setGrant(null);
  await ctx.run();
  assert.deepEqual(ctx.pages, []);
  ctx.setGrant({ actor, key: "decisao-1" });
  assert.deepEqual(await ctx.jobs.getExport(actor, revoked.jobId), { status: "failed" });
  assert.equal(ctx.store.get(revoked.jobId, actor, "auction_pickups")?.file, undefined);

  const failed = await ctx.jobs.requestExport(actor, {}, "xlsx");
  let attempts = 0;
  ctx.setRecorder(async () => {
    attempts++;
    throw new Error("trilha indisponível");
  });
  await ctx.run();
  assert.equal(attempts, 1);
  assert.deepEqual(await ctx.jobs.getExport(actor, failed.jobId), { status: "failed" });
  assert.equal(ctx.store.get(failed.jobId, actor, "auction_pickups")?.file, undefined);
  assert.deepEqual(ctx.events, []);
});

test("T-EXP-JOB04 — armazenamento separa Retirados dos outros relatórios e mantém o TTL", async () => {
  const ctx = setup();
  const billingJob = ctx.store.enqueue(actor.tenantId, actor.userId, "billing");
  assert.equal(await ctx.jobs.getExport(actor, billingJob), null);
  const { jobId } = await ctx.jobs.requestExport(actor, {}, "xlsx");
  assert.equal(ctx.store.get(jobId, actor, "billing"), null);
  await ctx.run();
  const result = await ctx.jobs.getExport(actor, jobId);
  assert.ok(result?.status === "ready");
  assert.equal(result.file.body.subarray(0, 2).toString("ascii"), "PK");
  ctx.advanceTime(15 * 60_000);
  assert.equal(await ctx.jobs.getExport(actor, jobId), null);

  let scheduled = false;
  await new Promise<void>((resolve) => {
    new ImmediateExportExecutor().schedule(async () => {
      scheduled = true;
      resolve();
    });
    assert.equal(scheduled, false);
  });
  assert.equal(scheduled, true);
});
