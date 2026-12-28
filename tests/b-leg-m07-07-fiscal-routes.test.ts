import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { screensForOperation } from "../src/modules/navigation/screen-access.registry.js";

const tenantId = randomUUID(), yardId = randomUUID(), otherYardId = randomUUID(), documentId = randomUUID();
const actor = { tenantId, userId: randomUUID(), roles: [], permissions: ["fiscal_documents:read"] };

test("T-05 impressão por ID só permite estados finais e oculta outro pátio", async () => {
  let row = { id: documentId, tenantId, yardId, status: "CONFIRMED", externalId: "issuer-id", providerCode: "OTHER", issuerSettingId: randomUUID() };
  const service = new FiscalDocumentService(
    { findById: async (tenant: string, id: string) => tenant === row.tenantId && id === row.id ? row : undefined } as never,
    {} as never, {} as never,
    { assertAccess: async (_actor: unknown, yard: string) => { if (yard !== yardId) throw new Error("forbidden"); } } as never,
    { fetchPdf: async () => ({ bytes: Buffer.from("%PDF-1.4\n%%EOF") }) } as never,
  );
  const print = () => service.fetchPdfById(actor, documentId);
  assert.equal((await print()).document.id, documentId);
  row = { ...row, status: "CANCELLED" };
  assert.equal((await print()).document.status, "CANCELLED");
  row = { ...row, status: "PROCESSING" };
  await assert.rejects(print, (error: any) => error.statusCode === 409);
  row = { ...row, status: "CONFIRMED", yardId: otherYardId };
  await assert.rejects(print, (error: any) => error.statusCode === 404);
  row = { ...row, yardId, tenantId: randomUUID() };
  await assert.rejects(print, (error: any) => error.statusCode === 404);
});

test("T-06 relatório preserva filtro e recusa mais de 100 documentos", async () => {
  let count = 100;
  let query: any;
  const service = new FiscalDocumentService(
    { listPaginated: async (_tenant: string, value: unknown) => { query = value; return { items: [], summary: {}, totalAmountCents: 250, pagination: { totalItems: count } }; } } as never,
    {} as never, {} as never,
    { resolveAccessScope: async () => ({ organizationWide: false, yardIds: new Set([yardId]) }) } as never,
  );
  assert.equal((await service.reportFiscalDocuments(actor, { status: "CONFIRMED" })).totalAmountCents, 250);
  assert.equal(query.status, "CONFIRMED");
  assert.deepEqual(query.scopeYardIds, [yardId]);
  assert.equal(query.pageSize, 100);
  count = 101;
  await assert.rejects(() => service.reportFiscalDocuments(actor, {}), (error: any) => error.reason === "report_limit_exceeded");
});

test("T-P2-A as três rotas estão ligadas à tela fiscal", () => {
  for (const path of ["/api/v1/fiscal/documents", "/api/v1/fiscal/documents/report", "/api/v1/fiscal/documents/:id/print"]) {
    assert.ok(screensForOperation("GET", path, { routeTemplate: true }).some((screen) => screen.id === "finance.fiscalDocuments"), path);
  }
});

test("T-07 rotas exigem tela e relatório também exige exportação", async () => {
  const express = (await import("express")).default;
  const { createFiscalRouter } = await import("../src/modules/fiscal/fiscal.routes.js");
  const app = express();
  let permissions: string[] = [];
  let reportCalls = 0;
  const service = {
    listFiscalDocuments: async () => ({ items: [], summary: {}, pagination: {}, totalAmountCents: 0 }),
    reportFiscalDocuments: async () => { reportCalls++; return { items: [{ id: documentId, processId: randomUUID(), chargeId: randomUUID(), yardId, documentType: "NFSE", status: "CONFIRMED", isStuck: false, totalAmount: "2.59", currency: "BRL", recipientRole: "OWNER", number: "1", issuedAt: new Date("2026-12-01T10:00:00.000Z") }], pagination: { totalItems: 1 }, totalAmountCents: 259 }; },
    fetchPdfById: async () => ({ document: { id: documentId, status: "CONFIRMED" }, file: { body: Buffer.from("%PDF-1.4\n%%EOF"), fileName: "nota.pdf" } }),
  };
  app.use((request, _response, next) => { request.actor = { userId: actor.userId, tenantId, roles: ["manager"], authType: "jwt" } as never; next(); });
  app.use("/api/v1", createFiscalRouter(async () => ({} as never), async () => service as never, async () => ({ roles: ["manager"], permissions: permissions as never, deniedPermissions: [] })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/api/v1/fiscal/documents`;
    const reportPermissions = ["fiscal_documents:read", "reports:read", "reports:money:read", "reports:export"];
    permissions = reportPermissions;
    assert.equal((await fetch(base)).status, 403);
    assert.equal((await fetch(`${base}/${documentId}/print`)).status, 403);
    assert.equal((await fetch(`${base}/report`)).status, 403);
    permissions = ["fiscal_documents:read", "screen:finance.fiscalDocuments", "reports:read", "reports:money:read"];
    assert.equal((await fetch(`${base}/report`)).status, 403);
    assert.equal(reportCalls, 0);
    permissions = [...reportPermissions, "screen:finance.fiscalDocuments"];
    const response = await fetch(`${base}/report?status=CONFIRMED`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const body = await response.json() as { data: { filters: { status: string }; total_amount_cents: number; items: { amount_cents: number }[]; generated_at: string } };
    assert.equal(body.data.filters.status, "CONFIRMED");
    assert.equal(body.data.total_amount_cents, 259);
    assert.equal(body.data.items[0]?.amount_cents, 259);
    assert.ok(Number.isFinite(Date.parse(body.data.generated_at)));
    assert.equal(reportCalls, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
