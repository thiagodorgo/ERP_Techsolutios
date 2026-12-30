/** Ensaio do financeiro M03 com dado fictício: duas voltas completas, sem banco e sem chamada externa. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";

const INTERRUPTION = "legacy_m03_rehearsal_interruption";
const SOURCE_SYSTEM = "patio_legacy";
const SYNTHETIC_BATCH = "00000000-0000-4000-8000-000000000311";
const MONEY_COLUMNS = [["conta_corrente", "cc_id", "cc_saldo"], ["plataforma_valores", "pv_id", "pv_valor"]];

const digest = (value) => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

/** Recusa e conta toda saída HTTP durante o ensaio, mesmo que a camada chamadora esconda o erro. */
async function withoutExternalCalls(work) {
  const fetchBefore = globalThis.fetch;
  const patched = [[http, "request"], [http, "get"], [https, "request"], [https, "get"], [http2, "connect"]]
    .map(([module, name]) => [module, name, module[name]]);
  let calls = 0;
  const refuse = () => { calls += 1; throw new Error("legacy_m03_rehearsal_external_call"); };
  globalThis.fetch = async () => refuse();
  for (const [module, name] of patched) module[name] = refuse;
  syncBuiltinESMExports();
  try {
    return await work(() => calls);
  } finally {
    globalThis.fetch = fetchBefore;
    for (const [module, name, original] of patched) module[name] = original;
    syncBuiltinESMExports();
  }
}

/**
 * Uma volta: interrompe, retoma, repete e concilia. O destino volta à linha de base com ou sem falha.
 * O destino oferece `snapshot`, `load("interrupt" | "resume" | "replay")`, `reconcile` e `restoreBaseline`.
 */
async function rehearse(target, externalCalls) {
  const receipt = { baseline: await target.snapshot() };
  if (receipt.baseline.keys.length || Object.keys(receipt.baseline.counts).length) {
    throw new Error("legacy_m03_rehearsal_baseline_not_empty");
  }
  const restoreBaseline = (baseline) => target.restoreBaseline(baseline);
  const baselineSha256 = digest(receipt.baseline);
  let evidence;
  let failure;
  try {
    let interrupted = false;
    try {
      await target.load("interrupt");
    } catch (error) {
      if (error?.message !== INTERRUPTION) throw error;
      interrupted = true;
    }
    const partial = await target.snapshot();
    if (!interrupted || !partial.keys.length) throw new Error("legacy_m03_rehearsal_not_interrupted");
    await target.load("resume");
    const loaded = await target.snapshot();
    if (loaded.keys.length <= partial.keys.length) throw new Error("legacy_m03_rehearsal_resume_without_progress");
    await target.load("replay");
    const replayed = await target.snapshot();
    if (digest(replayed) !== digest(loaded)) throw new Error("legacy_m03_rehearsal_replay_changed_state");
    const reconciliation = await target.reconcile();
    if (reconciliation.status !== "ready") throw new Error("legacy_m03_rehearsal_reconciliation_blocked");
    evidence = {
      baseline_sha256: baselineSha256,
      interrupted_sha256: digest(partial),
      loaded_sha256: digest(loaded),
      replay_sha256: digest(replayed),
      reconciliation: reconciliation.status,
      reconciliation_sha256: reconciliation.integritySha256,
      counts: loaded.counts,
      counters: loaded.counters,
      money: loaded.money,
    };
  } catch (error) {
    failure = error;
  }
  await restoreBaseline(receipt.baseline);
  const restoredSha256 = digest(await target.snapshot());
  if (restoredSha256 !== baselineSha256) {
    throw new Error("legacy_m03_rehearsal_baseline_not_restored", { cause: failure });
  }
  if (externalCalls()) throw new Error("legacy_m03_rehearsal_external_call");
  if (failure) throw failure;
  const unsigned = { ...evidence, restored_sha256: restoredSha256, external_calls: externalCalls() };
  return { ...unsigned, integrity_sha256: digest(unsigned) };
}

/** Os dois ensaios partem de destinos vazios e precisam produzir o mesmo recibo. */
export async function runM03Rehearsals(targets) {
  if (!Array.isArray(targets) || targets.length !== 2 || targets[0] === targets[1]) {
    throw new Error("legacy_m03_two_rehearsals_required");
  }
  return withoutExternalCalls(async (externalCalls) => {
    const rehearsals = [];
    for (const target of targets) rehearsals.push(await rehearse(target, externalCalls));
    if (rehearsals[0].integrity_sha256 !== rehearsals[1].integrity_sha256) {
      throw new Error("legacy_m03_rehearsals_diverged");
    }
    return { schema_version: "m03_rehearsal@1", data: "synthetic", status: "passed", rehearsals };
  });
}

function inventoryRows(module) {
  return readFileSync(new URL(`../../docs/migracao-legado/inventario-esquema-${module}.csv`, import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => line.split(";"));
}

export const m03RehearsalInventory = () => inventoryRows("m03")
  .map(([table, column, description, usage]) => ({ itemId: `${table}.${column}`, description, usage }));

const m14RehearsalInventory = () => inventoryRows("m14")
  .map(([itemId, , , description, , usage]) => ({ itemId, description, usage }));

/** Fontes de pagamento fictícias: mais de uma página, os três estados conhecidos e centavos acima do inteiro seguro. */
export function syntheticM03RehearsalRows() {
  const columns = m03RehearsalInventory().map(({ itemId }) => itemId.split("."));
  const row = (table, values) => ({
    ...Object.fromEntries(columns.filter(([name]) => name === table).map(([, column]) => [column, null])), ...values,
  });
  const states = ["Autorizado", "Pendente", "Cancelado"];
  return {
    conta_corrente: Array.from({ length: 151 }, (_, index) => row("conta_corrente", {
      cc_id: String(index + 1).padStart(3, "0"),
      cc_saldo: index === 150 ? "90071992547409.93" : "1.05",
      cc_status_nome: states[index % states.length],
    })),
    contas: ["1", "2", "3"].map((ct_id) => row("contas", { ct_id, ct_idtransaction: `REF-SINTETICO-${ct_id}` })),
    plataforma: [row("plataforma", { pl_id: "1", pl_nome: "Meio SINTETICO" })],
    plataforma_valores: [row("plataforma_valores", { pv_id: "1", pv_id_plataforma: "1", pv_valor: "2.50" })],
  };
}

/** Entrada do carregador real para as fontes M03; as tabelas M14 seguem vazias. */
export async function m03RehearsalInput(rows, { tenantId, sourceSnapshot }) {
  const { compileLegacyColumnPlan } = await import("../../src/modules/legacy-import/legacy-column-plan.js");
  const { M03_ARCHIVE_FINANCIAL_SOURCES } = await import("../../src/modules/legacy-import/importers/m03.js");
  const columns = compileLegacyColumnPlan(m14RehearsalInventory());
  const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({ name, keyColumns: [], rows: [] }));
  return {
    tenantId, sourceSystem: SOURCE_SYSTEM, sourceSnapshot, scope: "archive",
    extractorVersion: "m03-rehearsal-extractor@1", transformerVersion: "m03-rehearsal-transformer@1",
    dictionaryVersion: "m03-rehearsal-dictionary@1", columns, tables,
    manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    m03Projection: {
      inventory: m03RehearsalInventory(), rows,
      manifest: Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [table, rows[table]?.length ?? 0])),
    },
  };
}

/** Estado comparável, sem identificador gerado: contagens, contadores, dinheiro e chave com o hash do conteúdo. */
export function m03RehearsalState(records, counters) {
  const sorted = [...records].sort((left, right) => {
    const a = `${left.table}/${left.key}`;
    const b = `${right.table}/${right.key}`;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const counts = {};
  const money = {};
  for (const { table, payload } of sorted) {
    counts[table] = (counts[table] ?? 0) + 1;
    for (const [source, , column] of MONEY_COLUMNS) {
      if (source !== table || payload[column] == null) continue;
      const name = `${table}.${column}`;
      money[name] = String(BigInt(money[name] ?? 0) + BigInt(payload[column]));
    }
  }
  return { counts, counters, money, keys: sorted.map(({ table, key, payload }) => [`${table}/${key}`, digest(payload)]) };
}

function sourceCents(value) {
  const match = /^(\d+)\.(\d{2})$/.exec(value);
  if (!match) throw new Error("legacy_m03_rehearsal_source_money_invalid");
  return BigInt(match[1] + match[2]);
}

/** Paridade de chave e de centavo por lançamento, lida da origem fictícia e do destino por caminhos separados. */
export async function reconcileM03Rehearsal(rows, records) {
  const { reconcileLegacySnapshot } = await import("../../src/modules/legacy-import/reconciliation.engine.js");
  const { M03_KEY_COLUMNS } = await import("../../src/modules/legacy-import/importers/m03.js");
  const stored = new Map(records.map(({ table, key, payload }) => [`${table}/${key}`, payload]));
  return reconcileLegacySnapshot({
    batchId: SYNTHETIC_BATCH,
    tables: Object.entries(rows).map(([sourceTable, sourceRows]) => ({
      sourceTable,
      sourceKeys: sourceRows.map((row) => String(row[M03_KEY_COLUMNS[sourceTable]])),
      preservedKeys: records.filter(({ table }) => table === sourceTable).map(({ key }) => key),
      heldKeys: [], structureOnlyKeys: [],
    })),
    money: [], fiscal: [], media: [],
    parity: MONEY_COLUMNS.flatMap(([table, keyColumn, column]) => rows[table].map((row) => ({
      reportCode: `${table}.${column}.${row[keyColumn]}`,
      sourceCents: String(sourceCents(row[column])),
      targetCents: String(stored.get(`${table}/${row[keyColumn]}`)?.[column] ?? "0"),
    }))),
  });
}

/** Repositório de memória do ensaio seco: cada página entra inteira com o cursor, ou não entra. */
function createDryRepository(tamperStored) {
  let batch = null;
  let records = new Map();
  const save = (changes) => (batch = { ...batch, ...changes });
  const unexpected = async () => { throw new Error("legacy_m03_rehearsal_unexpected_write"); };
  return {
    records: () => [...records.values()],
    batch: () => batch,
    clear() { batch = null; records = new Map(); },
    createBatch: async (tenantId, input) => save({
      id: SYNTHETIC_BATCH, tenant_id: tenantId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
      transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
      source_organization_map_version: input.sourceOrganizationMapVersion ?? null, target_yard_legacy_id: null, state: "planned",
      checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
    }),
    findBatch: async () => batch,
    listTenantBranches: async () => [],
    readLegacyImportBranchBinding: async () => null,
    countOpenBlockingIssues: async () => 0,
    listRecordMapsBySource: async () => [],
    listRecordMapsByNormalizedSource: async () => [],
    projectBranches: async () => undefined,
    putRecordMap: unexpected,
    persistDictionaryEntry: unexpected,
    commitTable: async (_tenantId, input) => {
      if (input.records.length) return unexpected();
      return { batch: save({ state: "running", checkpoint: { nextTableIndex: input.nextTableIndex } }), records: [] };
    },
    projectM03Archive: async (_tenantId, input) => {
      const current = batch.checkpoint.m03 ?? null;
      if (digest(current) !== digest(input.expected)) throw new Error("legacy_m03_cursor_conflict");
      if (input.page.some(({ issues }) => issues.some(({ severity }) => severity === "blocking"))) return unexpected();
      const next = new Map(records);
      for (const { record } of input.page) {
        const id = `${record.sourceTable}/${record.sourceKey}`;
        if (next.has(id)) throw new Error("legacy_m03_rehearsal_duplicate_record");
        next.set(id, {
          table: record.sourceTable, key: record.sourceKey, payload: tamperStored?.(id, record.payload) ?? record.payload,
        });
      }
      const last = input.page.at(-1).record;
      const read = (current?.totals.read ?? 0) + input.page.length;
      records = next;
      return save({
        rows_read: BigInt(read), rows_written: BigInt(read),
        checkpoint: { ...batch.checkpoint, m03: {
          identity: input.identity, table: last.sourceTable, lastKey: last.sourceKey, complete: input.complete, byTable: {},
          totals: { read, written: read, held: 0, structureOnly: 0, work: 0 },
        } },
      });
    },
    resumeBatch: async (_tenantId, _batchId, input) => save({
      state: input.state, checkpoint: input.checkpoint, rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten,
      rows_held: input.counters.rowsHeld, rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
    }),
  };
}

/** Aciona o carregador real sobre um repositório; na interrupção, a segunda página falha antes de gravar. */
export function m03RehearsalLoader(repository, readInput, findBatchId) {
  const project = repository.projectM03Archive.bind(repository);
  return async (mode) => {
    const { LegacyImportBatchRunner } = await import("../../src/modules/legacy-import/import-batch.runner.js");
    let pages = 0;
    repository.projectM03Archive = async (...args) => {
      if (mode === "interrupt" && ++pages === 2) throw new Error(INTERRUPTION);
      return project(...args);
    };
    const existingBatchId = mode === "interrupt" ? undefined : await findBatchId();
    if (mode !== "interrupt" && !existingBatchId) throw new Error("legacy_m03_rehearsal_batch_missing");
    await new LegacyImportBatchRunner(repository).run({ ...await readInput(), ...(existingBatchId ? { existingBatchId } : {}) });
  };
}

export function m03RehearsalCounters(batch) {
  return batch ? {
    read: String(batch.rows_read), written: String(batch.rows_written),
    held: String(batch.rows_held), structureOnly: String(batch.rows_skipped_structure_only), state: batch.state,
  } : {};
}

/** @param {{ rows?: any, tamperStored?: (id: string, payload: any) => any }} [options] @returns {any} */
export function createM03DryRehearsalTarget({ rows = syntheticM03RehearsalRows(), tamperStored } = {}) {
  const repository = createDryRepository(tamperStored);
  return {
    snapshot: async () => m03RehearsalState(repository.records(), m03RehearsalCounters(repository.batch())),
    load: m03RehearsalLoader(repository, () => m03RehearsalInput(rows, {
      tenantId: "00000000-0000-4000-8000-000000000001", sourceSnapshot: "m03-rehearsal-synthetic",
    }), async () => repository.batch()?.id),
    reconcile: async () => reconcileM03Rehearsal(rows, repository.records()),
    restoreBaseline: async () => repository.clear(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, destination, ...extra] = process.argv.slice(2);
  if (mode !== "--dry-run" || !destination || extra.length) {
    console.error("Uso: node --import tsx scripts/legacy-import/m03-rehearsal.mjs --dry-run <recibo.json>");
    process.exitCode = 2;
  } else {
    try {
      const report = await runM03Rehearsals([createM03DryRehearsalTarget(), createM03DryRehearsalTarget()]);
      const { writeRehearsalReceiptFile } = await import("../../src/modules/legacy-import/rehearsal-receipt.js");
      await writeRehearsalReceiptFile(destination, `${JSON.stringify(report, null, 2)}\n`);
      console.log(report.rehearsals[0].integrity_sha256);
    } catch (error) {
      console.error(error?.code === "EEXIST" ? "legacy_m03_rehearsal_receipt_exists" : error?.message ?? "legacy_m03_rehearsal_failed");
      process.exitCode = 1;
    }
  }
}
