import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { readXlsx } from "../src/modules/auction/auction-result-xlsx.js";
import { getMemoryAuthorityCredentialRepository } from "../src/modules/authority/authority-credential.repository.js";
import { hashPassword } from "../src/modules/authority/authority-password.js";
import { createAuthorityPortalRouter } from "../src/modules/authority/authority-portal.routes.js";
import { AuthorityReportService } from "../src/modules/authority/authority-report.service.js";
import { getMemoryAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { AntiAbuse, AUTHORITY_ANTI_ABUSE_DEFAULTS, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";
import { MonthlyAuthorityService, type MonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
import { projectMonthlyAuthorityRow } from "../src/modules/reports/monthly-authority.types.js";
import { createMemoryNotificationEdictService } from "../src/modules/reports/notification-edict.service.js";
import { createPortalApp } from "../src/portal-app.js";

test("T-MO-08/11/12 portal usa credencial e descendentes também no XLSX e no job", async (t) => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const unitRepo = getMemoryAuthorityUnitRepository();
  const credentials = getMemoryAuthorityCredentialRepository();
  const root = await unitRepo.create({ tenantId, kind: "ORGAO", name: "Órgão", parentUnitId: null, defaultYardId: null, createdBy: null });
  const child = await unitRepo.create({ tenantId, kind: "DELEGACIA", name: "Unidade", parentUnitId: root.id, defaultYardId: null, createdBy: null });
  const sibling = await unitRepo.create({ tenantId, kind: "ORGAO", name: "Outro órgão", parentUnitId: null, defaultYardId: null, createdBy: null });
  const sessionSecret = "monthly-portal-test-only-session-secret";
  const hash = await hashPassword("fixture-password", { N: 2 ** 10, r: 8, p: 1, keylen: 32 });
  async function createCredential(unitId: string | null) {
    const credential = await credentials.create({
      tenantId, authorityName: "Órgão", username: "mensal-" + randomUUID().slice(0, 8),
      passwordHash: hash, authorityUnitId: unitId, createdBy: null,
    });
    const token = await signAuthoritySession({ credentialId: credential.id }, { secret: sessionSecret });
    return { id: credential.id, headers: { authorization: "Bearer " + token } };
  }

  const authorized = await createCredential(root.id);
  const another = await createCredential(root.id);
  const withoutUnit = await createCredential(null);
  const independent = [{ unit: child.id, plate: "FILHA" }, { unit: sibling.id, plate: "OUTRO" }];
  const scopeKey: MonthlyAuthoritySource["scopeKey"] = async (access) => {
    assert.equal(access.kind, "portal");
    assert.equal(access.tenantId, tenantId);
    return JSON.stringify([...access.context.unitIds].sort());
  };
  const tasks: (() => Promise<void>)[] = [];
  const monthly = new MonthlyAuthorityService({
    scopeKey,
    async read(access, filters, page) {
      assert.equal(access.kind, "portal");
      const allowed = independent.filter(({ unit }) => access.context.unitIds.includes(unit)
        && (filters.yardId === undefined || filters.yardId === yardId));
      const rows = allowed.map(({ plate }) => projectMonthlyAuthorityRow({ plate, fiscalNumber: "000001" }, "America/Sao_Paulo"));
      return {
        period: { from: "2026-11-01", through: "2026-11-30" }, scopeKey: await scopeKey(access, filters),
        total: rows.length, rows: page && "limit" in page ? rows.slice(page.offset, page.offset + page.limit) : rows,
        totals: { collected: rows.length, released: 0, inYard: rows.length, receivedCents: 0n }, coverage: {},
      };
    },
  }, async () => null, undefined, { schedule(task) { tasks.push(task); } }, 0);

  const reports = new AuthorityReportService({
    tenantId, credentials, units: unitRepo, accessLog: new InMemoryPortalAccessLogRepository(),
    antiAbuse: new AntiAbuse({
      ...AUTHORITY_ANTI_ABUSE_DEFAULTS,
      readBucket: { capacity: 100, refillTokens: 100, refillIntervalMs: 60_000 },
    }),
    logSecret: "monthly-portal-test-only-log-secret", sessionSecret, minLatencyMs: 0,
    edicts: createMemoryNotificationEdictService(), monthlyInformation: async () => monthly,
  });
  const router = createAuthorityPortalRouter(undefined, undefined, undefined, undefined, undefined, undefined, async () => reports);
  const server = createPortalApp({ authorityRouter: router }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/portal/v1/authority";
  const report = base + "/reports/monthly-information";
  const query = "?month=2026-11";
  assert.equal((await fetch(report + query)).status, 401);
  const listed = await fetch(report + query + "&yardId=" + yardId, authorized);
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("cache-control"), "private, no-store");
  const { data } = await listed.json();
  assert.deepEqual(data.items.map(({ plate }: { plate: string }) => plate), ["FILHA"]);
  assert.equal(data.totals.collected, 1);
  const { ownerName, ownerDocument, driverName, driverDocument, fiscalNumber } = data.items[0];
  assert.deepEqual([ownerName, ownerDocument, driverName, driverDocument, fiscalNumber], [null, null, null, null, "000001"]);
  for (const request of [
    fetch(report + query, withoutUnit),
    fetch(report + query + "&yardId=" + randomUUID(), authorized),
  ]) {
    const empty = await request;
    assert.equal(empty.status, 200);
    assert.deepEqual((await empty.json()).data.items, []);
  }
  assert.equal((await fetch(report + query + "&tenant_id=" + tenantId, authorized)).status, 400);
  assert.equal((await fetch(base + "/reports/notification-edicts" + query, authorized)).status, 200);

  const exportResponse = await fetch(report + "/export" + query, authorized);
  assert.equal(exportResponse.status, 202);
  const job = report + "/exports/" + (await exportResponse.json()).data.export_job_id;
  assert.equal((await fetch(job, another)).status, 404);
  const task = tasks.shift();
  assert.ok(task);
  await task();
  const result = await fetch(job, authorized);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  const rows = readXlsx(Buffer.from(await result.arrayBuffer())).rows;
  assert.equal(rows[4]?.cells[0]?.text, "FILHA");
  for (const column of ["K", "L", "M", "N"]) {
    assert.equal(rows[4]?.cells.find((cell) => cell.column === column)?.text ?? "", "");
  }
  assert.equal(rows[4]?.cells.find(({ column }) => column === "AF")?.text, "000001");
  assert.match(rows.at(-1)?.cells[0]?.text ?? "", /aguardam autorização/);
  await credentials.updateStatus(tenantId, authorized.id, "SUSPENDED");
  assert.equal((await fetch(job, authorized)).status, 401);
});
