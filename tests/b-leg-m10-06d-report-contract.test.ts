import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ProcessReportPrint } from "../frontend/src/modules/process-reports/components/ProcessReportPrint.js";
import {
  downloadExport,
  fetchAllProcessMovements,
  fetchAllRemovals,
  fetchProcessMovements,
  fetchRemovals,
} from "../frontend/src/modules/process-reports/process-reports.service.js";
import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import {
  getMemoryProcessReportRepositoryForTests,
  resetProcessReportRuntimeForTests,
} from "../src/modules/reports/report.process.service.js";
import type { ProcessMovementSeed } from "../src/modules/reports/report.process.repository.js";

test("T-06D-02: tela, CSV e folha para PDF têm o mesmo conjunto M13 nas duas rotas", async (t) => {
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const userId = randomUUID();
  const plates = Array.from({ length: 201 }, (_, i) => `ABC${Math.floor(i / 100)}D${String(i % 100).padStart(2, "0")}`);
  const seed = (plate: string, date: string): ProcessMovementSeed => ({
    id: randomUUID(),
    plate,
    enteredAt: new Date(date),
    status: "ACTIVE_CUSTODY",
    yardId,
    yardName: "Pátio sintético",
    unidentified: false,
    brand: "Marca",
    model: "Modelo",
    drv: "DRV",
    driverName: "Condutor sintético",
    ownerName: "Proprietário sintético",
    branchId: null,
    branchName: null,
    uopId: null,
    uopName: null,
    profileId: null,
    profileName: null,
    originAuthority: "PRF",
    vehicleTypeId: null,
    vehicleTypeName: null,
    releasedAtList: [],
    settledAtList: [],
  });
  resetProcessReportRuntimeForTests();
  getMemoryProcessReportRepositoryForTests().setProcesses(tenantId, [
    ...plates.map((plate) => seed(plate, "2026-12-15T12:00:00Z")),
    seed("FOR0A00", "2026-11-15T12:00:00Z"),
  ]);
  const server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())))
    .listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetProcessReportRuntimeForTests();
  });
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL, init?: RequestInit) => {
    const request = new URL(input, origin);
    const headers = new Headers(init?.headers);
    headers.set("x-tenant-id", tenantId);
    headers.set("x-user-id", userId);
    headers.set("x-role", "manager");
    headers.set("x-permissions", "reports:read,reports:export");
    return realFetch(new URL(request.pathname + request.search, origin), { ...init, headers });
  });
  const filters = { from: "2026-12-01", to: "2026-12-31", dateType: "entry", sortBy: "vehicle_plate", sortDir: "asc", limit: 50, offset: 0 } as const;

  for (const [kind, list, print] of [
    ["movements", fetchProcessMovements, fetchAllProcessMovements],
    ["removals", fetchRemovals, fetchAllRemovals],
  ] as const) {
    await t.test(kind, async () => {
      const screenPlates: Array<string | null> = [];
      for (let offset = 0; offset < plates.length; offset += filters.limit) {
        const screen = await list({ ...filters, offset });
        assert.equal(screen.pagination.total, plates.length);
        screenPlates.push(...screen.items.map(({ plate }) => plate));
      }
      assert.deepEqual([...screenPlates].sort(), plates);

      const csv = await downloadExport(kind, filters, "csv");
      const lines = (await csv.blob.text()).replace(/^\ufeff/, "").trimEnd().split("\r\n");
      assert.equal(lines.at(-1)?.split(";")[1], String(screenPlates.length));
      assert.deepEqual(lines.slice(1, -1).map((line) => line.split(";")[0]), screenPlates);

      const report = await print(filters);
      const html = renderToStaticMarkup(createElement(ProcessReportPrint, {
        kind, title: "Relatório", ...report,
      }));
      const printedPlates = [...html.matchAll(/<tr><td[^>]*>([A-Z]{3}\d[A-Z]\d{2})<\/td>/g)]
        .map(([, plate]) => plate);
      assert.deepEqual(printedPlates, screenPlates);
      assert.match(html, /Total de Veículos<\/strong>: 201<\/p>/);
    });
  }

  await t.test("as duas folhas avisam sobre o teto de 2.000 somente quando há truncamento", async () => {
    const allPlates = Array.from({ length: 2001 }, (_, i) =>
      `ABC${Math.floor(i / 260)}${String.fromCharCode(65 + Math.floor((i % 260) / 10))}0${i % 10}`,
    );
    const latestEntry = Date.parse("2026-12-15T12:00:00Z");
    const processes = allPlates.map((plate, index) =>
      seed(plate, new Date(latestEntry - index * 1000).toISOString()),
    );
    getMemoryProcessReportRepositoryForTests().setProcesses(tenantId, processes);

    for (const [kind, print] of [
      ["movements", fetchAllProcessMovements],
      ["removals", fetchAllRemovals],
    ] as const) {
      const report = await print(filters);
      assert.equal(report.rows.length, 2000, kind);
      assert.deepEqual(report.rows.map(({ plate }) => plate), allPlates.slice(0, 2000), kind);
      assert.equal(report.totalVehicles, allPlates.length, kind);
      const html = renderToStaticMarkup(createElement(ProcessReportPrint, {
        kind, title: "Relatório", ...report,
      }));
      assert.match(html, /Impressão limitada às primeiras 2\.000 linhas\./, kind);
    }

    getMemoryProcessReportRepositoryForTests().setProcesses(tenantId, processes.slice(0, 2000));
    for (const [kind, print] of [
      ["movements", fetchAllProcessMovements],
      ["removals", fetchAllRemovals],
    ] as const) {
      const report = await print(filters);
      assert.equal(report.rows.length, 2000, kind);
      assert.equal(report.totalVehicles, 2000, kind);
      const html = renderToStaticMarkup(createElement(ProcessReportPrint, { kind, title: "Relatório", ...report }));
      assert.equal(html.includes("Impressão limitada"), false, `${kind}: 2.000 linhas completas não devem mostrar aviso de corte`);
    }
  });
});
