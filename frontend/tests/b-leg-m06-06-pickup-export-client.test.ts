import assert from "node:assert/strict";
import test from "node:test";
import { NO_PICKUP_FILTERS } from "../src/modules/patios/auction/auction-pickups.adapter";
import * as pickups from "../src/modules/patios/auction/auction-pickups.service";

const context = { token: "test-session", tenantId: "test-organization", authScope: {} };
const json = (data: object, status = 200) => Response.json({ data }, { status });

test("T-C08: a exportação enfileira todos os resultados com o mesmo filtro e ordenação", async (t) => {
  const called: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    called.push(new URL(input, "https://erp.example.test"));
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), "Bearer test-session");
    assert.equal(headers.get("x-screen-organization"), "test-organization");
    return json({ status: "queued", export_job_id: "job-1" }, 202);
  });
  const id = await pickups.requestAuctionPickupExport(context, {
    filters: { ...NO_PICKUP_FILTERS, from: "2026-12-01", to: "2026-12-31", plate: "BRA2E19", invoice: "0009", yardId: "yard", branchId: "branch", withoutInvoice: true },
    page: 3, sort: "plate", dir: "asc",
  }, { format: "pdf", showChassis: true, source: "legacy" });
  assert.equal(id, "job-1");
  assert.equal(called.length, 1);
  assert.match(called[0]!.pathname, /\/auction-pickups\/export$/);
  assert.deepEqual(Object.fromEntries(called[0]!.searchParams), {
    released_from: "2026-12-01", released_to_exclusive: "2027-01-01",
    plate: "BRA2E19", dfe: "0009", yard_id: "yard", branch_id: "branch", status: "dfe_missing",
    source: "legacy", sort: "plate", order: "asc", format: "pdf", show_chassis: "true",
  });
});

test("T-C08: o acompanhamento distingue fila, falha e arquivo real", async (t) => {
  const responses = [
    json({ status: "queued" }, 202),
    json({ status: "failed" }),
    new Response("placa\nBRA2E19", { headers: { "content-type": "text/csv", "content-disposition": 'attachment; filename="retirados-leilao.csv"' } }),
    new Response("<html>Erro</html>", { headers: { "content-type": "text/html" } }),
  ];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    assert.match(input, /\/auction-pickups\/exports\/job%2F1$/);
    assert.equal(new Headers(init.headers).get("x-screen-organization"), "test-organization");
    return responses.shift()!;
  });
  const read = () => pickups.getAuctionPickupExport(context, "job/1");
  assert.deepEqual(await read(), { status: "queued" });
  assert.deepEqual(await read(), { status: "failed" });
  const ready = await read();
  assert.equal(ready.status, "ready");
  if (ready.status !== "ready") return;
  assert.equal(ready.file.fileName, "retirados-leilao.csv");
  assert.equal(await ready.file.blob.text(), "placa\nBRA2E19");
  await assert.rejects(read, /Resposta inesperada da exportação/);
});

test("T-C08 acervo: preserva retirada histórica sem processo vinculado", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input, "https://erp.example.test");
    assert.equal(url.searchParams.get("source"), "legacy");
    assert.equal(url.searchParams.get("limit"), "20");
    return json({
      items: [
        { id: "historical-1", process_id: null, source: "legacy", plate: "BRA2E19", buyer: "A***", amount_pending_review: true },
        { id: "current-1", process_id: "process-1", source: "current" },
      ],
      total: 1, total_sold_amount: null, money_restricted: true,
    });
  });
  const page = await pickups.listLegacyAuctionPickups(context, { filters: NO_PICKUP_FILTERS, page: 1, sort: "released_at", dir: "desc" });
  assert.equal(page.total, 1);
  assert.equal(page.items.length, 1);
  const row = page.items[0]!;
  assert.equal(row.id, "historical-1");
  assert.equal(row.processId, null);
  assert.equal(row.buyer, "A***");
  assert.equal(row.amountPendingReview, true);
  assert.deepEqual(row.amount, { kind: "restricted" });
});

test("T-C08 G1: arquivo válido sem Content-Disposition recebe um nome pela mídia", async (t) => {
  const formats = [
    ["text/csv; charset=utf-8", "csv"],
    ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
    ["application/pdf", "pdf"],
  ] as const;
  for (const [mediaType, extension] of formats) {
    const body = new Uint8Array([0x41, 0x42, 0x43]);
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response(body, {
      headers: { "Content-Type": mediaType },
    }));
    try {
      const result = await pickups.getAuctionPickupExport(context, "job-1");
      assert.equal(result.status, "ready");
      if (result.status === "ready") {
        assert.equal(result.file.fileName, `retirados-leilao.${extension}`);
        assert.deepEqual(new Uint8Array(await result.file.blob.arrayBuffer()), body);
      }
    } finally {
      fetch.mock.restore();
    }
  }
});

test("T-C07 06c: a linha preserva o retirante projetado e só oferece a referência disponível", async (t) => {
  const term = { document_id: "doc-1", version: 1, issued_at: "2026-12-15T15:00:00Z" };
  t.mock.method(globalThis, "fetch", async () => json({
    items: [
      { id: "pickup-1", process_id: "process-1", collector_name: "P. S.", release_term: { ...term, available: true } },
      { id: "pickup-2", process_id: "process-2", release_term: { ...term, available: false } },
    ],
    total: 2,
  }));
  const page = await pickups.listAuctionPickups(context, {
    filters: NO_PICKUP_FILTERS, page: 1, sort: "released_at", dir: "desc",
  });
  assert.deepEqual(page.items.map(({ collectorName, releaseTerm }) => ({ collectorName, releaseTerm })), [
    { collectorName: "P. S.", releaseTerm: { kind: "release", processId: "process-1", documentId: "doc-1", version: 1, issuedAt: term.issued_at } },
    { collectorName: null, releaseTerm: null },
  ]);
});

test("T-C07 06c: a referência da retirada abre a versão exata no leitor do 06b", async (t) => {
  const { getAuctionTerm } = await import("../src/modules/patios/auction/auction-document.service");
  const issuedAt = "2026-12-15T15:00:00Z";
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const { pathname } = new URL(input, "https://erp.example.test");
    calls.push(pathname);
    if (calls.length === 1) return json({
      items: [{ id: "pickup-1", process_id: "process-1", release_term: {
        document_id: "doc-1", version: 1, issued_at: issuedAt, available: true,
      } }],
      total: 1,
    });
    return json({
      processId: "process-1", documentId: "doc-1", version: 1, issuedAt, documentType: "AUCTION_RELEASE_TERM",
    });
  });
  const page = await pickups.listAuctionPickups(context, {
    filters: NO_PICKUP_FILTERS, page: 1, sort: "released_at", dir: "desc",
  });
  const ref = page.items[0]?.releaseTerm;
  assert.ok(ref);
  const reading = await getAuctionTerm(context, ref);
  assert.match(calls[1] ?? "", /\/impound-processes\/process-1\/documents\/doc-1\/versions\/1$/);
  assert.deepEqual(reading, { status: "without_snapshot" });
});
