import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { ProcessSheetReport } from "../src/modules/reports/report.process-sheet.js";

test("T-DFE-08 HTTP todos os papéis: planilha e download exigem a concessão completa; relatório comum não muda", async () => {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const tenantId = randomUUID();
  const userId = randomUUID();
  const get = (path: string, permissions: string, role = "manager") => fetch(`${base}${path}`, { headers: {
    "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role, "x-permissions": permissions,
  } });
  try {
    assert.equal((await get("/impound-processes", "impound:read")).status, 200);
    const exportPath = "/reports/process-movements/export?profile=process_sheet&format=csv";
    const grants = "impound:read,screen:reports.processMovements,reports:read,reports:export";
    const file = await get(exportPath, grants);
    assert.equal(file.status, 200);
    assert.equal((await file.text()).replace(/^\ufeff/, "").split("\r\n")[0]!.split(";").length, 14);
    assert.equal((await get(exportPath, "reports:read,reports:export")).status, 403);
    const job = `/reports/process-movements/exports/${randomUUID()}?profile=process_sheet`;
    assert.equal((await get(job, grants)).status, 404, "a concessão completa alcança o download; job ausente continua ausente");
    assert.equal((await get(job, "reports:read,reports:export")).status, 403);
    const allowed = ["super_admin", "tenant_admin", "manager", "platform_admin", "legacy_consultation",
      "legacy_management_consultation", "legacy_yard_operator", "legacy_release_operator", "legacy_yard_supervisor",
      "legacy_unit_manager", "legacy_unit_authority_manager"].sort();
    const actual: string[] = [];
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      const response = await get(exportPath, permissions.join(","), role);
      const download = await get(job, permissions.join(","), role);
      if (allowed.includes(role)) {
        assert.equal(response.status, 200, `${role}: geração`);
        assert.equal(download.status, 404, `${role}: download autorizado, job inexistente`);
        actual.push(role);
      } else {
        assert.equal(response.status, 403, `${role}: geração`);
        assert.equal(download.status, 403, `${role}: download`);
      }
    }
    assert.deepEqual(actual.sort(), allowed);
    for (const permissions of ["impound:read", "impound:read,screen:reports.processMovements,reports:read",
      "impound:read,screen:reports.processMovements,reports:export", "impound:read,reports:yard_in_out",
      "screen:reports.processMovements,reports:yard_in_out", "impound:read,reports:read,reports:export"]) {
      assert.equal((await get(exportPath, permissions)).status, 403, permissions);
      assert.equal((await get(job, permissions)).status, 403, permissions);
    }
    assert.equal((await get("/reports/process-movements/export?format=csv", "impound:read")).status, 403);
    assert.equal((await get("/reports/process-movements/export?format=csv", "reports:read")).status, 403);
    assert.equal((await get("/reports/process-movements/export?format=csv", "reports:read,reports:export")).status, 200);
    // Confere o portão da rota independentemente da segunda conferência no serviço.
    const request = ProcessSheetReport.prototype.request;
    const download = ProcessSheetReport.prototype.get;
    let calls = 0;
    ProcessSheetReport.prototype.request = async () => { calls++; return { status: 202, jobId: randomUUID() }; };
    ProcessSheetReport.prototype.get = async () => { calls++; return { status: 202, jobId: randomUUID() }; };
    try {
      assert.equal((await get(exportPath, grants)).status, 202);
      assert.equal((await get(job, grants)).status, 202);
      assert.equal(calls, 2);
      const withoutExport = "impound:read,screen:reports.processMovements,reports:read";
      assert.equal((await get(exportPath, withoutExport)).status, 403);
      assert.equal((await get(job, withoutExport)).status, 403);
      assert.equal(calls, 2, "a rota recusa antes do serviço");
    } finally {
      ProcessSheetReport.prototype.request = request;
      ProcessSheetReport.prototype.get = download;
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
