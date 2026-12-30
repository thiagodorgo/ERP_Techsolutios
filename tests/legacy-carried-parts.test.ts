// clcorte-2812 — o relatório da carga guarda o resumo do que a volta depois de abrir precisa para reler.
import assert from "node:assert/strict";
import test from "node:test";

import { carriedPartsOf, readCarriedParts } from "../src/modules/legacy-import/carried-parts.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyCarriedParts, LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const batchId = "22222222-2222-4222-8222-222222222222";
const base: LegacyReconciliationSnapshot = { batchId, tables: [], money: [], fiscal: [], media: [], parity: [] };
const photo = { ...base, media: [{ referenceKey: "foto", objectPresent: true, requiredForCutover: false }] };
const media = (sha: string) => ({ media: { references: 1, objects: 1, sha256: sha.repeat(64) } });

function service(read: () => LegacyCarriedParts) {
  const asked: unknown[] = [];
  const repository = Object.assign(new InMemoryLegacyReconciliationRepository(), {
    async carriedParts(...args: unknown[]) { asked.push(args); return read(); },
  });
  return { asked, repository, generate: (snapshot: LegacyReconciliationSnapshot) => new LegacyReconciliationService(repository).generate(tenantId, null, snapshot) };
}

test("a carga mede no banco só as partes que o retrato afirma e grava o resumo no relatório", async () => {
  const { asked, generate, repository } = service(() => media("a"));
  assert.equal(Object.hasOwn((await generate(base)).counts, "carried"), false);
  assert.deepEqual(asked, []);
  // O resumo digitado no retrato não vale: o que se grava é o medido.
  const fresh = service(() => media("a"));
  assert.deepEqual((await fresh.generate({ ...photo, carried: media("b") })).counts.carried, media("a"));
  assert.deepEqual(fresh.asked, [[tenantId, batchId, ["media"]]]);
  const saved = (await fresh.repository.list(tenantId, batchId)).find(({ dimension }) => dimension === "counts");
  assert.deepEqual((saved?.result as { data: { carried: unknown } }).data.carried, media("a"));
  assert.ok(repository);
});

test("lote conciliado antes do resumo existir: repetir a carga devolve o mesmo relatório, sem conflito", async () => {
  const repository = new InMemoryLegacyReconciliationRepository();
  const old = await new LegacyReconciliationService(repository).generate(tenantId, null, photo);
  const measured = Object.assign(repository, { async carriedParts() { return media("a"); } });
  assert.deepEqual(await new LegacyReconciliationService(measured).generate(tenantId, null, photo), old);
});

test("as partes saem do retrato: mídia, endereços e linhas de teste", () => {
  const amounts = { calculatedCents: "0", chargedCents: "0", paidCents: "0", refundedCents: "0", netCents: "0", balanceCents: "0" };
  const row = (recordClass: string) => ({ settlementKey: "s", recordClass, group: { process: "p", account: "a", month: "2026-11", beneficiary: "b" }, source: amounts, target: amounts });
  assert.deepEqual(carriedPartsOf(base), []);
  assert.deepEqual(carriedPartsOf({ ...photo, geography: [], money: [row("test")] }), ["media", "geography", "testRows"]);
  assert.deepEqual(carriedPartsOf({ ...base, money: [row("historical")] }), []);
});

test("lote grande é lido em páginas, e o resumo não depende da ordem das linhas", async () => {
  const rows = Array.from({ length: 5001 }, (_, index) => ({
    id: String(index).padStart(6, "0"), source_system: "s", source_table: "t", source_key: String(index), source_column: "c", piece_role: "photo", variant: null,
    status: "stored", checksum_sha256: "a".repeat(64), size_bytes: 1n, integrity_verified_at: null,
  }));
  const read = async (stored: typeof rows) => {
    const tx = { historicalAttachment: { async findMany({ where, take }: { where: Record<string, any>; take: number }) {
      assert.deepEqual([where.tenant_id, where.import_batch_id], [tenantId, batchId]);
      return stored.filter(({ id }) => !where.id || id > where.id.gt).slice(0, take);
    } } };
    return (await readCarriedParts(tx as never, { tenantId, importBatchId: batchId }, ["media"])).media!;
  };
  const whole = await read(rows);
  assert.deepEqual([whole.references, whole.objects], [5001, 5001]);
  const renumbered = rows.map((row, index) => ({ ...rows[rows.length - 1 - index]!, id: row.id }));
  assert.equal((await read(renumbered)).sha256, whole.sha256);
  assert.notEqual((await read(rows.map((row, index) => index === 5000 ? { ...row, size_bytes: 2n } : row))).sha256, whole.sha256);
});

test("endereços e linhas de teste: só os do lote e da organização, e cada conteúdo entra no resumo", async () => {
  const own = { tenant_id: tenantId, import_batch_id: batchId };
  const world = () => ({
    historicalRecord: [
      { ...own, id: "1", source_table: "cidades", source_key: "7", record_class: "historical", payload: { cid_nome: "RECIFE" } as Record<string, string> },
      { ...own, id: "2", source_table: "m10_pagamentos", source_key: "8", record_class: "test", payload: { pag_pago: "1.00" } as Record<string, string> },
    ],
    legacyRecordMap: [{ ...own, id: "1", source_table: "cidades", source_key: "7", target_model: "GeographicCode", target_id: "c" }],
    geographicCode: [{ id: "c", tenant_id: null, kind: "MUNICIPIO", code: "2611606", version: "v1", name: "Recife", uf: "PE" }],
    legacyImportIssue: [{ ...own, source_table: "cidades", source_key_ref: "9", issue_code: "sem_codigo", severity: "HOLD", reason: "sem par" }],
  });
  type World = ReturnType<typeof world>;
  const matches = (row: Record<string, unknown>, where: Record<string, any>): boolean => Object.entries(where).every(([key, want]) =>
    key === "OR" ? want.some((one: Record<string, any>) => matches(row, one))
      : want && typeof want === "object" ? ("in" in want ? want.in.includes(row[key]) : String(row[key]) > want.gt) : row[key] === want);
  const read = async (change: (state: World) => void = () => {}) => {
    const state = world();
    change(state);
    const tx = Object.fromEntries(Object.entries(state).map(([model, rows]) =>
      [model, { findMany: async ({ where }: { where: Record<string, any> }) => (rows as Record<string, unknown>[]).filter((row) => matches(row, where)) }]));
    return readCarriedParts(tx as never, { tenantId, importBatchId: batchId }, ["geography", "testRows"]);
  };
  const loaded = await read();
  const { geography, testRows } = loaded;
  assert.deepEqual([geography?.records, geography?.maps, geography?.issues, testRows?.count], [1, 1, 1, 1]);
  // Linha igual de outro lote ou de outra organização não entra.
  for (const field of ["tenant_id", "import_batch_id"] as const) {
    assert.deepEqual(await read((state) => {
      for (const rows of [state.historicalRecord, state.legacyRecordMap, state.legacyImportIssue]) {
        (rows as Record<string, unknown>[]).push(...rows.map((row) => ({ ...row, id: `x${row.source_table}`, [field]: "outro" })));
      }
    }), loaded, field);
  }
  const changes: [string, "geography" | "testRows", (state: World) => void][] = [
    ["linha de endereço", "geography", (state) => { state.historicalRecord[0]!.payload = { cid_nome: "OLINDA" }; }],
    ["código ligado", "geography", (state) => { state.geographicCode[0]!.code = "2609600"; }],
    ["motivo da pendência", "geography", (state) => { state.legacyImportIssue[0]!.reason = "outro"; }],
    ["valor da linha de teste", "testRows", (state) => { state.historicalRecord[1]!.payload = { pag_pago: "1.01" }; }],
  ];
  for (const [name, part, change] of changes) {
    const other = await read(change);
    assert.notEqual(other[part]!.sha256, loaded[part]!.sha256, name);
    const untouched = part === "geography" ? "testRows" : "geography";
    assert.deepEqual(other[untouched], loaded[untouched], name);
  }
});
