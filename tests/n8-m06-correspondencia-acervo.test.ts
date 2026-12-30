import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { archiveLegacyM06 } from "../src/modules/legacy-import/importers/m06.import.js";
import type { LegacyHistoricalRecordInput } from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import type { PrismaClient } from "@prisma/client";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";

const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").split(/\r?\n/).map(line => line.split(";"))
  .filter(([t, , m]) => m === "M06" && ["leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos"].includes(t!))
  .map(([t, c]) => ({ itemId: `${t}.${c}`, description: "", usage: "" }));
const row = (table: string, values: object) => Object.assign(Object.fromEntries(inventory.filter(x => x.itemId.startsWith(`${table}.`)).map(x => [x.itemId.split(".")[1]!, null])), values);

test("acervo no mesmo lote corresponde, mas processo continua exigindo mapa e replay é estável", async () => {
  const records = new Map<string, LegacyHistoricalRecordInput>();
  const issues = new Map<string, LegacyImportIssueDraft>();
  const target = {
    archive: async (record: LegacyHistoricalRecordInput) => { const key = `${record.sourceTable}:${record.sourceKey}`; const fresh = !records.has(key); records.set(key, record); return fresh; },
    hold: async (issue: LegacyImportIssueDraft) => { issues.set(`${issue.sourceKeyRef}:${issue.issueCode}`, issue); },
    hasMap: async () => false,
    hasRecord: async (table: string, key: string) => table === "veiculos" || records.has(`${table}:${key}`),
  };
  const input = { sourceSystem: "synthetic", importBatchId: "batch", inventory, sourceOrganizationMap: { "1": "branch" }, rows: {
    leilao_classificacao: [row("leilao_classificacao", { lc_id: "2" })],
    leilao_nome: [row("leilao_nome", { le_id: "1", le_empresa: "1", le_data: "2026-01-01", le_classificacao: "2" })],
    leilao_veiculos: [row("leilao_veiculos", { lv_id: "3", lv_id_leilao: "1", lv_id_veic: "4" })],
  } };
  const first = await archiveLegacyM06(input, target);
  assert.equal(first.archived, 3);
  assert.deepEqual([...issues.values()].map(i => i.issueCode), ["AUC_LOTE_SEM_PROCESSO"]);
  assert.equal((await archiveLegacyM06(input, target)).archived, 0);
  assert.equal(issues.size, 1);
});

test("leilão ausente continua na lista de problemas", async () => {
  const issues: LegacyImportIssueDraft[] = [];
  const lot = row("leilao_veiculos", { lv_id: "3", lv_id_leilao: "missing", lv_id_veic: "4" });
  await archiveLegacyM06({ sourceSystem: "synthetic", importBatchId: "batch", inventory, rows: { leilao_veiculos: [lot] } }, {
    archive: async () => true, hold: async issue => { issues.push(issue); }, hasMap: async () => false,
  });
  assert.ok(issues.some(issue => issue.issueCode === "AUC_LOTE_SEM_EVENTO"));
});

test("repositório não associa acervo de outra organização ou origem", async () => {
  const foreign = [
    { tenant_id: "other", source_system: "synthetic", source_table: "leilao_nome", source_key: "foreign" },
    { tenant_id: "tenant", source_system: "other", source_table: "leilao_nome", source_key: "different-origin" },
  ];
  const held: string[] = [];
  const tx = {
    $executeRaw: async () => 0,
    legacyImportBatch: { findFirst: async () => ({ id: "batch" }) },
    legacyRecordMap: { findFirst: async () => null, upsert: async () => ({}) },
    historicalRecord: {
      findFirst: async ({ where }: { where: Record<string, string> }) => foreign.find(record => Object.entries(where).every(([key, value]) => record[key as keyof typeof record] === value)) ?? null,
      findUnique: async () => null,
      upsert: async ({ create }: { create: { integrity_sha256: string } }) => ({ id: "id", integrity_sha256: create.integrity_sha256 }),
    },
    legacyImportIssue: { upsert: async ({ create }: { create: { issue_code: string } }) => { held.push(create.issue_code); } },
  };
  const client = { $transaction: async (callback: (arg: typeof tx) => Promise<unknown>) => callback(tx) } as unknown as PrismaClient;
  const repo = new PrismaLegacyImportRepository(client);
  await repo.projectM06Archive("tenant", { sourceSystem: "synthetic", importBatchId: "batch", inventory, rows: { leilao_veiculos: [
    row("leilao_veiculos", { lv_id: "1", lv_id_leilao: "foreign", lv_id_veic: "4" }),
    row("leilao_veiculos", { lv_id: "2", lv_id_leilao: "different-origin", lv_id_veic: "4" }),
  ] } });
  assert.equal(held.filter(code => code === "AUC_LOTE_SEM_EVENTO").length, 2);
});

test("o mapa de pessoa do veículo não substitui o mapa do processo no lote do leilão", async () => {
  const held: string[] = [];
  const maps = [
    { source_table: "leilao_nome", source_key: "event", target_model: "AuctionEvent" },
    { source_table: "veiculos", source_key: "party-only", target_model: "Party" },
    { source_table: "veiculos", source_key: "with-process", target_model: "ImpoundProcess" },
  ];
  const tx = {
    $executeRaw: async () => 0,
    legacyImportBatch: { findFirst: async () => ({ id: "batch" }) },
    legacyRecordMap: {
      findFirst: async ({ where }: { where: {
        source_table: string;
        source_key: string;
        target_model: string | { not: string };
      } }) => maps.find(map =>
        map.source_table === where.source_table && map.source_key === where.source_key &&
        (typeof where.target_model === "string"
          ? map.target_model === where.target_model
          : map.target_model !== where.target_model.not)) ?? null,
      upsert: async () => ({}),
    },
    historicalRecord: {
      findFirst: async () => null,
      findUnique: async () => null,
      upsert: async ({ create }: { create: { integrity_sha256: string } }) =>
        ({ id: "record", integrity_sha256: create.integrity_sha256 }),
    },
    legacyImportIssue: { upsert: async ({ create }: { create: { issue_code: string } }) => { held.push(create.issue_code); } },
  };
  const client = { $transaction: async (work: (t: unknown) => unknown) => work(tx) } as unknown as PrismaClient;
  await new PrismaLegacyImportRepository(client).projectM06Archive("tenant", {
    sourceSystem: "synthetic", importBatchId: "batch", inventory,
    rows: { leilao_veiculos: [
      row("leilao_veiculos", { lv_id: "1", lv_id_leilao: "event", lv_id_veic: "party-only" }),
      row("leilao_veiculos", { lv_id: "2", lv_id_leilao: "event", lv_id_veic: "with-process" }),
    ] },
  });
  assert.deepEqual(held, ["AUC_LOTE_SEM_PROCESSO"]);
});
