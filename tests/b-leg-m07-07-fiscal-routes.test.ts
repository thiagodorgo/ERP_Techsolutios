import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { FiscalDocumentService } from "../src/modules/fiscal/fiscal-document.service.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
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

test("T-08 PDF e erros não publicam dados privados do emissor", async (t) => {
  const { default: express } = await import("express");
  const { createFiscalRouter } = await import("../src/modules/fiscal/fiscal.routes.js");
  const app = express();
  const externalId = "https://issuer.invalid/private-bucket/storage-key?token=fixture-private-token";
  const privateFields = /issuer\.invalid|private-bucket|storage-key|fixture-private-token/;
  const pdf = Buffer.from("%PDF-1.4\n%%EOF");
  let upstreamFailure = false;
  const service = new FiscalDocumentService(
    { findById: async (tenant: string, id: string) => tenant === tenantId && id === documentId
      ? { id, tenantId, yardId, status: "CONFIRMED", externalId, issuerSettingId: randomUUID() } : undefined } as never,
    {} as never, {} as never, { assertAccess: async () => undefined } as never,
    { fetchPdf: async () => {
      if (upstreamFailure) throw new Error(externalId);
      return { bytes: pdf };
    } } as never,
  );
  const logs: unknown[] = [];
  app.use((request, _response, next) => {
    request.actor = { userId: actor.userId, tenantId, roles: ["manager"], authType: "jwt" } as never;
    request.log = { warn: (...args: unknown[]) => logs.push(args), error: (...args: unknown[]) => logs.push(args) } as never;
    next();
  });
  app.use("/api/v1", createFiscalRouter(async () => ({} as never), async () => service,
    async () => ({ roles: ["manager"], permissions: ["fiscal_documents:read"], deniedPermissions: [] })));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/api/v1/fiscal/documents`;
  const request = (id: string) => fetch(`${base}/${id}/print`);
  const success = await request(documentId);
  assert.equal(success.status, 200);
  assert.equal(success.headers.get("content-type"), "application/pdf");
  assert.equal(success.headers.get("cache-control"), "private, no-store");
  assert.doesNotMatch(JSON.stringify([...success.headers]), privateFields);
  assert.deepEqual(Buffer.from(await success.arrayBuffer()), pdf);

  upstreamFailure = true;
  for (const response of [await request(documentId), await request(randomUUID())]) {
    assert.equal(response.ok, false);
    assert.doesNotMatch(JSON.stringify([...response.headers]), privateFields);
    assert.doesNotMatch(await response.text(), privateFields);
  }
  assert.doesNotMatch(JSON.stringify(logs), privateFields);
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

test("T-02/T-06 lista, resumo e relatório recusam parâmetros escalares repetidos antes da consulta", async () => {
  let reads = 0;
  const service = new FiscalDocumentService(
    { listPaginated: async () => {
      reads++;
      return { items: [], pagination: { totalItems: 0 }, totalAmountCents: 0 };
    }, listDailyTotals: async () => {
      reads++;
      return [];
    } } as never,
    {} as never, {} as never,
    { resolveAccessScope: async () => ({ organizationWide: false, yardIds: new Set([yardId]) }) } as never,
  );
  const repeatedFilters = [
    { status: ["CONFIRMED", "REJECTED"] },
    { yard_id: [yardId, otherYardId] },
    { archived: ["true", "false"] },
    { page: ["1", "2"] },
    { page_size: ["12", "12"] },
  ];
  for (const filters of repeatedFilters) {
    for (const read of [
      () => service.listFiscalDocuments(actor, filters),
      () => service.dailyFiscalDocuments(actor, filters),
      () => service.reportFiscalDocuments(actor, filters),
    ]) {
      await assert.rejects(read, { statusCode: 422, reason: "list_query_invalid" }, JSON.stringify(filters));
    }
  }
  assert.equal(reads, 0);
});

test("T-P2-A as três rotas estão ligadas à tela fiscal", () => {
  for (const path of ["/api/v1/fiscal/documents", "/api/v1/fiscal/documents/report", "/api/v1/fiscal/documents/:id/print"]) {
    assert.ok(screensForOperation("GET", path, { routeTemplate: true }).some((screen) => screen.id === "finance.fiscalDocuments"), path);
  }
});

test("Registro fiscal: a classificação de pátio distingue consultas de exportação", async () => {
  const { classifyYardArea } = await import("../src/modules/navigation/yard-areas.js");
  const root = "/api/v1/fiscal/documents";
  for (const path of [`${root}/daily-summary`, `${root}/${documentId}/print`, `${root}/report`]) {
    const entry = classifyYardArea("GET", path);
    assert.equal(entry.area, "notas-fiscais", path);
    assert.equal(entry.class, "SEPARA", path);
    assert.equal(entry.evidence, "tests/b-leg-m07-07-fiscal-routes-db.test.ts", path);
    const permissions = path.endsWith("/report")
      ? ["fiscal_documents:read", "reports:read", "reports:money:read", "reports:export", "screen:finance.fiscalDocuments"]
      : ["fiscal_documents:read", "screen:finance.fiscalDocuments"];
    assert.deepEqual(entry.reach, permissions, path);
  }
});

test("T-07 rotas exigem tela e relatório também exige exportação", async () => {
  const express = (await import("express")).default;
  const { createFiscalRouter } = await import("../src/modules/fiscal/fiscal.routes.js");
  const app = express();
  let permissions: string[] = [];
  let roles: string[] = ["manager"];
  let denied: string[] = [];
  let reportCalls = 0;
  const service = {
    listFiscalDocuments: async () => ({ items: [], summary: {}, pagination: {}, totalAmountCents: 0 }),
    reportFiscalDocuments: async () => { reportCalls++; return { items: [{ id: documentId, processId: randomUUID(), chargeId: randomUUID(), yardId, documentType: "NFSE", status: "CONFIRMED", isStuck: false, totalAmount: "2.59", currency: "BRL", recipientRole: "OWNER", number: "1", issuedAt: new Date("2026-12-01T10:00:00.000Z"), plate: "ABC1D23", partyName: "Tomador Exemplo" }], pagination: { totalItems: 1 }, totalAmountCents: 259 }; },
    fetchPdfById: async () => ({ document: { id: documentId, status: "CONFIRMED" }, file: { body: Buffer.from("%PDF-1.4\n%%EOF"), fileName: "nota.pdf" } }),
  };
  app.use((request, _response, next) => { request.actor = { userId: actor.userId, tenantId, roles, authType: "jwt" } as never; next(); });
  app.use("/api/v1", createFiscalRouter(async () => ({} as never), async () => service as never, async () => ({ roles: roles as never, permissions: permissions as never, deniedPermissions: denied as never })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/api/v1/fiscal/documents`;
    const reportPermissions = ["fiscal_documents:read", "reports:read", "reports:money:read", "reports:export"];
    const processId = randomUUID();
    const answers = async (...paths: string[]) => {
      const found: string[] = [];
      for (const path of paths) {
        const response = await fetch(`${base}${path}`);
        found.push(response.ok ? String(response.status) : `${response.status} ${(await response.json() as { error: { reason: string } }).error.reason}`);
      }
      return found;
    };
    const screenRoutes = ["", `/${documentId}/print`, "/report"];
    const barred = "403 screen_permission_required";

    // Quem lê as notas pelo papel tem a tela, como no menu: a chave de tela não vem gravada nele.
    permissions = reportPermissions;
    assert.deepEqual(await answers(...screenRoutes), ["200", "200", "200"]);
    // Desligada pelo administrador, a tela fecha nas três; o painel da nota na ficha do processo segue aberto.
    denied = ["screen:finance.fiscalDocuments"];
    assert.deepEqual(await answers(...screenRoutes), [barred, barred, barred]);
    assert.deepEqual(await answers(`?processId=${processId}`, "?processId=", "?processId=x"), ["200", barred, barred]);
    assert.deepEqual(await answers(`/report?processId=${processId}`), [barred]);
    denied = [];

    // Perfil do sistema antigo: só com a chave gravada; o painel responde pelas telas do processo.
    roles = ["legacy_consultation"];
    assert.deepEqual(await answers(...screenRoutes), [barred, barred, barred]);
    permissions = [...reportPermissions, "screen:patios.processes"];
    assert.deepEqual(await answers(...screenRoutes, `?processId=${processId}`), [barred, barred, barred, "200"]);
    denied = ["screen:finance.fiscalDocuments"];
    assert.deepEqual(await answers(`?processId=${processId}`), ["200"]);
    denied = [];
    permissions = [...reportPermissions, "screen:finance.fiscalDocuments"];
    assert.deepEqual(await answers(...screenRoutes), ["200", "200", "200"]);

    // Papel a papel, com as permissões de verdade do catálogo.
    for (const [role, expected] of Object.entries({ tenant_admin: ["200", "200"], manager: ["200", "200"], finance: ["200", "200"], auditor: ["200", "403 permission_required"], operator: ["403 permission_required", "403 permission_required"], field_technician: ["403 permission_required", "403 permission_required"] })) {
      roles = [role];
      permissions = [...ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS]];
      assert.deepEqual(await answers("", "/report"), expected, role);
    }
    roles = ["manager"];
    reportCalls = 0;
    permissions = ["fiscal_documents:read", "reports:read", "reports:money:read"];
    assert.equal((await fetch(`${base}/report`)).status, 403);
    assert.equal(reportCalls, 0);
    permissions = [...reportPermissions, "screen:finance.fiscalDocuments"];
    const response = await fetch(`${base}/report?status=CONFIRMED`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const body = await response.json() as { data: { filters: { status: string }; total_amount_cents: number; items: { amount_cents: number; plate: string; partyName: string }[]; generated_at: string } };
    assert.equal(body.data.filters.status, "CONFIRMED");
    assert.equal(body.data.total_amount_cents, 259);
    assert.equal(body.data.items[0]?.amount_cents, 259);
    assert.ok(Number.isFinite(Date.parse(body.data.generated_at)));
    assert.equal(reportCalls, 1);
    assert.equal(body.data.items[0]?.plate, "ABC1D23");
    assert.equal(body.data.items[0]?.partyName, "T. E.", "nome abreviado sem parties:read_personal");
    const pdf = await fetch(`${base}/report?status=CONFIRMED&issued_from=2026-12-01T00:00:00Z&issued_to=2026-12-02T23:59:59Z`, {
      headers: { Accept: "application/pdf" },
    });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.equal(pdf.headers.get("cache-control"), "private, no-store");
    assert.match(pdf.headers.get("vary") ?? "", /\bAccept\b/i);
    const pdfBody = await pdf.text();
    assert.match(pdfBody, /^%PDF-1\.4/);
    assert.match(pdfBody, /\/MediaBox \[0 0 595 842\]/);
    const fiscalColumns = ["Num. Nota", "Emissão", "Placa", "Nome", "Valor", "Status"];
    const pdfHex = (value: string) => Buffer.from(value, "latin1").toString("hex");
    const positions = [...fiscalColumns, "ABC1D23", "T. E.", "Valor total"].map((text) => pdfBody.indexOf(`<${pdfHex(text)}>`));
    assert.ok(positions.every((position, index) => position > (positions[index - 1] ?? -1)), positions.join(","));
    assert.doesNotMatch(pdfBody, new RegExp(pdfHex("Tomador Exemplo")));
    permissions = [...permissions, "parties:read_personal"];
    const personal = await (await fetch(`${base}/report`)).json() as typeof body;
    assert.equal(personal.data.items[0]?.partyName, "Tomador Exemplo");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-07c-ORIGEM-PERMISSAO: detalhe fiscal só inclui Origem com a chave de tela", async (t) => {
  const { default: express } = await import("express");
  const { createFiscalRouter } = await import("../src/modules/fiscal/fiscal.routes.js");
  const app = express();
  const processId = randomUUID();
  const document = {
    id: documentId, processId, yardId, status: "CONFIRMED", totalAmount: "10.00",
    currency: "BRL", recipientRole: "OWNER", documentType: "NFSE",
    serviceSnapshot: { description: "Guarda e remoção" },
  };
  const service = {
    read: async () => document,
    readCapabilities: async () => ({ canRefresh: false, canCancel: false, canArchive: false }),
  };
  let permissions: ("fiscal_documents:read" | "screen:finance.fiscalDocuments")[] = ["fiscal_documents:read"];
  app.use((request, _response, next) => {
    request.actor = { userId: actor.userId, tenantId, roles: ["manager"], authType: "jwt" } as never;
    next();
  });
  app.use("/api/v1", createFiscalRouter(async () => ({} as never), async () => service as never,
    async () => ({ roles: ["manager"], permissions, deniedPermissions: [] })));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/api/v1/fiscal/documents/${documentId}`;
  const readDetail = async () => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    return (await response.json() as { data: Record<string, unknown> }).data;
  };

  const withoutScreen = await readDetail();
  assert.equal(withoutScreen.id, documentId);
  assert.equal(withoutScreen.origin, undefined, "Origem presente sem a chave de tela");

  permissions = ["fiscal_documents:read", "screen:finance.fiscalDocuments"];
  const { origin, ...detail } = await readDetail();
  assert.deepEqual(origin, { yardId, processId, serviceDescription: "Guarda e remoção" });
  assert.deepEqual(detail, withoutScreen);
});
