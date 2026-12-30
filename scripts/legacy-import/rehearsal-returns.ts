import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../../src/database/pg-connection.js";
import { withTenantRls } from "../../src/database/rls.js";
import { composePrismaCutoverTransitions } from "../../src/modules/legacy-import/cutover-financial.js";
import { matchesCutoverIdentity, validateRollbackProof } from "../../src/modules/legacy-import/cutover-gates.js";
import type { CutoverIdentity } from "../../src/modules/legacy-import/cutover-origins.js";
import { readCutoverPolicy } from "../../src/modules/legacy-import/cutover-write-gate.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import {
  createPrismaLegacyRollbackSources, readRollbackActor, type LegacyRollbackSourcesOptions,
} from "../../src/modules/legacy-import/rollback-authority-prisma.js";
import { withPrismaReconciliation } from "../../src/modules/legacy-import/rollback-fact-sources.js";
import { createPrismaLegacyRollbackService, readRollbackEvents } from "../../src/modules/legacy-import/rollback-prisma.repository.js";
import { LegacyRollbackConflict, readStoredAfterOpenCapture } from "../../src/modules/legacy-import/rollback.service.js";
import { measureWriterCoverage } from "./cutover-origins.js";
import { compareLoadFingerprints, readLoadFingerprint, type LoadDifference, type LoadFingerprint } from "./load-fingerprint.js";
import { copyDatabase, countTables, readLocalDatabase, readOnly, readOnlyTenant, readPrivateJson } from "./operational-evidence.js";

export type ReturnPhase = "return_pre_open" | "return_post_open";
/** Três pessoas distintas, já cadastradas na organização. O papel de cada uma é lido do banco em cada ato. */
export type ReturnPeople = { readonly platform: string; readonly group: string; readonly finance: string };
export type ReturnRequest = {
  readonly tenantId: string;
  readonly identity: CutoverIdentity;
  readonly executionRef: string;
  readonly people: ReturnPeople;
  /** Código que o responsável técnico registrou para esta execução do ensaio. */
  readonly confirmationRef: string;
  readonly maxWorkSeconds: number;
};
export type ReturnRecord = {
  readonly status: "passed" | "failed";
  /** Por que reprovou. Nulo quando passou. */
  readonly reason: string | null;
  /** A dimensão da carga que a remedição não tem como reler, quando foi isso que parou a volta. */
  readonly detail?: string;
  readonly captured: number;
  /** Registros capturados cujo destino a volta confirmou, relidos do próprio histórico dela. */
  readonly replayed: number;
  readonly differences: readonly LoadDifference[];
};
/** O que a cópia inteira provou: quantas outras organizações havia nela e continuaram iguais. */
export type ReturnOnCopyRecord = ReturnRecord & { readonly otherOrganizations: number };
type CopyScope = { readonly tenantId: string; readonly batchId: string; readonly identity: CutoverIdentity; readonly t0: string };
export type ReturnOptions = Pick<LegacyRollbackSourcesOptions, "readActor"> & {
  /** Abre a cópia antes da segunda volta. */
  open(scope: CopyScope): Promise<unknown>;
  /** Fatos da organização que a volta não pode mudar. */
  readFingerprint(): Promise<LoadFingerprint>;
};

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };
const failed = (reason: string, captured = 0, differences: readonly LoadDifference[] = []): ReturnRecord =>
  ({ status: "failed", reason, captured, replayed: 0, differences });
const act = (actorUserId: string, step: string) =>
  ({ actorUserId, clientActionId: `ensaio_${step}`, reasonCode: "rehearsal_return", reasonNote: "" });
type ServiceError = { readonly reason?: unknown };
const refusedWith = async (work: Promise<unknown>, reason: string) =>
  work.then(() => false, (error: ServiceError) => {
    if (error.reason === reason) return true;
    throw error;
  });

/** A cópia tem de estar carregada, congelada e ser do mesmo corte que o ensaio mede. */
async function readFrozenCopy(client: PrismaClient, { tenantId, identity }: ReturnRequest) {
  const state = await withTenantRls(client, tenantId, (tx) => readCutoverPolicy(tx, tenantId, "shared"));
  if (!state?.t0 || state.operational_mode !== "FROZEN_FOR_LOAD" || state.phase !== "BEFORE_OPEN" || !matchesCutoverIdentity(state, identity)) {
    return refuse("return_copy_not_frozen");
  }
  return { t0: state.t0, batchId: state.import_batch_id };
}

function services(client: PrismaClient, request: ReturnRequest, { readActor }: ReturnOptions) {
  const { revalidate, reopening, afterOpen, intake } = createPrismaLegacyRollbackSources({
    evidence: { verifyTechnicalConfirmation: async (_tx, _scope, ref) => ref === request.confirmationRef },
    maxWorkSeconds: request.maxWorkSeconds, readActor,
  });
  return createPrismaLegacyRollbackService(client, revalidate, reopening, withPrismaReconciliation(afterOpen), {
    ...intake,
    // Este ensaio ainda está em curso: a prontidão se apoia nele, e não num ensaio anterior.
    readPreOpenRehearsal: async () => request.executionRef,
  });
}

const endedClosed = async (client: PrismaClient, tenantId: string) =>
  await withTenantRls(client, tenantId, async (tx) => (await readCutoverPolicy(tx, tenantId, "shared"))?.operational_mode) === "FROZEN_FOR_ROLLBACK";

async function returnBeforeOpen(client: PrismaClient, request: ReturnRequest, options: ReturnOptions): Promise<ReturnRecord> {
  const { tenantId, people, confirmationRef } = request;
  const { batchId } = await readFrozenCopy(client, request);
  const service = services(client, request, options);
  const before = await options.readFingerprint();

  const { rollbackId } = await service.requestRollback(tenantId, batchId, "BEFORE_OPEN", act(people.platform, "pre_request"));
  const args = [tenantId, batchId, rollbackId] as const;
  if (!await refusedWith(service.executeBeforeOpen(...args, act(people.platform, "pre_early")), "legacy_rollback_not_approved")) {
    return failed("return_ran_without_approval");
  }
  await service.approveRollback(...args, "PLATFORM_APPROVED", act(people.platform, "pre_platform"));
  await service.approveRollback(...args, "GROUP_APPROVED", act(people.group, "pre_group"));
  await service.executeBeforeOpen(...args, act(people.platform, "pre_execute"));
  await service.advanceBeforeOpen(...args, { eventType: "LEGACY_REOPEN_AUTHORIZED" }, act(people.group, "pre_authorize"));
  await service.advanceBeforeOpen(...args, { eventType: "LEGACY_REOPEN_CONFIRMED", confirmationRef }, act(people.platform, "pre_confirm"));
  await service.advanceBeforeOpen(...args, { eventType: "FINALIZED" }, act(people.platform, "pre_finalize"));

  const differences = compareLoadFingerprints(before, await options.readFingerprint());
  if (differences.length) return failed("return_changed_data", 0, differences);
  const batch = await withTenantRls(client, tenantId, (tx) =>
    tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId }, select: { state: true } }));
  if (batch?.state !== "rolled_back" || !await endedClosed(client, tenantId)) return failed("return_left_erp_open");
  return { status: "passed", reason: null, captured: 0, replayed: 0, differences };
}

/** Um centavo antes da abertura, um no instante exato e um depois. Só os dois últimos podem ser capturados. */
async function recordSyntheticEntries(client: PrismaClient, tenantId: string, t0: string) {
  await withTenantRls(client, tenantId, async (tx) => {
    const account = await tx.financialAccount.create({ data: { tenant_id: tenantId, name: `Conta do ensaio de volta ${randomUUID()}` } });
    for (const offset of [-1, 0, 1000]) {
      const at = new Date(Date.parse(t0) + offset);
      await tx.financialEntry.create({ data: {
        tenant_id: tenantId, account_id: account.id, direction: "in", amount: "0.01", payment_method: "cash",
        competencia: at.toISOString().slice(0, 7), occurred_at: at, created_at: at, description: "Lançamento do ensaio de volta",
      } });
    }
  });
}

async function returnAfterOpen(client: PrismaClient, request: ReturnRequest, options: ReturnOptions): Promise<ReturnRecord> {
  const { tenantId, identity, people, maxWorkSeconds } = request;
  const { t0, batchId } = await readFrozenCopy(client, request);
  await options.open({ tenantId, batchId, identity, t0 });
  await recordSyntheticEntries(client, tenantId, t0);
  const before = await options.readFingerprint();
  const service = services(client, request, options);

  const { rollbackId } = await service.requestRollback(tenantId, batchId, "AFTER_OPEN", act(people.platform, "post_request"));
  const args = [tenantId, batchId, rollbackId] as const;
  await service.approveRollback(...args, "PLATFORM_APPROVED", act(people.platform, "post_platform"));
  await service.approveRollback(...args, "GROUP_APPROVED", act(people.group, "post_group"));
  await service.approveRollback(...args, "FINANCE_APPROVED", act(people.finance, "post_finance"));
  await service.executeAfterOpen(...args, { eventType: "WRITES_FROZEN" }, act(people.platform, "post_freeze"));
  // O tempo máximo de um trabalho é esperado de verdade: ele faz parte do tempo de volta.
  await wait(maxWorkSeconds * 1000 + 5);
  await service.executeAfterOpen(...args, { eventType: "EVENTS_CAPTURED" }, act(people.platform, "post_capture"));

  const scope = { tenantId, importBatchId: batchId, rollbackId };
  const ledger = await withTenantRls(client, tenantId, (tx) => readRollbackEvents(tx, scope));
  const capture = readStoredAfterOpenCapture(scope, ledger.map((row) => ({ eventType: row.event_type, metadata: row.metadata })))?.capture;
  if (!capture) return failed("return_capture_missing");
  const captured = capture.factRefs.length;
  // Mais do que os dois registros do ensaio: a carga foi gravada depois de T0 ou a cópia já tinha operação.
  if (captured !== 2 || capture.totalCents !== 2) return failed("return_capture_unexpected", captured);
  const finalize = () => service.executeAfterOpen(...args, { eventType: "FINALIZED" }, act(people.platform, "post_finalize"));
  if (!await refusedWith(finalize(), "legacy_rollback_invalid_transition")) return failed("return_finished_without_destination", captured);
  for (const [index, factRef] of capture.factRefs.entries()) {
    await service.executeAfterOpen(...args, { eventType: "REENTRY_CONFIRMED", factRef, destinationRef: factRef }, act(people.platform, `post_confirm_${index}`));
  }
  if (!await refusedWith(finalize(), "legacy_rollback_reconciliation_pending")) return failed("return_finished_without_measurement", captured);
  await wait(5); // a medição precisa ser posterior ao último destino
  if ((await service.remeasureReconciliation(...args, people.platform)).status !== "ready") return failed("return_reconciliation_blocked", captured);
  await finalize();

  const differences = compareLoadFingerprints(before, await options.readFingerprint());
  if (differences.length) return failed("return_changed_data", captured, differences);
  if (!await endedClosed(client, tenantId)) return failed("return_left_erp_open", captured);
  const confirmed = await withTenantRls(client, tenantId, (tx) => readRollbackEvents(tx, scope));
  const replayed = new Set(confirmed.filter((row) => row.event_type === "REENTRY_CONFIRMED")
    .map((row) => (row.metadata as { readonly factRef?: unknown }).factRef)).size;
  if (replayed !== captured) return failed("return_replay_incomplete", captured);
  return { status: "passed", reason: null, captured, replayed, differences };
}

/** Uma volta inteira na cópia, pelos serviços do produto. Recusa do produto reprova a fase com o motivo dele. */
export async function runReturn(phase: ReturnPhase, client: PrismaClient, request: ReturnRequest, options: ReturnOptions): Promise<ReturnRecord> {
  try {
    return await (phase === "return_pre_open" ? returnBeforeOpen : returnAfterOpen)(client, request, options);
  } catch (error) {
    if (error instanceof LegacyRollbackConflict) {
      return { ...failed(error.reason), ...(error.message === error.reason ? {} : { detail: error.message }) };
    }
    if (error instanceof Error && /^cutover_[a-z_]+$/.test(error.message)) return failed(error.message);
    throw error;
  }
}

/**
 * Abre só a cópia, pela mesma composição da virada: cobertura dos escritores medida, papel lido do banco e portão
 * financeiro calculado sobre a evidência recebida. A ordem de abertura não é exigida, porque a cópia é descartável;
 * por isso este passo não prova que a abertura real está pronta.
 */
export function openCopy(client: PrismaClient, { people }: ReturnRequest, readFinancialEvidence: () => Promise<unknown>, {
  readActor = readRollbackActor, covered = measureWriterCoverage,
}: Pick<ReturnOptions, "readActor"> & { readonly covered?: (approvedHead: string) => Promise<boolean> } = {}): ReturnOptions["open"] {
  return async (scope) => {
    const coverageApproved = await covered(scope.identity.approved_head);
    return composePrismaCutoverTransitions(client, {
      async readApproval(tx: Prisma.TransactionClient) {
        if (!(await readActor(tx, scope.tenantId, people.platform, new Date())).platformOperator) return undefined;
        return { ...scope, actorId: people.platform, coverageApproved, openingApproved: true };
      },
      // Só o congelamento usa esta leitura, e a cópia já chega congelada.
      readPreviousWork: async () => ({}),
      readFinancialEvidence,
    }).open(scope);
  };
}

/** O registro do responsável técnico vale só para a organização e a execução que ele cita. */
export async function readTechnicalConfirmation(path: string, organizationRef: string, executionRef: string, read = readPrivateJson): Promise<string> {
  const record = await read(path) as Record<string, unknown> | null;
  if (!record || typeof record !== "object" || Object.keys(record).length !== 3 || record.organization_ref !== organizationRef ||
      record.execution_ref !== executionRef || typeof record.confirmation_ref !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(record.confirmation_ref)) {
    return refuse("return_confirmation_invalid");
  }
  return record.confirmation_ref;
}

/** O mesmo limite que o servidor usa para considerar os trabalhos encerrados. Sem ele não há volta medida. */
export function readMaxWorkSeconds(value: string | undefined): number {
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds >= 60 && seconds <= 86_400 ? seconds : refuse("return_max_work_seconds_required");
}

/** O retrato de cada uma das outras organizações da cópia, uma leitura filtrada por organização.
 * Listar os identificadores vale só na cópia local do ensaio: autorização do orquestrador 30/12 15:53. */
export async function readOtherOrganizations(url: URL, tenantId: string): Promise<ReadonlyMap<string, LoadFingerprint>> {
  const others = await readOnly(url, (tx) => tx.tenant.findMany({ where: { id: { not: tenantId } }, select: { id: true }, orderBy: { id: "asc" } }));
  const result = new Map<string, LoadFingerprint>();
  for (const { id } of others) result.set(id, await readOnlyTenant(url, id, (tx) => readLoadFingerprint(tx, id)));
  return result;
}

/** A volta é de uma organização só: qualquer mudança nas outras reprova a fase, mesmo que a volta tenha chegado ao fim. */
export async function keepingOthersUnchanged(
  readOthers: () => Promise<ReadonlyMap<string, LoadFingerprint>>, work: () => Promise<ReturnRecord>,
): Promise<ReturnOnCopyRecord> {
  const before = await readOthers();
  const record = await work();
  const after = await readOthers();
  const same = before.size === after.size && [...before].every(([id, value]) =>
    after.has(id) && compareLoadFingerprints(value, after.get(id)).length === 0);
  return { ...(same ? record : failed("return_changed_other_organization", record.captured)), otherOrganizations: before.size };
}

/**
 * O recibo que o portão da virada confere. Só existe para volta que passou: aí a captura foi conferida contra os
 * registros gravados, e nenhuma tabela de dinheiro, fiscal ou acervo ganhou, perdeu ou mudou linha.
 */
export function buildReturnProof(
  phase: ReturnPhase, { batch_ref, snapshot_sha256, approved_head, contract_version }: CutoverIdentity,
  { status, captured, replayed, otherOrganizations }: ReturnOnCopyRecord, started_at: string, finished_at: string,
) {
  if (status !== "passed") return refuse("return_proof_without_pass");
  const mode = phase === "return_pre_open" ? "pre_open" as const : "post_open" as const;
  const payload = {
    mode, status, batch_ref, snapshot_sha256, approved_head, contract_version, started_at, finished_at,
    source_frozen: true, other_organizations_unchanged: true, other_organizations_compared: String(otherOrganizations),
    captured_new_events: String(captured), replayed_new_events: String(replayed), missing_events: String(captured - replayed),
    money_duplicates: "0", fiscal_duplicates: "0", business_data_loss: "0",
  };
  const proof = { ...payload, integrity_sha256: createHash("sha256").update(JSON.stringify(payload)).digest("hex") };
  return validateRollbackProof(proof, mode).status === "passed" ? proof : refuse("return_proof_invalid");
}

/** Cada volta usa a própria cópia: a volta concluída nunca reabre, e a origem do ensaio não é tocada. */
export async function runReturnOnCopy(
  phase: ReturnPhase, source: URL, request: ReturnRequest, readFinancialEvidence: () => Promise<unknown>, env: NodeJS.ProcessEnv,
): Promise<ReturnOnCopyRecord> {
  const { tenantId } = request;
  const target = phase === "return_pre_open"
    ? readLocalDatabase(env.ERP_RETURN_PRE_URL, "return_pre") : readLocalDatabase(env.ERP_RETURN_POST_URL, "return_post");
  if (await countTables(target) !== 0) refuse("return_database_not_empty");
  const fingerprint = (url: URL) => readOnlyTenant(url, tenantId, (tx) => readLoadFingerprint(tx, tenantId));
  await copyDatabase(source, target);
  const copied = compareLoadFingerprints(await fingerprint(source), await fingerprint(target));
  if (copied.length) return { ...failed("return_copy_differs", 0, copied), otherOrganizations: 0 };
  const client = createPrismaClient(target.href);
  try {
    return await keepingOthersUnchanged(() => readOtherOrganizations(target, tenantId), () => runReturn(phase, client, request, {
      readFingerprint: () => fingerprint(target), open: openCopy(client, request, readFinancialEvidence),
    }));
  } finally {
    await client.$disconnect();
  }
}
