import assert from "node:assert/strict";
import test from "node:test";

import { AuctionPickupExportJobs } from "../src/modules/auction/auction-pickup-report.jobs.js";
import type { AuctionPickupReportRepository } from "../src/modules/auction/auction-pickup-report.repository.js";
import { AuctionPickupReportService } from "../src/modules/auction/auction-pickup-report.service.js";
import type { AuctionPickupReportRow } from "../src/modules/auction/auction-pickup-report.types.js";
import { AuctionError } from "../src/modules/auction/auction.types.js";
import type { PersistedUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { ExportJobStore, ImmediateExportExecutor } from "../src/modules/reports/report.export-jobs.js";

const actor: AuthenticatedActor = {
  tenantId: "tenant-a", userId: "user-a", roles: [],
  permissions: ["impound:read", "screen:patios.auctions"], explicitPermissions: true,
};

function setup(count = 1) {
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
    async list(_tenantId, _scope, { limit, offset }) {
      return { items: rows.slice(offset, offset + limit), total: rows.length, summary };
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
  const jobs = new AuctionPickupExportJobs(report, { async resolve() { return grant; } }, async (event) => {
    await record(event);
    events.push(event);
  }, store, { schedule(task) { scheduled.push(task); } });

  return {
    jobs, pages, events, scheduled, store,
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