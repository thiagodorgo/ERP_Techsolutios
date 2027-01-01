import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { adaptInspectionReviewResponse, adaptInspectionReviewRow } from "../src/modules/patios/inspection-review/inspection-review.adapter";
import { completionPercent, filterStorageKey, inspectionReviewCsvRows, readRememberedFilter, rememberFilter } from "../src/modules/patios/inspection-review/inspection-review.logic";
import { legacyMediaLabel } from "../src/modules/patios/processes/legacy-media.logic";

test("#734-V3: cabeçalhos ordenáveis podem quebrar linha no espaço da coluna", () => {
  const page = readFileSync(new URL("../src/modules/patios/inspection-review/pages/ConferenciaVistoriasPage.tsx", import.meta.url), "utf8");
  const columns = page.slice(page.indexOf("const columns:"), page.indexOf("const rows = data.items"));
  const widths = [...columns.matchAll(/width: "(\d+)%"/g)].map((match) => Number(match[1]));
  assert.equal(widths.length, 8);
  assert.equal(widths.reduce((sum, width) => sum + width, 0), 100, "as colunas devem caber no orçamento da tabela");
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(css, /\[data-screen="conferencia-vistorias"\] \.dense-sort-btn\s*\{[^}]*white-space:\s*normal/s);
  assert.match(css, /\[data-screen="conferencia-vistorias"\] \.dense-sort-btn > span\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/s);
});

test("#734: filtro lembrado é independente por organização e usuário e ignora valor inválido", () => {
  const values = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } } });
  try {
    const key = filterStorageKey("org-a", "user-a")!;
    rememberFilter(key, "without_entry_photos");
    assert.equal(readRememberedFilter(key), "without_entry_photos");
    assert.equal(readRememberedFilter(filterStorageKey("org-b", "user-a")), "all");
    assert.equal(readRememberedFilter(filterStorageKey("org-a", "user-b")), "all");
    values.set(key, "invalid");
    assert.equal(readRememberedFilter(key), "all");
    values.set(key, "toString");
    assert.equal(readRememberedFilter(key), "all", "nome herdado do objeto não é filtro da tela");
    rememberFilter(key, "complete");
    rememberFilter(key, "all");
    assert.equal(values.has(key), false);
    assert.equal(filterStorageKey(null, "user-a"), null);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("#734: adaptação preserva totais e faltas do servidor, sem inventar números", () => {
  const data = adaptInspectionReviewResponse({ items: [null, {}, { id: "p1", entryPhotos: {
    required: 5, present: 2, stored: 8, missingSets: [{ code: "FRONT", label: "Frente" }],
  }, exitPhotos: { stored: 3 } }], pagination: { total: 200, limit: 25, offset: 50 },
    summary: { total: 200, complete: 10, withoutEntryPhotos: 70 }, byYard: [{ yardId: "yard", total: 200, complete: 10 }] });
  assert.equal(data.items.length, 1);
  assert.deepEqual(data.items[0].entryPhotos.missingSets, [{ code: "FRONT", label: "Frente" }]);
  assert.deepEqual([data.total, data.limit, data.offset, data.summary.total, data.summary.complete], [200, 25, 50, 200, 10]);
  assert.equal(data.items[0].entryPhotos.stored, 8);
  assert.equal(data.items[0].complete, false);
  assert.equal(completionPercent(0, 0), 0);
  assert.equal(completionPercent(1, 3), 33);
});

test("#734: CSV preserva contagens e neutraliza texto interpretável como fórmula", () => {
  const row = adaptInspectionReviewRow({ id: "p1", vehiclePlate: "=1+1", vehicleBrand: "+Marca", vehicleModel: "Modelo",
    yardName: "@Patio", entryPhotos: { required: 5, present: 2, stored: 8, missingSets: [{ code: "FRONT", label: "Frente" }] },
    exitPhotos: { stored: 3 }, hasRemovalDocument: true, inspectionState: "pending" })!;
  const [csv] = inspectionReviewCsvRows([row]);
  assert.deepEqual(csv.slice(6, 11), ["2", "5", "8", "3", "Frente"]);
  assert.equal(csv[12], "Anexado");
  for (const index of [0, 1, 3]) assert.ok(csv[index].startsWith("'"), csv[index]);
});

test("15c: anexo ainda pendente usa rótulo de arquivo, sem vocabulário técnico", () => {
  assert.equal(legacyMediaLabel({ kind: "legacy_base64", stage: "NONE", position: "NONE" }), "Arquivo");
  assert.equal(legacyMediaLabel({ kind: "signature", stage: "NONE", position: "NONE" }), "Assinatura");
});

test("#734: exportação preserva filtros e ordenação, reinicia a página e usa autenticação", async () => {
  const previousFetch = globalThis.fetch;
  const previousMock = process.env.VITE_USE_MOCKS;
  const previousBase = process.env.VITE_API_BASE_URL;
  process.env.VITE_USE_MOCKS = "false";
  process.env.VITE_API_BASE_URL = "https://api.example.invalid/api/v1";
  const { listInspectionReviewForExport, sendMissingEntryPhoto } = await import("../src/modules/patios/inspection-review/inspection-review.service");
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json({ items: [], pagination: { total: 0 } });
  };
  try {
    const context = { token: "synthetic", tenantId: "org-a" };
    await listInspectionReviewForExport(context, { filter: "without_entry_photos", yardId: "yard-a", search: " ABC ",
      sort: "exit_photos", sortDir: "desc", limit: 25, offset: 50 });
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, "/api/v1/impound-inspection-review");
    assert.deepEqual(Object.fromEntries(url.searchParams), { filter: "without_entry_photos", yard_id: "yard-a", search: "ABC",
      sort_by: "exit_photos", sort_dir: "desc", limit: "1000", offset: "0" });
    assert.equal(new Headers(calls[0].init?.headers).get("Authorization"), "Bearer synthetic");
    const file = new File(["synthetic"], "frente.jpg", { type: "image/jpeg" });
    await sendMissingEntryPhoto(context, "process-a", "FRONT", file);
    assert.match(calls[1].url, /impound-processes\/process-a\/inspection\/photos$/);
    const body = calls[1].init?.body as FormData;
    assert.equal(body.get("stage"), "ENTRY");
    assert.equal(body.get("position"), "FRONT");
    assert.equal(body.get("file"), file);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousMock === undefined) delete process.env.VITE_USE_MOCKS;
    else process.env.VITE_USE_MOCKS = previousMock;
    if (previousBase === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = previousBase;
  }
});
