import { request as httpRequest } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Prisma } from "@prisma/client";

import { isCutoverIdentity } from "../../src/modules/legacy-import/cutover-gates.js";
import type { CutoverIdentity } from "../../src/modules/legacy-import/cutover-origins.js";
import { OperationalEvidenceError, type RehearsalContext } from "../../src/modules/legacy-import/operational-evidence.js";
import { readReconciliationBatchTx } from "../../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { readCombinedCutoverReconciliation } from "../../src/modules/legacy-import/reconciliation.service.js";
import { dryRehearsalPhases } from "../../src/modules/legacy-import/rehearsal.service.js";
import { readStrict } from "./cutover-transition.js";
import { compareLoadFingerprints, isTenantId, readLoadFingerprint, type LoadFingerprint } from "./load-fingerprint.js";
import {
  measureFile, readLocalDatabase, readOnlyTenant, readPrivateJson, recordEvidence, resolveReceiptDestination, writeReceipt,
} from "./operational-evidence.js";
import {
  buildReturnProof,
  readMaxWorkSeconds, readTechnicalConfirmation, runReturnOnCopy, type ReturnPeople, type ReturnPhase, type ReturnOnCopyRecord,
} from "./rehearsal-returns.js";

/** Pedido privado do ensaio. A pasta de trabalho fica fora do repositório e guarda uma leitura por execução. */
export type RehearsalStepConfig = {
  readonly organization_ref: string;
  readonly tenantId: string;
  readonly snapshot_path: string;
  readonly manifest_path: string;
  readonly work_folder: string;
  readonly api_url: string;
  /** Pátios do sistema antigo, na ordem da carga. */
  readonly yards: readonly string[];
  readonly restore_request: string;
  /** Quem carimba as duas voltas na cópia: Plataforma, gestor do grupo e Financeiro. */
  readonly return_people: ReturnPeople;
  /** Registro privado do responsável técnico para esta execução. */
  readonly technical_confirmation: string;
  /** Evidência financeira do mesmo corte: a cópia só abre com o portão financeiro aprovado. */
  readonly financial_evidence: string;
};
const CONFIG_KEYS = [
  "organization_ref", "tenantId", "snapshot_path", "manifest_path", "work_folder", "api_url", "yards", "restore_request",
  "return_people", "technical_confirmation", "financial_evidence",
] as const;
const PEOPLE = ["platform", "group", "finance"] as const;

export type EffectCounts = Readonly<Record<string, number>>;
type YardRun = { readonly batchId: string; readonly state: string; readonly rowsRead: string };
export type LoadRecord = { readonly elapsed_ms: number; readonly rows_read: string; readonly batches: readonly string[]; readonly database_bytes: string };
type Volume = { readonly media_bytes: string; readonly database_bytes: string; readonly rejections: Readonly<Record<string, string>> };

export type RehearsalStepPorts = {
  measureFile(path: string): Promise<{ readonly sha256: string }>;
  readEffects(): Promise<EffectCounts>;
  loadYard(yard: string): Promise<YardRun>;
  readFingerprint(): Promise<LoadFingerprint>;
  readDatabaseBytes(): Promise<string>;
  /** Cada lote carregado precisa estar concluído, com a conciliação dele gravada e pronta. */
  readReconciled(batches: readonly string[]): Promise<boolean>;
  restore(receiptPath: string): Promise<unknown>;
  runReturn(phase: ReturnPhase): Promise<ReturnOnCopyRecord>;
  readVolume(batches: readonly string[]): Promise<Volume>;
  save(name: string, value: unknown): Promise<void>;
  load(name: string): Promise<unknown>;
  readonly now: () => number;
  /** Hora do comando, para o recibo das voltas. */
  readonly clock: () => string;
};

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function isPeople(value: unknown): value is ReturnPeople {
  if (value === null || typeof value !== "object" || Object.keys(value).length !== PEOPLE.length) return false;
  const people = PEOPLE.map((role) => (value as Record<string, unknown>)[role]);
  return people.every(isTenantId) && new Set(people).size === PEOPLE.length;
}

export function readStepRequest(config: unknown, context: unknown): { config: RehearsalStepConfig; context: RehearsalContext } {
  const received = context as Partial<RehearsalContext> | null;
  const asked = config as Partial<Record<(typeof CONFIG_KEYS)[number], unknown>> | null;
  if (!received || !asked || typeof received !== "object" || typeof asked !== "object" || !isCutoverIdentity(received.identity) ||
      !filled(received.execution_ref) || !/^[a-zA-Z0-9_-]{1,80}$/.test(received.execution_ref) ||
      ![...dryRehearsalPhases, "probe"].includes(received.step as never) ||
      Object.keys(asked).length !== CONFIG_KEYS.length || !CONFIG_KEYS.every((key) => Object.hasOwn(asked, key)) ||
      !CONFIG_KEYS.every((key) => key === "yards" || key === "return_people" || filled(asked[key])) || !isTenantId(asked.tenantId) ||
      !Array.isArray(asked.yards) || asked.yards.length === 0 || !asked.yards.every((yard) => /^[1-9]\d*$/.test(String(yard))) ||
      new Set(asked.yards).size !== asked.yards.length || !isPeople(asked.return_people) || asked.organization_ref !== received.organization_ref) {
    return refuse("rehearsal_step_request_invalid");
  }
  return { config: asked as RehearsalStepConfig, context: received as RehearsalContext };
}

/** O retrato e o manifesto no disco continuam sendo os do corte aprovado. */
async function sourceMatches(ports: RehearsalStepPorts, config: RehearsalStepConfig, identity: CutoverIdentity): Promise<boolean> {
  const [snapshot, manifest] = [await ports.measureFile(config.snapshot_path), await ports.measureFile(config.manifest_path)];
  return snapshot.sha256 === identity.snapshot_sha256 && manifest.sha256 === identity.manifest_sha256;
}

async function loadTwice(config: RehearsalStepConfig, ports: RehearsalStepPorts): Promise<boolean> {
  const run = async () => {
    const runs: YardRun[] = [];
    for (const yard of config.yards) {
      const result = await ports.loadYard(yard);
      if (result.state !== "done" || !/^\d+$/.test(result.rowsRead) || !isTenantId(result.batchId)) refuse("rehearsal_load_incomplete");
      runs.push(result);
    }
    return runs;
  };
  const started = ports.now();
  const first = await run();
  const elapsed_ms = ports.now() - started;
  const before = await ports.readFingerprint();
  const second = await run();
  const differences = compareLoadFingerprints(before, await ports.readFingerprint());
  const sameBatches = JSON.stringify(first.map((item) => item.batchId)) === JSON.stringify(second.map((item) => item.batchId));
  await ports.save("load", {
    elapsed_ms, rows_read: String(first.reduce((sum, item) => sum + BigInt(item.rowsRead), 0n)),
    batches: [...new Set(first.map((item) => item.batchId))], database_bytes: await ports.readDatabaseBytes(),
  } satisfies LoadRecord);
  await ports.save("load-differences", differences);
  return sameBatches && differences.length === 0;
}

async function probe(ports: RehearsalStepPorts) {
  const { elapsed_ms, rows_read, batches, database_bytes } = await ports.load("load") as LoadRecord;
  const volume = await ports.readVolume(batches);
  const largest = BigInt(database_bytes) > BigInt(volume.database_bytes) ? BigInt(database_bytes) : BigInt(volume.database_bytes);
  return {
    media_bytes: volume.media_bytes,
    peak_disk_bytes: String(largest + BigInt(volume.media_bytes)),
    throughput_per_second: String(BigInt(rows_read) * 1000n / BigInt(Math.max(1, Math.trunc(elapsed_ms)))),
    rejections: volume.rejections,
  };
}

/** O motivo de uma volta reprovada fica na pasta de trabalho; o recibo só diz que a fase não passou. */
async function runReturnPhase(phase: ReturnPhase, ports: RehearsalStepPorts, config: RehearsalStepConfig, identity: CutoverIdentity): Promise<boolean> {
  if (!await sourceMatches(ports, config, identity)) return false;
  const started_at = ports.clock();
  const record = await ports.runReturn(phase);
  const proof = record.status === "passed" ? buildReturnProof(phase, identity, record, started_at, ports.clock()) : null;
  await ports.save(phase, { ...record, proof });
  if (proof && phase === "return_post_open") {
    const earlier = (await ports.load("return_pre_open") as { readonly proof: unknown }).proof;
    // As duas provas juntas, no formato que `cutover.sh` lê em `rollbackReceipts`.
    if (earlier) await ports.save("rollback-receipts", { identity, content: [earlier, proof] });
  }
  return proof !== null;
}

/** Uma fase por chamada. */
export async function runRehearsalStep(rawConfig: unknown, rawContext: unknown, ports: RehearsalStepPorts) {
  const { config, context: { step, ...scope } } = readStepRequest(rawConfig, rawContext);
  if (step === "probe") return probe(ports);
  const phases: Record<typeof step, () => Promise<boolean>> = {
    async source_frozen() {
      await ports.save("effects", await ports.readEffects());
      return sourceMatches(ports, config, scope.identity);
    },
    load: () => loadTwice(config, ports),
    async reconciliation() {
      const { batches } = await ports.load("load") as LoadRecord;
      return batches.length > 0 && await ports.readReconciled(batches);
    },
    async restore() {
      await ports.restore(config.restore_request);
      return true;
    },
    return_pre_open: () => runReturnPhase("return_pre_open", ports, config, scope.identity),
    return_post_open: () => runReturnPhase("return_post_open", ports, config, scope.identity),
    async external_effects() {
      const before = await ports.load("effects") as EffectCounts;
      const after = await ports.readEffects();
      const names = Object.keys(after);
      // Uma fila que não foi medida no início não prova ausência de envio.
      return names.length > 0 && names.length === Object.keys(before).length && names.every((name) => before[name] === after[name]);
    },
  };
  return {
    organization_ref: scope.organization_ref, execution_ref: scope.execution_ref, identity: scope.identity,
    phase: step, status: await phases[step]() ? "passed" as const : "failed" as const,
  };
}

/** Tudo o que já saiu, ou pode ter saído, para fora do ERP nesta organização. */
export async function readExternalEffects(tx: Prisma.TransactionClient, tenantId: string): Promise<EffectCounts> {
  const tenant = { tenant_id: tenantId };
  // Soma as tentativas, não as linhas: reenviar algo já tentado também é envio.
  const attempts = { where: tenant, _sum: { attempts: true } } as const;
  const dispatches = { where: tenant, _sum: { dispatch_generation: true } } as const;
  return {
    patio_charge: (await tx.patioChargeOutbox.aggregate(attempts))._sum.attempts ?? 0,
    payout: (await tx.payoutOutboxEvent.aggregate(attempts))._sum.attempts ?? 0,
    auction_lot: (await tx.auctionLotDispatchOutbox.aggregate(attempts))._sum.attempts ?? 0,
    auction_mail: await tx.auctionLotDispatchAttempt.count({ where: tenant }),
    impound: (await tx.impoundOutboxEvent.aggregate(attempts))._sum.attempts ?? 0,
    billing: (await tx.billingOutbox.aggregate(attempts))._sum.attempts ?? 0,
    vehicle_direct: await tx.vehicleDirectChargeOutbox.count({ where: { ...tenant, state: { not: "ready" } } }),
    service_invoice: (await tx.fiscalDocument.aggregate(dispatches))._sum.dispatch_generation ?? 0,
    transport_invoice: (await tx.fiscalCteDocument.aggregate(dispatches))._sum.dispatch_generation ?? 0,
  };
}

export async function readVolume(tx: Prisma.TransactionClient, tenantId: string, batches: readonly string[]): Promise<Volume> {
  const media = await tx.historicalAttachment.aggregate({ where: { tenant_id: tenantId, status: "stored" }, _sum: { size_bytes: true } });
  const issues = await tx.legacyImportIssue.groupBy({
    by: ["issue_code"], where: { tenant_id: tenantId, import_batch_id: { in: [...batches] } }, _count: { _all: true },
  });
  return {
    media_bytes: String(media._sum.size_bytes ?? 0n), database_bytes: await readDatabaseBytes(tx),
    rejections: Object.fromEntries(issues.map((issue) => [issue.issue_code, String(issue._count._all)])),
  };
}

export async function batchesReconciled(
  tx: Pick<Prisma.TransactionClient, "legacyImportBatch">, tenantId: string, identity: RehearsalContext["identity"], batches: readonly string[],
): Promise<boolean> {
  for (const batchId of batches) {
    const batch = await readReconciliationBatchTx(tx, tenantId, batchId);
    const ready = batch.expectedVersions === undefined
      ? batch.complete && batch.rows.length > 0 && batch.rows.every((row) => row.status === "ready")
      : !!readCombinedCutoverReconciliation(batch, identity, batchId)?.content;
    if (!ready) return false;
  }
  return true;
}

const readDatabaseBytes = async (tx: Prisma.TransactionClient) => {
  const [row] = await tx.$queryRaw<[{ bytes: string }]>`SELECT pg_database_size(current_database())::text AS bytes`;
  return row.bytes;
};

/** Só a API desta máquina. A carga pode levar horas, então a chamada não tem limite de espera. */
export function postLocalLoad(apiUrl: string, token: string | undefined, yard: string): Promise<YardRun> {
  let url: URL;
  try {
    url = new URL("/api/v1/legacy-import/run", apiUrl);
  } catch {
    return refuse("rehearsal_api_invalid");
  }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) refuse("rehearsal_api_not_local");
  if (!token) refuse("rehearsal_api_token_required");
  const body = JSON.stringify({ targetYardLegacyId: yard, dryRun: false });
  return new Promise((done, fail) => {
    const call = httpRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: `Bearer ${token}` },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", fail);
      response.on("end", () => {
        try {
          if (response.statusCode !== 200) refuse("rehearsal_load_refused");
          const { batchId, state, rowsRead } = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { data: YardRun }).data;
          done({ batchId, state, rowsRead });
        } catch (error) {
          fail(error);
        }
      });
    });
    call.on("error", fail);
    call.end(body);
  });
}

function realPorts(config: RehearsalStepConfig, context: RehearsalContext, env: NodeJS.ProcessEnv): RehearsalStepPorts {
  const database = readLocalDatabase(env.DATABASE_URL, "source");
  const read = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => readOnlyTenant(database, config.tenantId, work);
  const file = (name: string) => join(config.work_folder, `${context.execution_ref}-${name}.json`);
  return {
    measureFile,
    readEffects: () => read((tx) => readExternalEffects(tx, config.tenantId)),
    loadYard: (yard) => postLocalLoad(config.api_url, env.ERP_REHEARSAL_TOKEN, yard),
    readFingerprint: () => read((tx) => readLoadFingerprint(tx, config.tenantId)),
    readDatabaseBytes: () => read(readDatabaseBytes),
    readReconciled: (batches) => read((tx) => batchesReconciled(tx, config.tenantId, context.identity, batches)),
    restore: (request) => recordEvidence(["measured_restore", request, file("restore")], env),
    runReturn: async (phase) => runReturnOnCopy(phase, database, {
      tenantId: config.tenantId, identity: context.identity, executionRef: context.execution_ref, people: config.return_people,
      confirmationRef: await readTechnicalConfirmation(config.technical_confirmation, context.organization_ref, context.execution_ref),
      maxWorkSeconds: readMaxWorkSeconds(env.LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS),
    }, () => readStrict(config.financial_evidence), env),
    readVolume: (batches) => read((tx) => readVolume(tx, config.tenantId, batches)),
    save: async (name, value) => writeReceipt(await resolveReceiptDestination(file(name)), value),
    load: (name) => readPrivateJson(file(name)),
    now: () => Math.trunc(performance.now()),
    clock: () => new Date().toISOString(),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.env.NODE_ENV === "production") refuse("evidence_production_forbidden");
    if (process.argv.length !== 3) refuse("rehearsal_step_usage");
    const raw = await readPrivateJson(process.argv[2]!);
    const received: unknown = JSON.parse(process.env.ERP_REHEARSAL_CONTEXT ?? "null");
    const { config, context } = readStepRequest(raw, received);
    console.log(JSON.stringify(await runRehearsalStep(config, context, realPorts(config, context, process.env))));
  } catch (error) {
    console.error(error instanceof OperationalEvidenceError ? error.reason : "rehearsal_step_failed");
    process.exitCode = 1;
  }
}
