import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Prisma } from "@prisma/client";
import { createFinancialReadiness } from "../../src/modules/legacy-import/cutover-financial.js";
import { isCutoverIdentity, matchesCutoverIdentity } from "../../src/modules/legacy-import/cutover-gates.js";
import type { CutoverIdentity, CutoverOrigins } from "../../src/modules/legacy-import/cutover-origins.js";
import { acceptsOperationalReceipt, readPackageScope } from "../../src/modules/legacy-import/cutover-package.js";
import type { PrismaCutoverDryRunPorts } from "../../src/modules/legacy-import/cutover-state-prisma.repository.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import {
  M10_PARITY_REPORT_VERSION, type M10Counts, type M10ParityDimension, type M10ParityStatus,
} from "../../src/modules/legacy-import/reconciliation.types.js";

type Tx = Prisma.TransactionClient;
type Fields = Record<string, unknown>;

/** Registros privados no formato `{ identity, content }`. */
const recordNames = [
  "writeFreezeProbe", "mediaManifest", "optionalMediaRequests", "issueApprovals", "reconciliation", "acceptanceRehearsal",
  "flowInventory", "flowResults", "screenAcceptance", "rollbackReceipts", "rehearsalWindow", "areaRoster",
  "approvalRegister", "keyRotation", "publicEvidence", "financialEvidence",
] as const;
const receiptNames = ["technicalReceipt", "acceptanceReceipt", "restoreReceipt"] as const;
const byteNames = ["snapshot", "manifest", "backup"] as const;
export const CUTOVER_ORIGIN_NAMES = [...byteNames, ...receiptNames, ...recordNames] as const;
type RecordName = (typeof recordNames)[number];

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };
const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const asText = (counts: unknown) => isRecord(counts)
  ? Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, String(value)])) : {};

/**
 * Lê as origens privadas da virada a partir de um índice `nome -> arquivo`. O que o ERP mede não entra por
 * arquivo: pendências, paridade do acervo e conciliação da carga saem do banco, na transação do ensaio seco.
 * Uma origem ausente mantém o portão dela bloqueado; nome desconhecido ou arquivo ilegível para o comando.
 */
export async function loadCutoverPorts(
  index: unknown, identity: CutoverIdentity, now: () => Date = () => new Date(),
): Promise<Pick<PrismaCutoverDryRunPorts, "origins" | "readFinancial" | "rehearsal">> {
  if (!isRecord(index) || Object.entries(index).some(([name, path]) =>
    !(CUTOVER_ORIGIN_NAMES as readonly string[]).includes(name) || typeof path !== "string" || !path)) {
    return refuse("cutover_origins_index_invalid");
  }
  const bytes = async (name: string) => {
    if (index[name] === undefined) return undefined;
    return await readFile(index[name] as string).catch(() => refuse("cutover_origin_unreadable"));
  };
  const json = async (name: string): Promise<Fields | undefined> => {
    const raw = await bytes(name);
    if (!raw) return undefined;
    let value: unknown;
    try { value = JSON.parse(raw.toString("utf8")); } catch { return refuse("cutover_origin_unreadable"); }
    return isRecord(value) ? value : refuse("cutover_origin_unreadable");
  };

  const records: Partial<Record<RecordName, { identity: CutoverIdentity; content: never }>> = {};
  for (const name of recordNames) {
    const record = await json(name);
    if (!record) continue;
    if (!isCutoverIdentity(record.identity) || !matchesCutoverIdentity(record.identity, identity) || record.content == null) {
      return refuse("cutover_origin_identity_mismatch");
    }
    records[name] = { identity: record.identity, content: record.content as never };
  }
  const [snapshot, manifest, backup] = [await bytes("snapshot"), await bytes("manifest"), await bytes("backup")];
  const [technical, acceptance, restore] = [await json("technicalReceipt"), await json("acceptanceReceipt"), await json("restoreReceipt")];
  // Os recibos são da mesma organização entre si; a identidade do pacote vem da solicitação.
  const scope = readPackageScope({ ...identity, organization_ref: (technical ?? acceptance ?? restore)?.organization_ref });
  const sealed = (name: "technical_rehearsal" | "acceptance_rehearsal" | "measured_restore", receipt: Fields | undefined) => {
    if (!receipt) return undefined;
    return scope && acceptsOperationalReceipt(name, scope, receipt) ? receipt : refuse("cutover_origin_receipt_invalid");
  };
  const technicalReceipt = sealed("technical_rehearsal", technical);
  const acceptanceReceipt = sealed("acceptance_rehearsal", acceptance);
  const restoreReceipt = sealed("measured_restore", restore);

  const evaluated_at_utc = now().toISOString();
  /** A hora da avaliação é a do comando, nunca a que veio no arquivo. */
  const evaluated = (name: RecordName) => records[name] && {
    identity, content: { ...(records[name].content as Fields), evaluated_at_utc } as never,
  };
  const bound = <T>(content: T) => ({ identity, content });
  const { mediaManifest, flowInventory, flowResults, screenAcceptance, rollbackReceipts, areaRoster, publicEvidence, writeFreezeProbe } = records;
  const fromFiles: Omit<CutoverOrigins, "rehearsalTimings"> = {
    identity, mediaManifest, flowInventory, flowResults, screenAcceptance, rollbackReceipts, areaRoster, publicEvidence, writeFreezeProbe,
    optionalMediaRequests: evaluated("optionalMediaRequests"),
    acceptanceRehearsal: evaluated("acceptanceRehearsal"),
    approvalRegister: evaluated("approvalRegister"),
    reconciliation: records.reconciliation?.content,
    ...(snapshot && manifest && { snapshotFiles: bound({
      snapshot, manifest, approved_head: identity.approved_head, contract_version: identity.contract_version,
      transformer_version: identity.transformer_version,
    }) }),
    // O recibo selado prova que o restaurador recebeu estes bytes; aqui se confere que a cópia é a mesma.
    ...(backup && restoreReceipt && { restoreDrill: bound({
      restore_exit_code: sha256(backup) === restoreReceipt.backup_sha256 ? 0 : 1,
      backup_bytes: backup, restored_from_bytes: backup,
      expected_counts: asText(restoreReceipt.expected_counts), restored_counts: asText(restoreReceipt.restored_counts),
    }) }),
    ...(records.keyRotation && technicalReceipt && { keyRotation: bound({
      ...(records.keyRotation.content as Fields),
      first_rehearsal: { execution_ref: technicalReceipt.execution_ref, started_at_utc: technicalReceipt.started_at },
    } as never) }),
    // O recibo de aceite só é selado quando as sete fases passam, inclusive a de efeitos externos.
    ...(acceptanceReceipt && { externalEffectsProbe: bound({
      execution_ref: String(acceptanceReceipt.execution_ref), status: "passed" as const,
      receipt_sha256: String(acceptanceReceipt.integrity_sha256),
    }) }),
  };
  const window = records.rehearsalWindow?.content as Fields | undefined;
  const measurements = acceptanceReceipt?.measurements as Fields | undefined;
  return {
    origins: {
      async readOrigins(tx, tenantId) {
        const state = await tx.legacyCutoverState.findFirst({
          where: { tenant_id: tenantId, is_current: true }, select: { import_batch_id: true },
        });
        if (!state) return undefined;
        const batchId = state.import_batch_id;
        const approvals = (records.issueApprovals?.content ?? []) as never;
        return {
          ...fromFiles,
          m10Parity: await readM10Parity(tx, tenantId, batchId, identity),
          issueRegister: bound({ evaluated_at_utc, approvals, issues: await readIssues(tx, tenantId, batchId) }),
        };
      },
    },
    // O arquivo traz a evidência; o parecer é calculado pelo portão, na transação do ensaio.
    ...(records.financialEvidence && {
      readFinancial: createFinancialReadiness(async () => records.financialEvidence!.content, now),
    }),
    ...(window && measurements && { rehearsal: bound({
      execution_ref: String(acceptanceReceipt!.execution_ref),
      phase_durations_ms: measurements.phase_durations_ms as readonly number[],
      tests_and_acceptance_ms: window.tests_and_acceptance_ms as number,
      agreed_window_ms: window.agreed_window_ms as number,
    }) }),
  };
}

async function readIssues(tx: Tx, tenantId: string, batchId: string) {
  return await tx.legacyImportIssue.findMany({
    where: { tenant_id: tenantId, import_batch_id: batchId }, orderBy: { id: "asc" },
    select: { id: true, severity: true, state: true },
  }) as unknown as NonNullable<CutoverOrigins["issueRegister"]>["content"]["issues"];
}

async function readM10Parity(
  tx: Tx, tenantId: string, batchId: string, identity: CutoverIdentity,
): Promise<CutoverOrigins["m10Parity"]> {
  const rows = await tx.legacyReconciliationResult.findMany({
    where: { tenant_id: tenantId, import_batch_id: batchId, report_version: M10_PARITY_REPORT_VERSION },
    select: { dimension: true, result: true, integrity_sha256: true },
  });
  const [map, field] = ["map_integrity", "field_parity"].map((name) => rows.find(({ dimension }) => dimension === name));
  // As duas dimensões têm de ser da mesma geração do relatório.
  if (!map || !field || map.integrity_sha256 !== field.integrity_sha256) return undefined;
  const both = <T>(read: (result: Fields) => T): Record<M10ParityDimension, T> => ({
    map_integrity: read(map.result as Fields), field_parity: read(field.result as Fields),
  });
  return { identity, content: both(({ status }) => status as M10ParityStatus), counts: both((result) => result as unknown as M10Counts) };
}

const repository = fileURLToPath(new URL("../..", import.meta.url));
const writerGuards = ["tests/legacy-cutover-boundaries.guard.test.ts", "tests/legacy-cutover-writer-map.test.ts"];
export type RunCheck = (command: string, args: readonly string[]) => Promise<{ readonly code: number | null; readonly stdout: string }>;

const runCheck: RunCheck = (command, args) => new Promise((resolve) => {
  // Herdada de um teste, esta variável faria o executor sair com sucesso sem rodar as guardas.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const child = spawn(command, args, { cwd: repository, env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.on("error", () => resolve({ code: null, stdout: "" }));
  child.on("close", (code) => resolve({ code, stdout }));
});

/** Todo escritor passa pela trava: o código em execução é o aprovado, sem alteração, e as guardas dele passam. */
export async function measureWriterCoverage(approvedHead: string, run: RunCheck = runCheck): Promise<boolean> {
  const head = await run("git", ["rev-parse", "HEAD"]);
  if (head.code !== 0 || head.stdout.trim() !== approvedHead) return false;
  const changes = await run("git", ["status", "--porcelain"]);
  if (changes.code !== 0 || changes.stdout.trim()) return false;
  return (await run(process.execPath, ["--import", "tsx", "--test", ...writerGuards])).code === 0;
}
