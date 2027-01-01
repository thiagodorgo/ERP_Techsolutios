import assert from "node:assert/strict";
import test from "node:test";
import { collectWebCalls } from "./helpers/web-calls.js";

process.env.VITE_USE_MOCKS = "false";
const { fetchCommissionCalculations } = await import("../frontend/src/modules/finance/commissions/commissions.service.js");
const context = { tenantId: "review-org", token: "review-token", branchId: "review-branch" };

for (const refuseLast of [false, true]) {
  test(`c01-leitguarda: três páginas monetárias com recorte completo${refuseLast ? " e recusa final" : ""}`, async () => {
    const previous = globalThis.fetch;
    const offsets: number[] = [];
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      const offset = Number(url.searchParams.get("offset"));
      offsets.push(offset);
      assert.equal(url.searchParams.get("from"), "2026-11-03");
      assert.equal(url.searchParams.get("to"), "2026-11-29");
      assert.equal(url.searchParams.get("payee_id"), "review-payee");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer review-token");
      if (refuseLast && offset === 4) return Response.json({ error: "forbidden" }, { status: 403 });
      const items = [11, 23, 37, 41, 53].slice(offset, offset + 2).map((amount, i) => ({ id: `calc-${offset + i}`, amount, status: "pending" }));
      return Response.json({ items, pagination: { total: 5, offset, limit: 2 } });
    }) as typeof fetch;
    try {
      const result = await fetchCommissionCalculations(context, { from: "2026-11-03", to: "2026-11-29", payeeId: "review-payee" });
      assert.equal(result.source, refuseLast ? "fallback" : "api");
      assert.deepEqual(offsets, [0, 2, 4]);
      assert.equal(result.items.reduce((sum, row) => sum + row.amount, 0), refuseLast ? 0 : 165);
      assert.equal(result.items.length, refuseLast ? 0 : 5);
      if (refuseLast) assert.equal(result.refused, true);
      else assert.deepEqual(result.pagination, { total: 5, offset: 0, limit: 5 });
    } finally { globalThis.fetch = previous; }
  });
}

test("c01-leitguarda: leitor canônico por namespace e reexportação conserva método e caminho", () => {
  const files = {
    "src/services/api/client.ts": "export function apiRequest(path: string, options = {}) {}",
    "src/services/api/read-all-api-pages.ts": `import { apiRequest } from './client';
export function readAllApiPages<T>(path: string, options = {}) { return apiRequest(path.split('?')[0], options); }`,
    "src/barrel.ts": "export { readAllApiPages as all } from './services/api/read-all-api-pages';",
    "src/Page.ts": `import * as readers from './barrel';
function through(reader, path, options) { return reader(path, options); }
export function load() { return through(readers.all<unknown>, '/vehicles?status=open', { method: 'PATCH' }); }`,
  };
  const result = collectWebCalls({ files, page: { file: "src/Page.ts", exportName: "load" } });
  assert.deepEqual(result.unresolved, []);
  assert.deepEqual(result.calls.map(({ method, path }) => ({ method, path })), [{ method: "PATCH", path: "/api/v1/vehicles" }]);
});
