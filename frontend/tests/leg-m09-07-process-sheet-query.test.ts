import assert from "node:assert/strict";
import test from "node:test";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const { processSheetQuery, downloadProcessSheet } = await import("../src/modules/patios/processes/process-sheet.service");

test("T-G1P-query filtros de frota, pátio e período vão para a planilha inteira", () => {
  const query = processSheetQuery({ yardId: "patio", supplierId: "prestador", towDriverId: "guincheiro", branchId: "setor",
    uopId: "uop", periodStart: "2026-12-01", periodEnd: "2026-12-20", periodField: "entry", plate: "ABC1D23",
    limit: 10, offset: 50, sortBy: "entered_at", sortDir: "desc" });
  assert.deepEqual(Object.fromEntries(query), {
    yard_id: "patio", supplier_id: "prestador", tow_driver_id: "guincheiro", branch_id: "setor", uop_id: "uop",
    period_start: "2026-12-01", period_end: "2026-12-20", period_field: "entry", plate: "ABC1D23",
    sort_by: "entered_at", sort_dir: "desc", profile: "process_sheet", format: "xlsx",
  });
  assert.equal(processSheetQuery({}).has("period_start"), false, "não inventa período de 30 dias");
});

test("T-G1P-job acompanha a fila com o mesmo perfil e o sinal de cancelamento", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  const signal = new AbortController().signal;
  globalThis.fetch = (async (path, options) => {
    calls.push(String(path));
    assert.equal(options?.signal, signal);
    return calls.length === 1
      ? new Response(JSON.stringify({ data: { export_job_id: "job-sintetico" } }), { status: 202, headers: { "content-type": "application/json" } })
      : new Response("planilha sintética", { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
  }) as typeof fetch;
  try {
    const file = await downloadProcessSheet({ supplierId: "prestador" }, { tenantId: "organizacao", token: "token-sintetico" }, signal, async () => undefined);
    assert.equal(file.fileName, "processos.xlsx");
    assert.match(calls[0]!, /supplier_id=prestador/);
    assert.match(calls[0]!, /profile=process_sheet/);
    assert.match(calls[1]!, /\/exports\/job-sintetico\?profile=process_sheet$/);
    assert.equal(calls.length, 2);
  } finally { globalThis.fetch = original; }
});
