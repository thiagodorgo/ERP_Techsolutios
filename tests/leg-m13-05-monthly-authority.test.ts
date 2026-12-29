import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { MonthlyAuthorityService, type MonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
import { projectMonthlyAuthorityRow } from "../src/modules/reports/monthly-authority.types.js";
import { createReportRouter } from "../src/modules/reports/report.routes.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";

const tenantId = randomUUID();
const userId = randomUUID();
const permissions = ["reports:read", "reports:money:read", "reports:export", "parties:read_personal", "fiscal_documents:read"] as const;
const actor: ReportActor = { tenantId, userId, permissions, roles: ["manager"], explicitPermissions: false };
const period = { from: "2026-11-01", through: "2026-11-30" };
const filters = { month: "2026-11", dateMode: "both" } as const;

const fixtures = [
  { marker: true, plate: "VERD", released: 1, inYard: 0, cents: 1000n },
  { marker: false, plate: "FALSO", released: 0, inYard: 1, cents: 2000n },
  { marker: null, plate: "DESCONHECIDO", released: 0, inYard: 1, cents: 4000n },
];

const scopeKey: MonthlyAuthoritySource["scopeKey"] = async (access) => access.kind === "console"
  ? JSON.stringify(access.actor.permissions.slice().sort())
  : JSON.stringify(access.context.unitIds.slice().sort());

const source: MonthlyAuthoritySource = {
  scopeKey,
  async read(access, query, selection) {
    assert.equal(access.kind, "console");
    const chosen = fixtures.filter((row) => query.transferredFromPreviousAgreement === undefined || row.marker === query.transferredFromPreviousAgreement);
    const rows = chosen.map(({ plate, cents }) => projectMonthlyAuthorityRow({
      plate, receivedAmount: cents,
      ownerDocument: access.actor.permissions.includes("parties:read_personal") ? "00000000000" : null,
      fiscalNumber: access.actor.permissions.includes("fiscal_documents:read") ? "0000001" : null,
    }, "America/Sao_Paulo"));
    return {
      period, scopeKey: await scopeKey(access, query), total: chosen.length, coverage: {},
      rows: selection && "offset" in selection ? rows.slice(selection.offset, selection.offset + selection.limit) : rows,
      totals: chosen.reduce((sum, row) => ({
        collected: sum.collected + 1, released: sum.released + row.released, inYard: sum.inYard + row.inYard,
        receivedCents: sum.receivedCents + row.cents,
      }), { collected: 0, released: 0, inYard: 0, receivedCents: 0n }),
    };
  },
};

test("T-MO-02/06 console filtra competência e convênio igualmente no JSON e XLSX", async (t) => {
  const service = new MonthlyAuthorityService(source, async () => actor);
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createReportRouter(undefined, undefined, undefined, undefined, async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const root = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v1/reports/monthly-authority-information";
  const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: "fixture@example.test", roles: ["manager"], session_id: randomUUID() });
  const headers = { authorization: "Bearer " + token };

  for (const [query, expectedPlates, expectedTotals] of [
    ["", ["VERD", "FALSO", "DESCONHECIDO"], [3, 1, 2, "70,00"]],
    ["&transferredFromPreviousAgreement=true", ["VERD"], [1, 1, 0, "10,00"]],
    ["&transferredFromPreviousAgreement=false", ["FALSO"], [1, 0, 1, "20,00"]],
  ] as const) {
    const url = "?month=2026-11&limit=1" + query;
    const list = await fetch(root + url, { headers });
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("cache-control"), "private, no-store");
    const { data } = await list.json();
    const { collected, released, inYard, receivedAmount } = data.totals;
    assert.deepEqual([collected, released, inYard, receivedAmount], expectedTotals);
    assert.equal(data.total, expectedPlates.length);
    assert.deepEqual(data.items.map(({ plate }: { plate: string }) => plate), expectedPlates.slice(0, 1));
    const file = await fetch(root + "/export" + url, { headers });
    assert.equal(file.status, 200);
    const workbook = readXlsx(Buffer.from(await file.arrayBuffer())).rows;
    assert.deepEqual(workbook.slice(4, 4 + expectedPlates.length).map((row) => row.cells[0]?.text), expectedPlates);
    const totals = workbook.slice(4 + expectedPlates.length, 8 + expectedPlates.length).map((row) => row.cells.find(({ column }) => column === "E")?.text);
    assert.deepEqual(totals, expectedTotals.map(String));
  }

  const restricted = { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": "reports:read" };
  assert.equal((await fetch(root + "?month=2026-11", { headers: restricted })).status, 403);
  assert.equal((await fetch(root + "/export?month=2026-11", { headers: { ...restricted, "x-permissions": "reports:read,reports:money:read" } })).status, 403);
});

test("T-MO-11/12 M-MO-09 jobs revalidam dono e os dois gates separadamente", async () => {
  for (const gate of ["parties:read_personal", "fiscal_documents:read"] as const) {
    for (const revokeBefore of [true, false]) {
      let current = actor;
      let run: (() => Promise<void>) | undefined;
      const service = new MonthlyAuthorityService(source, async () => current, undefined, {
        schedule(task) { run = task; },
      }, 0);
      const job = await service.exportConsole(actor, randomUUID(), filters);
      assert.equal(job.status, 202);
      assert.ok(job.jobId && run);
      await assert.rejects(service.getExport({ kind: "console", actor: { ...actor, userId: randomUUID() } }, job.jobId), { statusCode: 404 });
      if (!revokeBefore) {
        await run();
        const ready = await service.getExport({ kind: "console", actor }, job.jobId);
        assert.ok(ready.file);
        const row = readXlsx(ready.file.body).rows[4];
        assert.equal(row?.cells.find(({ column }) => column === "L")?.text, "00000000000");
        assert.equal(row?.cells.find(({ column }) => column === "AF")?.text, "0000001");
      }
      current = { ...actor, permissions: permissions.filter((permission) => permission !== gate) };
      if (revokeBefore) await run();
      await assert.rejects(service.getExport({ kind: "console", actor: current }, job.jobId), { statusCode: 404 });
      const list = await service.list({ kind: "console", actor: current }, filters, { offset: 0, limit: 1 });
      assert.equal(gate === "parties:read_personal" ? list.items[0]?.ownerDocument : list.items[0]?.fiscalNumber, null);
    }
  }
});

test("T-MO-12 10.000 é síncrono e 10.001 agenda geração em segundo plano", async () => {
  let size = 10000;
  let task: (() => Promise<void>) | undefined;
  const row = projectMonthlyAuthorityRow({ plate: "FIXTURE" }, "America/Sao_Paulo");
  const service = new MonthlyAuthorityService({
    scopeKey,
    async read(access, query, selection) {
      const snapshot = await source.read(access, query, selection);
      const skip = selection && "syncLimit" in selection && size > selection.syncLimit;
      return { ...snapshot, total: size, rows: skip ? [] : Array.from({ length: size }, () => row) };
    },
  }, async () => actor, undefined, { schedule(run) { task = run; } });
  const sync = await service.exportConsole(actor, randomUUID(), filters);
  assert.equal(sync.status, 200);
  assert.equal(sync.file?.rowCount, 10000);
  assert.equal(task, undefined);
  size++;
  const job = await service.exportConsole(actor, randomUUID(), filters);
  assert.equal(job.status, 202);
  assert.ok(job.jobId && task);
  const scheduled: () => Promise<void> = task;
  await scheduled();
  const done = await service.getExport({ kind: "console", actor }, job.jobId);
  assert.equal(done.file?.rowCount, 10001);
});
