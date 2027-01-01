import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createReportRouter } from "../src/modules/reports/report.routes.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import { ReportError, type FinancialResultEffect, type FinancialResultQuery, type FinancialResultSnapshot, type ReportActor } from "../src/modules/reports/report.types.js";

test("T-A01 Resultado exige as duas permissões antes de resolver o serviço", async () => {
  let resolved = 0;
  const app = express();
  app.use("/api/v1", createReportRouter(async () => { resolved++; throw new Error("must_not_resolve"); }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    for (const permissions of ["reports:read", "reports:money:read", ""]) {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/financial-result?competencia=2026-12`, {
        headers: { "x-tenant-id": "11111111-1111-4111-8111-111111111111", "x-user-id": "22222222-2222-4222-8222-222222222222", "x-role": "tenant_admin", "x-permissions": permissions || "audit.read" },
      });
      assert.equal(response.status, 403, permissions);
    }
    assert.equal(resolved, 0);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("T-A10 Resultado sem fonte canônica responde 503, nunca resultado vazio", async () => {
  const app = express();
  app.use("/api/v1", createReportRouter());
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/financial-result`;
  const headers = { "x-tenant-id": "11111111-1111-4111-8111-111111111111", "x-user-id": "22222222-2222-4222-8222-222222222222", "x-role": "tenant_admin", "x-permissions": "reports:read,reports:money:read" };
  try {
    for (const query of ["competencia=2026-13", "competencia=2026-12&yard_id=invalid", "competencia=2026-12&tenant_id=another", "competencia=2026-12&competence=2026-11", "competencia=2026-12&currency=invalid", "competencia=2026-12&competencia=2026-11"]) {
      const response = await fetch(`${url}?${query}`, { headers });
      assert.equal(response.status, 400, query);
    }
    const response = await fetch(`${url}?competencia=2026-12`, { headers });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const body = await response.json();
    assert.equal(body.error.reason, "financial_result_not_ready");
    assert.equal(body.data, undefined);
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

const org = "11111111-1111-4111-8111-111111111111";
const branch = "33333333-3333-4333-8333-333333333333";
const yard = "44444444-4444-4444-8444-444444444444";
const otherYard = "55555555-5555-4555-8555-555555555555";
const actor: ReportActor = { tenantId: org, userId: "22222222-2222-4222-8222-222222222222", roles: ["finance"], permissions: ["reports:read", "reports:money:read"], explicitPermissions: true };
const filters = { competence: "2026-12", currency: "BRL" };
const effect = (key: string, over: Partial<FinancialResultEffect> = {}): FinancialResultEffect => ({ key, kind: "daily", cents: 10n, tenantId: org, yardId: yard, branchId: branch, competence: "2026-12", currency: "BRL", source: "live", ...over });

test("T-A08/T-A09/T-A10 serviço aplica o alcance, a competência e a filial antes de somar", async () => {
  let query: FinancialResultQuery | undefined;
  const snapshot: FinancialResultSnapshot = {
    ready: true, yardIds: [yard, otherYard], expectedNetCents: 10n,
    policy: { classifyCost: () => undefined, isAuctionReceived: () => false },
    effects: [effect("yes"), effect("other-org", { tenantId: "other" }), effect("other-month", { competence: "2026-11" }), effect("other-currency", { currency: "USD" }), effect("other-branch", { branchId: "other", yardId: otherYard })],
  };
  const repository = Object.assign(new InMemoryReportRepository(), { async readFinancialResult(input: FinancialResultQuery) { query = input; return snapshot; } });
  for (const reach of [{ scope_type: "YARD", yard_id: yard }, { scope_type: "BRANCH", branch_id: branch }]) {
    const service = new ReportService(repository, { async listByUserForTenant() { return [reach]; } });
    const result = await service.listFinancialResult(actor, filters);
    assert.equal(query?.tenantId, org);
    assert.equal(query?.organizationWide, false);
    assert.equal(result.totals.netResult, "0.10");
    assert.equal(result.close.matches, true);
    assert.equal(result.lineage.liveRows, 1);
    assert.equal(JSON.stringify(result).includes("other-org"), false);
    assert.deepEqual(Object.keys(result).sort(), ["close", "competence", "currency", "held", "lineage", "rows", "status", "totals"]);
    assert.ok(result.rows.every((row) => Object.keys(row).sort().join("|") === "amount|code|group|label"));
  }
  const service = new ReportService(repository, { async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; } });
  assert.equal((await service.listFinancialResult(actor, { ...filters, branchId: branch })).totals.netResult, "0.10");
});

test("T-A01/T-A10 serviço também nega permissão ou filtro alheio sem ler a fonte", async () => {
  let reads = 0;
  const repository = Object.assign(new InMemoryReportRepository(), { async readFinancialResult(): Promise<FinancialResultSnapshot> { reads++; return { ready: false }; } });
  const service = new ReportService(repository, { async listByUserForTenant() { return [{ scope_type: "YARD", yard_id: yard }]; } });
  for (const permission of ["reports:read", "reports:money:read"]) {
    await assert.rejects(service.listFinancialResult({ ...actor, permissions: actor.permissions.filter((key) => key !== permission) }, filters), (error: unknown) => error instanceof ReportError && error.statusCode === 403);
  }
  await assert.rejects(service.listFinancialResult(actor, { ...filters, yardId: otherYard }), (error: unknown) => error instanceof ReportError && error.statusCode === 403);
  assert.equal(reads, 0);
  await assert.rejects(new ReportService(repository).listFinancialResult(actor, filters), (error: unknown) => error instanceof ReportError && error.statusCode === 503);
  await assert.rejects(new ReportService(repository, { async listByUserForTenant() { return []; } }).listFinancialResult(actor, filters), (error: unknown) => error instanceof ReportError && error.statusCode === 403);
  assert.equal(reads, 0);
  await assert.rejects(service.listFinancialResult(actor, filters), (error: unknown) => error instanceof ReportError && error.statusCode === 503);
  assert.equal(reads, 1);
});
