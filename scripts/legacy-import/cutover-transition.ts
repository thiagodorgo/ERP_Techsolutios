import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../../src/database/pg-connection.js";
import { composePrismaCutoverTransitions } from "../../src/modules/legacy-import/cutover-financial.js";
import { isCutoverIdentity, matchesCutoverIdentity } from "../../src/modules/legacy-import/cutover-gates.js";
import type { CutoverIdentity } from "../../src/modules/legacy-import/cutover-origins.js";
import type { CutoverRehearsalMeasurement } from "../../src/modules/legacy-import/cutover-state.port.js";
import { checkCutoverAuthorization, readPackageScope, verifyCutoverPackageForScope } from "../../src/modules/legacy-import/cutover-package.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import { readPersistedM09Readiness } from "../../src/modules/legacy-import/m09-persisted-readiness.js";
import { readRollbackActor } from "../../src/modules/legacy-import/rollback-authority-prisma.js";
import { hasLiveDispatchLease } from "../../src/modules/legacy-import/rollback-facts-prisma.js";
import { parseStrictJson } from "../../src/modules/legacy-import/strict-json.js";
import { loadCutoverPorts, measureWriterCoverage } from "./cutover-origins.js";
import { isTenantId } from "./load-fingerprint.js";
import { readLocalDatabase } from "./operational-evidence.js";

export type TransitionAction = "prepare" | "freeze" | "open";
export type TransitionRequest = {
  readonly tenantId: string;
  readonly batchId: string;
  readonly identity: CutoverIdentity;
  /** Quem conduz. O papel e a permissão são lidos do banco no ato, nunca do pedido. */
  readonly actorUserId: string;
  readonly t0?: string;
  /** Só no congelamento: tempos do ensaio de aceite. Sem eles a volta antes da abertura não fica pronta. */
  readonly rehearsal?: CutoverRehearsalMeasurement;
  /** Só na abertura: evidência financeira, pacote selado, aprovação e autorização. */
  readonly opening?: { readonly financial: unknown; readonly pkg: unknown; readonly pin: unknown; readonly authorization: unknown; readonly m09?: unknown };
};

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };
const FILES = ["financial_evidence", "package", "approval", "authorization", "m09_evidence"] as const;

export async function readTransitionRequest(action: TransitionAction, input: unknown, read = readStrict): Promise<TransitionRequest> {
  const fields = input as Record<string, unknown> | null;
  const measured = action === "freeze" && !!fields && typeof fields === "object" && Object.hasOwn(fields, "rehearsal_origins");
  const expected = [
    "tenantId", "batchId", "identity", "actorUserId", ...(action === "prepare" ? [] : ["t0"]), ...(action === "open" ? FILES : []),
    ...(measured ? ["rehearsal_origins"] : []),
  ];
  if (!fields || typeof fields !== "object" || Object.keys(fields).length !== expected.length || !expected.every((key) => Object.hasOwn(fields, key)) ||
      !isTenantId(fields.tenantId) || !isTenantId(fields.batchId) || !isTenantId(fields.actorUserId) || !isCutoverIdentity(fields.identity) ||
      (action === "open" && !FILES.every((key) => typeof fields[key] === "string"))) return refuse("transition_request_invalid");
  const { tenantId, batchId, identity, actorUserId, t0 } = fields;
  if (identity.batch_ref !== batchId) return refuse("transition_request_invalid");
  if (action !== "prepare" && (typeof t0 !== "string" || !Number.isFinite(Date.parse(t0)) || new Date(t0).toISOString() !== t0)) {
    return refuse("transition_request_invalid");
  }
  const request = { tenantId, batchId, identity, actorUserId, ...(action !== "prepare" && { t0: t0 as string }) };
  if (measured) {
    // O índice aponta o recibo selado do ensaio de aceite e a janela acordada, do mesmo corte.
    const { rehearsal } = await loadCutoverPorts(fields.rehearsal_origins, identity);
    return rehearsal ? { ...request, rehearsal: rehearsal.content } : refuse("transition_rehearsal_missing");
  }
  if (action !== "open") return request;
  const [financial, pkg, pin, authorization, m09] = await Promise.all(FILES.map((key) => read(fields[key] as string)));
  return { ...request, opening: { financial, pkg, pin, authorization, m09 } };
}

/** Leitura que recusa chave repetida. */
export async function readStrict(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8").catch(() => refuse("evidence_request_unreadable"));
  return parseStrictJson(text);
}

/** A abertura exige pacote pronto e autorização dentro do prazo, com junta unânime e ordem do dono, para este mesmo corte. */
export function openingAuthorized({ identity, opening }: TransitionRequest, now: Date): boolean {
  if (!opening) return false;
  const scope = readPackageScope((opening.pin as { identity?: unknown } | null)?.identity);
  return !!scope && matchesCutoverIdentity(scope, identity) && verifyCutoverPackageForScope(opening.pkg, opening.pin).status === "ready" &&
    checkCutoverAuthorization(opening.authorization, opening.pin, now).status === "checked";
}

class DryRunRollback extends Error {
  constructor(readonly value: unknown) { super("transition_dry_run"); }
}

/** Faz a transição inteira, com todas as recusas, e desfaz a transação antes de confirmar. */
export function rollbackAlways(client: PrismaClient): PrismaClient {
  return {
    $transaction: async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options: never) => {
      try {
        return await client.$transaction(async (tx) => { throw new DryRunRollback(await work(tx)); }, options);
      } catch (error) {
        if (error instanceof DryRunRollback) return error.value;
        throw error;
      }
    },
  } as unknown as PrismaClient;
}

export async function runCutoverTransition(client: PrismaClient, action: TransitionAction, request: TransitionRequest, options: {
  readonly apply: boolean; readonly covered: boolean; readonly maximumWorkSeconds?: number;
  readonly now?: () => Date; readonly readActor?: typeof readRollbackActor;
}) {
  const { apply, covered, maximumWorkSeconds, now = () => new Date(), readActor = readRollbackActor } = options;
  const { tenantId, batchId, identity, actorUserId, t0, rehearsal } = request;
  // A volta captura o que foi gravado a partir de T0: abrir antes dele deixaria registros fora da captura.
  if (action === "open" && t0 && now().getTime() < Date.parse(t0)) refuse("transition_opens_before_t0");
  const transitions = composePrismaCutoverTransitions(apply ? client : rollbackAlways(client), {
    async readApproval(tx) {
      const actor = await readActor(tx, tenantId, actorUserId, now());
      if (!actor.platformOperator) return undefined;
      const m09Ready = action === "open" && openingAuthorized(request, now()) &&
        (await readPersistedM09Readiness(tx, tenantId, batchId, identity, request.opening?.m09))?.status === "ready";
      return {
        tenantId, batchId, identity, actorId: actorUserId, coverageApproved: covered,
        openingApproved: m09Ready, ...(t0 && { t0 }),
      };
    },
    async readPreviousWork(tx) {
      const observed = now();
      return {
        ...(maximumWorkSeconds && { maximumLifetimeMs: maximumWorkSeconds * 1000 }),
        previousJobs: await tx.legacyImportTenantLease.count({ where: { tenant_id: tenantId, expires_at: { gt: observed } } }),
        previousDispatches: await hasLiveDispatchLease(tx, tenantId, observed) ? 1 : 0,
      };
    },
    readFinancialEvidence: async () => request.opening?.financial,
    ...(rehearsal && { rehearsal }),
  });
  const result = await transitions[action]({ tenantId, batchId, identity });
  return { applied: apply, ...result };
}

/** Sem `--apply`, nada fica gravado. Em qualquer modo, só banco desta máquina e nunca produção. */
export async function main(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const apply = args[0] === "--apply";
  const [action, path, ...rest] = apply || args[0] === "--dry-run" ? args.slice(1) : args;
  if ((action !== "prepare" && action !== "freeze" && action !== "open") || !path || path.startsWith("-") || rest.length) refuse("transition_usage");
  if (env.NODE_ENV === "production") refuse("evidence_production_forbidden");
  const url = readLocalDatabase(env.DATABASE_URL, "source");
  const request = await readTransitionRequest(action as TransitionAction, await readStrict(path!));
  const seconds = Number(env.LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS);
  const covered = await measureWriterCoverage(request.identity.approved_head);
  const client = createPrismaClient(url.href);
  try {
    return await runCutoverTransition(client, action as TransitionAction, request, {
      apply, covered, ...(Number.isSafeInteger(seconds) && seconds > 0 && { maximumWorkSeconds: seconds }),
    });
  } finally {
    await client.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))));
  } catch (error) {
    const reason = error instanceof Error && /^(cutover|transition|evidence|json)_[a-z0-9_]+$/.test(error.message) ? error.message : "transition_failed";
    console.error(reason === "transition_usage"
      ? "Uso: cutover-transition.ts [--dry-run|--apply] prepare|freeze|open <pedido.json>" : reason);
    process.exitCode = 1;
  }
}
