// B-LEG-M07-08 — "nenhuma nota antiga é reemitida": o caminho da carga fiscal não alcança o módulo fiscal vivo,
// emissor, gateway, cobrança, notificação ou job, e nada sai pela rede. Prova por varredura do grafo + comportamento.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import { LegacyFiscalArchiveRunner } from "../src/modules/legacy-import/importers/fiscal-documents.js";
import type {
  CommitLegacyImportTableInput,
  CreateLegacyImportBatchInput,
  LegacyImportRepository,
  ResumeLegacyImportBatchInput,
} from "../src/modules/legacy-import/legacy-import.types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "src/modules/legacy-import/importers/fiscal-documents.ts";
const FORBIDDEN_MODULE = /(gateway|asaas|payment|billing|charg|invoice|nfse|nfe|notification|notify|mail|sms|whatsapp|push|outbox|queue|jobs?\b|\.jobs|scheduler|cron|webhook|emitter|providers)/i;
const LIVE_FISCAL_MODULE = "src/modules/fiscal/";
const ALLOWED_PACKAGES = new Set(["@prisma/client", "node:crypto", "node:util"]);
// Par nomeado: `zod` só confere a forma da linha do extrato antigo, em memória. Qualquer outro arquivo com ele segue acusado.
const SHAPE_CHECK_PACKAGES = new Set(["src/modules/legacy-import/m03-payment-statement.service.ts -> zod"]);
const FORBIDDEN_CALL = /(?<![.\w])(fetch|XMLHttpRequest|axios|got|undici|spawn|exec|execFile)\s*\(|\b(?:http|https|net|dgram|child_process)\.\w+\s*\(/;

type Edge = { readonly from: string; readonly specifier: string; readonly typeOnly: boolean };

function importsOf(file: string): Edge[] {
  const source = readFileSync(path.join(ROOT, file), "utf8");
  const edges: Edge[] = [];
  const pattern = /^\s*(import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const match of source.matchAll(pattern)) edges.push({ from: file, specifier: match[3]!, typeOnly: Boolean(match[2]) });
  return edges;
}

function resolveLocal(from: string, specifier: string): string {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier)).replace(/\.js$/, ".ts");
  if (!existsSync(path.join(ROOT, base))) throw new Error(`import não resolvido: ${specifier} em ${from}`);
  return base;
}

function runtimeGraph() {
  const files = new Set<string>();
  const packages = new Set<string>();
  const typeOnly: Edge[] = [];
  const pending = [ENTRY];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const edge of importsOf(file)) {
      if (edge.typeOnly) {
        typeOnly.push(edge);
        continue;
      }
      if (edge.specifier.startsWith(".")) pending.push(resolveLocal(file, edge.specifier));
      else if (!SHAPE_CHECK_PACKAGES.has(`${file} -> ${edge.specifier}`)) packages.add(edge.specifier);
    }
  }
  return { files, packages, typeOnly };
}

test("B-LEG-M07-08 R1: o grafo da carga fiscal não alcança emissão, gateway, cobrança, notificação nem job", () => {
  const graph = runtimeGraph();
  assert.ok(graph.files.has(ENTRY));
  // Uma exceção nomeada: o leitor puro do extrato antigo (CSV → fatos, só `zod` e o leitor de CSV). Ele segue no grafo:
  // o que importar e o que chamar continuam sob as demais guardas.
  const statementParser = "src/modules/legacy-import/m03-payment-statement.service.ts";
  assert.deepEqual([...graph.files].filter((file) => file !== statementParser && FORBIDDEN_MODULE.test(file)), [], "módulo de efeito externo no caminho");
  assert.deepEqual([...graph.files].filter((file) => file.startsWith(LIVE_FISCAL_MODULE)), [], "módulo fiscal vivo (emissão) no caminho");
  assert.deepEqual([...graph.packages].filter((name) => !ALLOWED_PACKAGES.has(name)).sort(), [], "pacote fora da lista fechada");
  assert.deepEqual(graph.typeOnly.filter((edge) => FORBIDDEN_MODULE.test(edge.specifier) || edge.specifier.includes("modules/fiscal/")), [], "nem por tipo");
  assert.deepEqual([...graph.files].filter((file) => FORBIDDEN_CALL.test(readFileSync(path.join(ROOT, file), "utf8"))), [], "chamada de rede ou processo");
});

test("B-LEG-M07-08 R2: a carga só escreve arquivo, correspondência e espera; nenhuma chamada de rede", async () => {
  const calls: string[] = [];
  const repository = new RecordingRepository(calls);
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (() => {
    networkCalls += 1;
    throw new Error("rede proibida na carga do arquivo fiscal");
  }) as typeof fetch;
  const tenantId = randomUUID();
  try {
    const result = await new LegacyFiscalArchiveRunner(repository).run({
      tenantId,
      sourceSystem: "patio_legacy",
      sourceSnapshot: "synthetic-sha256",
      extractorVersion: "v1",
      transformerVersion: "v1",
      dictionaryVersion: "v1",
      scope: "fiscal",
      tables: [
        { name: "documentos_fiscais", rows: [fiscalRow()] },
        { name: "tabela_servicos", rows: [] },
        { name: "unid_fed", rows: [{ uf_uf: "SP", uf_cod_ibge: "35", uf_aliqinterna: "18" }] },
      ],
      manifest: { documentos_fiscais: 1, tabela_servicos: 0, unid_fed: 1 },
      sourceOrganizationMapVersion: "synthetic-approved-map-v1",
      sourceOrganizationMap: {},
    });
    assert.equal(result.batch.state, "done");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(networkCalls, 0);
  const allowed = new Set(["createBatch", "findBatch", "commitTable", "resumeBatch", "listTenantBranches", "readLegacyImportBranchBinding", "countOpenBlockingIssues"]);
  assert.deepEqual([...new Set(calls)].filter((name) => !allowed.has(name)), [], "só chamadas de carga");
  assert.ok(calls.includes("commitTable"));
  for (const commit of repository.commits) {
    for (const record of commit.records) {
      assert.equal(record.sourceTable === "documentos_fiscais" || record.sourceTable === "unid_fed" || record.sourceTable === "tabela_servicos", true);
      for (const map of record.recordMaps) assert.equal(map.sourceTable.startsWith("documentos_fiscais."), true);
    }
  }
});

function fiscalRow() {
  return {
    df_id: "1", df_id_nota: "1", df_id_veic: "10", df_empresa: "", df_setor: "", df_patio: "", df_uop: "",
    df_delegacia: "0", df_placa: "AAA0000", df_modelo: "NFS-e", df_numero: "100", df_emissao: "2026-05-10",
    df_nome: "", df_valor: "150.00", df_status: "Confirmada", df_apagado: "N", df_tipo: "NFS-e", df_serv: "1.01",
    df_json: "{\"numero\":\"100\"}",
  };
}

class RecordingRepository implements LegacyImportRepository {
  batch?: LegacyImportBatch;
  readonly commits: CommitLegacyImportTableInput[] = [];
  constructor(private readonly calls: string[]) {}

  async createBatch(_tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.calls.push("createBatch");
    const now = new Date();
    this.batch = {
      id: randomUUID(), tenant_id: _tenantId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
      transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
      source_organization_map_version: input.sourceOrganizationMapVersion ?? null, state: "planned", checkpoint: null,
      rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n, started_at: null, finished_at: null,
      operator_id: null, created_by: null, updated_by: null, created_at: now, updated_at: now,
    };
    return this.batch;
  }

  async findBatch(): Promise<LegacyImportBatch | null> {
    this.calls.push("findBatch");
    return this.batch ?? null;
  }

  async resumeBatch(_tenantId: string, _batchId: string, input: ResumeLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.calls.push("resumeBatch");
    this.batch = { ...this.batch!, checkpoint: input.checkpoint, state: input.state };
    return this.batch;
  }

  async commitTable(_tenantId: string, input: CommitLegacyImportTableInput) {
    this.calls.push("commitTable");
    this.commits.push(input);
    this.batch = { ...this.batch!, checkpoint: { nextTableIndex: input.nextTableIndex, lastTable: input.table }, state: "running" };
    return { batch: this.batch, records: input.records.map((record) => ({ id: randomUUID(), source_key: record.sourceKey }) as never) };
  }

  async listTenantBranches(): Promise<readonly { id: string; kind: string; status: string }[]> {
    this.calls.push("listTenantBranches");
    return [];
  }
  async readLegacyImportBranchBinding(): Promise<string | null> {
    this.calls.push("readLegacyImportBranchBinding");
    return null;
  }

  async countOpenBlockingIssues(): Promise<number> {
    this.calls.push("countOpenBlockingIssues");
    return 0;
  }

  async putRecordMap(): Promise<LegacyRecordMap> {
    this.calls.push("putRecordMap");
    throw new Error("not_used");
  }

  async persistDictionaryEntry(): Promise<void> {
    this.calls.push("persistDictionaryEntry");
  }

  async listRecordMapsBySource(): Promise<readonly LegacyRecordMap[]> {
    this.calls.push("listRecordMapsBySource");
    return [];
  }

  async listRecordMapsByNormalizedSource(): Promise<readonly LegacyRecordMap[]> {
    this.calls.push("listRecordMapsByNormalizedSource");
    return [];
  }
}
