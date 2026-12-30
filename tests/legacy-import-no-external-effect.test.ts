// B-LEG-M14-05 aceite (2) e (4) — o caminho de carga do legado não tem efeito externo.
// Duas provas complementares, sem banco:
//   (1) VARREDURA do grafo de imports EM TEMPO DE EXECUÇÃO, transitiva, a partir do serviço, do runner, do
//       transformador e do repositório: nenhum módulo de gateway, cobrança, pagamento, fiscal, notificação, e-mail,
//       fila ou job; e nenhum pacote fora da lista fechada (fail-closed: pacote novo no caminho deixa o teste vermelho).
//   (2) COMPORTAMENTO: o lote sintético das 27 tabelas roda duas vezes (carga + replay) com `fetch` sob espião e um
//       repositório que registra cada chamada; nada sai pela rede e o repositório só recebe as chamadas de carga.
// A prova com banco (nenhum processo vivo, diária ou aviso criado) é `tests/legacy-import-jobs-freeze-db.test.ts`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { LegacyImportBatch, LegacyRecordMap, Prisma } from "@prisma/client";

import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import type {
  CommitLegacyImportTableInput,
  CreateLegacyImportBatchInput,
  LegacyImportRepository,
  ProjectLegacyM09FoundationInput,
  ResumeLegacyImportBatchInput,
} from "../src/modules/legacy-import/legacy-import.types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY_POINTS = [
  "src/modules/legacy-import/legacy-import.service.ts",
  "src/modules/legacy-import/import-batch.runner.ts",
  "src/modules/legacy-import/legacy-row.transformer.ts",
  "src/modules/legacy-import/legacy-import-prisma.repository.ts",
];
const FORBIDDEN_MODULE = /(gateway|asaas|payment|billing|charg|invoice|fiscal|nfse|nfe|notification|notify|mail|sms|whatsapp|push|outbox|queue|jobs?\b|\.jobs|scheduler|cron|webhook)/i;
const ALLOWED_PACKAGES = new Set(["@prisma/client", "node:crypto", "node:util"]);
// Dois pares nomeados: a régua de criação LÊ config/requisitos-de-criacao.json. Qualquer outro arquivo com esses pacotes continua acusado.
const CRITERIA_FILE_PACKAGES = new Set(["node:fs", "node:url"].map((name) => `src/modules/creation-requirements/creation-requirements.ts -> ${name}`));
// Pares nomeados: `zod` só confere a forma de um dado em memória (mapa de permissões, recibo da decisão da virada, extrato antigo).
const SHAPE_CHECK_PACKAGES = new Set([
  "src/modules/legacy-import/legacy-user-reconciliation.ts -> zod",
  "src/modules/legacy-import/m03-payment-statement.service.ts -> zod",
  "src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.ts -> zod",
]);
// Chamada solta (não método: `regex.exec(` é leitura) ou de módulo de rede/processo.
const FORBIDDEN_CALL = /(?<![.\w])(fetch|XMLHttpRequest|axios|got|undici|spawn|exec|execFile)\s*\(|\b(?:http|https|net|dgram|child_process)\.\w+\s*\(/;

// O nome literal do plano contém "nfe" dentro de "conference". Só esse trecho dos dois caminhos
// é normalizado; os imports desses arquivos continuam no grafo e sujeitos a todas as demais guardas.
function forbiddenModulePath(file: string): boolean {
  // Leitor puro do extrato antigo (CSV → fatos): o nome diz "payment", mas ele não paga nem cobra. Segue no grafo, sob as
  // guardas de pacote, de tipo e de chamada.
  if (file === "src/modules/legacy-import/m03-payment-statement.service.ts") return false;
  const names = new Set([
    "src/modules/legacy-import/importers/m03-conference-evidence.ts",
    "src/modules/legacy-import/importers/m03-conference-evidence.import.ts",
  ]);
  return FORBIDDEN_MODULE.test(names.has(file) ? file.replace("conference", "conf") : file);
}

type Edge = { readonly from: string; readonly specifier: string; readonly typeOnly: boolean };

function importsOf(file: string): Edge[] {
  const source = readFileSync(path.join(ROOT, file), "utf8");
  const edges: Edge[] = [];
  const pattern = /^\s*(import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm;
  for (const match of source.matchAll(pattern)) {
    edges.push({ from: file, specifier: match[3]!, typeOnly: Boolean(match[2]) });
  }
  return edges;
}

function resolveLocal(from: string, specifier: string): string {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier)).replace(/\.js$/, ".ts");
  if (!existsSync(path.join(ROOT, base))) throw new Error(`import não resolvido: ${specifier} em ${from}`);
  return base;
}

function runtimeGraph(): { files: Set<string>; packages: Set<string>; typeOnly: Edge[] } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const typeOnly: Edge[] = [];
  const pending = [...ENTRY_POINTS];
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
      else if (!CRITERIA_FILE_PACKAGES.has(`${file} -> ${edge.specifier}`) && !SHAPE_CHECK_PACKAGES.has(`${file} -> ${edge.specifier}`)) packages.add(edge.specifier);
    }
  }
  return { files, packages, typeOnly };
}

test("B-LEG-M14-05 C2/C4 varredura: o grafo de execução do importador não alcança gateway, cobrança, fiscal, notificação nem job", () => {
  const graph = runtimeGraph();
  assert.ok(graph.files.size >= ENTRY_POINTS.length, "o grafo inclui os pontos de entrada");
  const forbiddenFiles = [...graph.files].filter(forbiddenModulePath);
  assert.deepEqual(forbiddenFiles, [], "módulo proibido no caminho de carga");
  const unexpectedPackages = [...graph.packages].filter((name) => !ALLOWED_PACKAGES.has(name)).sort();
  assert.deepEqual(unexpectedPackages, [], "pacote fora da lista fechada no caminho de carga");
  // Uma exceção nomeada (B-LEG-M03-11a): a triagem de cartão usa SÓ o tipo da entrada do arquivo fiscal antigo, que mora
  // no próprio importador e não alcança o módulo fiscal vivo. Qualquer outro par arquivo → módulo continua proibido.
  const forbiddenTypeImports = graph.typeOnly.filter((edge) => FORBIDDEN_MODULE.test(edge.specifier) &&
    !(edge.from === "src/modules/legacy-import/card-sanitizer.ts" && edge.specifier === "./importers/fiscal-documents.js") &&
    // B-LEG-M04-08: o item do veículo usa SÓ o nome do tipo da cobrança (`ChargeKind`); nada da cobrança entra em execução.
    !(edge.from === "src/modules/legacy-import/importers/m04-vehicle-items.ts" && edge.specifier === "../../charging/charge.types.js"));
  assert.deepEqual(forbiddenTypeImports, [], "nem por tipo o caminho de carga depende de módulo de efeito externo");
  const callers = [...graph.files].filter((file) => FORBIDDEN_CALL.test(readFileSync(path.join(ROOT, file), "utf8")));
  assert.deepEqual(callers, [], "chamada de rede ou de processo no caminho de carga");
});

test("B-LEG-M14-05 C2/C4 varredura (controle): a régua acusa um import proibido e um pacote fora da lista", () => {
  assert.equal(forbiddenModulePath("src/modules/legacy-import/importers/m03-conference-evidence.ts"), false);
  assert.equal(forbiddenModulePath("src/modules/legacy-import/importers/m03-conference-evidence.import.ts"), false);
  assert.equal(forbiddenModulePath("src/modules/nfe/adapter.ts"), true);
  assert.equal(forbiddenModulePath("src/modules/legacy-import/importers/m03-conference-evidence-nfe.ts"), true);
  assert.ok(FORBIDDEN_MODULE.test("src/modules/billing/payment-gateway.port.ts"));
  assert.ok(FORBIDDEN_MODULE.test("src/modules/notifications/notification.service.ts"));
  assert.ok(FORBIDDEN_MODULE.test("src/jobs/daily-fee.job.ts"));
  assert.ok(FORBIDDEN_CALL.test("await fetch(url)"));
  assert.ok(FORBIDDEN_CALL.test("https.request(options)"));
  assert.equal(FORBIDDEN_CALL.test("/^x$/.exec(value)"), false, "método de regex não é chamada de processo");
  assert.equal(ALLOWED_PACKAGES.has("axios"), false);
  const synthetic = 'import { x } from "../billing/asaas.adapter.js";\nimport type { Y } from "./a.js";\n';
  const edges = [...synthetic.matchAll(/^\s*(import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm)];
  assert.deepEqual(edges.map((match) => [match[3], Boolean(match[2])]), [["../billing/asaas.adapter.js", false], ["./a.js", true]]);
});

test("B-LEG-M14-05 C2 comportamento: carga e replay das 27 tabelas não chamam a rede e só tocam o repositório de carga", async () => {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    throw new Error("rede proibida no importador");
  }) as typeof fetch;
  try {
    const repository = new RecordingRepository(calls);
    const service = new LegacyImportService(new LegacyImportBatchRunner(repository));
    const actor = { tenantId, userId: randomUUID(), roles: ["platform_admin"], permissions: ["platform:legacy-import:run"] } as never;
    const input = syntheticInput();
    const first = await service.run(actor, input);
    assert.equal(first.state, "done");
    const replay = await service.run(actor, { ...input, existingBatchId: first.id });
    assert.equal(replay.state, "done");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(networkCalls, 0, "nenhuma chamada de rede");
  const allowed = new Set([
    "createBatch", "findBatch", "commitTable", "resumeBatch", "listTenantBranches", "readLegacyImportBranchBinding", "countOpenBlockingIssues",
  ]);
  assert.deepEqual([...new Set(calls)].filter((name) => !allowed.has(name)), [], "só chamadas de carga");
  assert.ok(calls.includes("commitTable"));
});

const tenantId = randomUUID();

test("ensaio não alcança efeito externo", async (t) => {
  const fixture = JSON.parse(readFileSync(path.join(ROOT, "tests/fixtures/leg-m09-07-rehearsal.json"), "utf8"));
  const calls: string[] = [];
  const externalPort = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  const project = t.mock.method(RecordingRepository.prototype, "projectM09Foundation");
  const runner = new LegacyImportBatchRunner(new RecordingRepository(calls));
  const input = {
    ...syntheticInput(),
    m09Projection: { ...fixture, inventory: [] },
  };

  const first = await runner.run(input);
  const replay = await runner.run({ ...input, existingBatchId: first.id });

  assert.equal(first.state, "done");
  assert.equal(replay.state, "done");
  assert.equal(project.mock.callCount(), 2);
  assert.deepEqual(project.mock.calls.map(({ arguments: [, request] }) => request.atendimentoRows),
    [fixture.atendimentoRows, fixture.atendimentoRows]);
  assert.equal(externalPort.mock.callCount(), 0, "porta externa fictícia foi chamada");
});

test("M09 encaminha o operador autenticado da organização em cada lote", async (t) => {
  const fixture = JSON.parse(readFileSync(path.join(ROOT, "tests/fixtures/leg-m09-07-rehearsal.json"), "utf8"));
  const repository = new RecordingRepository([]);
  const project = t.mock.method(repository, "projectM09Foundation");
  const service = new LegacyImportService(new LegacyImportBatchRunner(repository));
  const operator = randomUUID();
  const actor = { tenantId, userId: operator, roles: ["tenant_admin"], permissions: ["legacy_import:run"] } as never;
  const input = { ...syntheticInput(), m09Projection: { ...fixture, inventory: [] } };

  const original = await service.run(actor, input);
  const reload = await service.run(actor, { ...input, sourceSnapshot: "synthetic-m09-reload" });

  assert.notEqual(reload.id, original.id);
  assert.deepEqual(project.mock.calls.map(({ arguments: [organizationId, request] }) => ({
    organizationId,
    batch: request.importBatchId,
    operator: request.actorUserId,
  })), [
    { organizationId: tenantId, batch: original.id, operator },
    { organizationId: tenantId, batch: reload.id, operator },
  ]);
});

class RecordingRepository implements LegacyImportRepository {
  private batch?: LegacyImportBatch;
  constructor(private readonly calls: string[]) {}
  async createBatch(_tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.calls.push("createBatch");
    const now = new Date();
    this.batch = {
      id: randomUUID(), tenant_id: tenantId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
      transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
      target_yard_legacy_id: input.targetYardLegacyId ?? null, source_organization_map_version: input.sourceOrganizationMapVersion ?? null, dry_run: false, state: "planned", checkpoint: null,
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
    this.batch = { ...this.batch!, checkpoint: input.checkpoint as Prisma.JsonObject, state: input.state };
    return this.batch;
  }
  async commitTable(_tenantId: string, input: CommitLegacyImportTableInput) {
    this.calls.push("commitTable");
    this.batch = { ...this.batch!, checkpoint: { nextTableIndex: input.nextTableIndex, lastTable: input.table }, state: "running" };
    return { batch: this.batch, records: [] };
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
  async projectM09Foundation(_tenantId: string, _input: ProjectLegacyM09FoundationInput) {
    this.calls.push("projectM09Foundation");
    return { archived: 0, held: 0, callsHeldWithoutYard: 0, units: 0, providerVehicles: 0,
      authorizations: 0, towDrivers: 0, credentials: 0, removalCalls: 0, veiculoFields: 0, seguradoraArchived: 0 };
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

function syntheticInput() {
  const plan = compileLegacyColumnPlan(readInventory());
  const byTable = new Map<string, (typeof plan)[number][]>();
  for (const column of plan) byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
  const tables = [...byTable.keys()].sort().map((name) => {
    const columns = byTable.get(name)!;
    const key = columns.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column;
    const rows = key
      ? [Object.fromEntries(columns.map((column) => [
          column.column,
          column.column === key ? "1"
            : column.destination === "structure_only" || column.destination === "money_transport" || /(?:^|_)empresa$|(?:^|_)matriz$/.test(column.column) ? ""
              : `synthetic-${column.column}`,
        ]))]
      : [];
    return { name, keyColumns: [key ?? columns[0]!.column], rows };
  });
  return {
    tenantId,
    sourceSystem: "legacy-synthetic",
    sourceSnapshot: "synthetic-sha256",
    extractorVersion: "v1",
    transformerVersion: "v1",
    dictionaryVersion: "v1",
    scope: "archive" as const,
    columns: plan,
    tables,
    manifest: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: {},
  };
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(path.join(ROOT, "docs/migracao-legado/inventario-esquema-m14.csv"), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}
