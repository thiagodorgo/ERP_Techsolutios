import assert from "node:assert/strict";
import test from "node:test";

import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { archiveLegacyM05, type M05ArchiveTarget } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES, type LegacyM05Table } from "../src/modules/legacy-import/importers/m05.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { storedM05YardSourceKey } from "../src/modules/legacy-import/importers/m05-yard-link.js";

const inventory = LEGACY_M05_TABLES.flatMap((table) => {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
  return [...schema.payloadFields, ...schema.redactedFields].map((column) => ({
    itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "",
  }));
});

const directSources = ["patios", "patio_split", "itens_planilha_setor_split"];
const otherSources = ["webhook", "itens_planilha_setor_antiga", "documentos_fiscais", "tabela_servicos", "unid_fed", "pessoas", "veiculos"];
const row = (table: LegacyM05Table, key: string, fields: Record<string, unknown>) => ({
  ...Object.fromEntries([
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
  ].map((field) => [field, null])),
  [LEGACY_M05_KEY_COLUMNS[table]]: key,
  ...fields,
});

const rows = {
  patios: [row("patios", "71", { pa_apagado: "S" })],
  patio_split: [row("patio_split", "72", { ps_patio: "71", ps_perc: "100" })],
  itens_planilha_setor_split: [row("itens_planilha_setor_split", "73", { ips_patio: "71", ips_perc: "100" })],
  pessoas: [row("pessoas", "74", { pe_patio: "S" })],
  webhook: [{ wh_id: "75", wh_patio: "71" }],
  itens_planilha_setor_antiga: [{ its_id: "76", its_patio: "71" }],
  documentos_fiscais: [{ df_id: "77", df_patio: "71" }],
  tabela_servicos: [{ ts_id: "78", ts_patio: "71" }],
  unid_fed: [{ uf_uf: "SP", uf_patio: "71" }],
  veiculos: [{ ve_id: "79", ve_patio: "71" }],
  veiculos_pessoas: [{ vp_id: "95", vp_id_veic: "79", vp_docto: "00000000000" }],
};

const yard = { id: "yard-one", branchId: "branch-a" };
const otherYard = { id: "yard-two", branchId: "branch-b" };

test("T-08A-M05-02: reparo usa a referência estrutural preservada pelo importador", async () => {
  const saved = new Map<string, string | null>();
  await archiveLegacyM05({
    sourceSystem: "synthetic-m05", importBatchId: "batch", inventory,
    rows: {
      patios: [row("patios", "71", { pa_apagado: "S" })],
      patio_split: [row("patio_split", "82", { ps_patio: "0071", ps_perc: "100" })],
      itens_planilha_setor_split: [row("itens_planilha_setor_split", "83", { ips_patio: "71", ips_perc: "100" })],
    },
  }, {
    async hasMap() { return true; },
    async archive(record) {
      const source = record.sourceTable;
      if (source === "patios" || source === "patio_split" || source === "itens_planilha_setor_split") {
        saved.set(source, storedM05YardSourceKey(source, record.sourceKey, record.payload));
      }
    },
    async hold() {},
    async resolveYardId() { return null; },
    async findActiveYardPayoutProfile() { return null; },
    async loadFiscalProfile() { throw new Error("Perfil fiscal fora deste cenário."); },
  });
  assert.deepEqual(Object.fromEntries(saved), { patios: "71", patio_split: "0071", itens_planilha_setor_split: "71" });
  assert.equal(storedM05YardSourceKey("patio_split", "82", { ips_patio: "71", ps_patio: "0" }), null);
});

for (const scenario of [
  { name: "mapa exato", candidates: [yard], expectedYard: yard.id },
  { name: "mapa ausente", candidates: [], expectedYard: null },
  { name: "pátio inexistente", candidates: [null], expectedYard: null },
  { name: "mapa ambíguo", candidates: [yard, otherYard], expectedYard: null },
  { name: "mapa ambíguo com um destino inexistente", candidates: [null, yard], expectedYard: null },
]) {
  test(`T-08A-M05-01: ${scenario.name} nas três fontes diretas`, async () => {
    const lookedUp: string[] = [];
    const originals = new Set<string>();
    const links = new Map<string, string>();
    const issues: LegacyImportIssueDraft[] = [];
    const target = {
      async resolveRecordYards(sourceKey: string) {
        lookedUp.push(sourceKey);
        return scenario.candidates;
      },
      async archive(record, candidate?: { readonly id: string; readonly branchId: string | null }) {
        originals.add(record.sourceTable);
        if (candidate) links.set(record.sourceTable, candidate.id);
      },
      async hold(issue) { issues.push(issue); },
      async hasMap() { return true; },
      async resolveYardId() { throw new Error("O vínculo tem resolvedor independente do repasse."); },
      async findActiveYardPayoutProfile() { return null; },
      async loadFiscalProfile() { throw new Error("Perfil fiscal fora deste cenário."); },
    } satisfies M05ArchiveTarget & { resolveRecordYards(sourceKey: string): Promise<readonly (typeof yard | null)[]> };

    const result = await archiveLegacyM05({
      sourceSystem: "synthetic-m05", importBatchId: "batch", inventory, rows,
    }, target);

    assert.deepEqual(lookedUp, ["71", "71", "71"]);
    assert.equal(result.archived, 4);
    assert.deepEqual([...originals], [...directSources, "pessoas"]);
    assert.deepEqual([...links], scenario.expectedYard ? directSources.map((table) => [table, scenario.expectedYard]) : []);
    assert.deepEqual(issues.filter((issue) => issue.reason === "Correspondência de pátio ausente.").map((issue) => issue.sourceTable),
      scenario.expectedYard ? [] : directSources);
    for (const table of otherSources) assert.equal(links.has(table), false, table);
  });
}

test("T-08A-M05-01: filial conhecida divergente não vincula split e o caso divergent do pátio continua em espera", async () => {
  const issues: LegacyImportIssueDraft[] = [];
  const archived: [string, string | null][] = [];
  const target = {
    async archive(record, candidate?: { readonly id: string; readonly branchId: string | null }) {
      archived.push([record.sourceTable, candidate?.id ?? null]);
    },
    async hold(issue) { issues.push(issue); },
    async resolveRecordYards() { return [otherYard]; },
    async hasMap() { return true; },
    async resolveYardId() { return otherYard.id; },
    async resolveYardBranchId() { return otherYard.branchId; },
    async findActiveYardPayoutProfile() { throw new Error("Pátio divergente não lê perfil."); },
    async loadFiscalProfile() { throw new Error("Pátio divergente não lê perfil fiscal."); },
  } satisfies M05ArchiveTarget & { resolveRecordYards(): Promise<readonly (typeof yard | null)[]> };
  const result = await archiveLegacyM05({
    sourceSystem: "synthetic-m05", importBatchId: "batch", inventory,
    sourceOrganizationMap: { "2": yard.branchId },
    rows: {
      patios: [row("patios", "71", { pa_empresa: "2" })],
      patio_split: [row("patio_split", "72", { ps_empresa: "2", ps_patio: "71", ps_perc: "100" })],
      itens_planilha_setor_split: [row("itens_planilha_setor_split", "73", { ips_empresa: "2", ips_patio: "71", ips_perc: "100" })],
    },
  }, target);
  assert.deepEqual(archived, directSources.map((table) => [table, null]));
  assert.deepEqual(issues.map(({ sourceTable, issueCode }) => [sourceTable, issueCode]), [
    ["patios", "PATIO_FILIAL_DIVERGENTE"], ["patio_split", "M05_E04"], ["itens_planilha_setor_split", "M05_E04"],
  ]);
  assert.deepEqual(result.payoutDecisions, []);
});
