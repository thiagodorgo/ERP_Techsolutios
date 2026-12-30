import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Prisma } from "@prisma/client";

import { CloseoutValidationError, evaluateLegacyCloseout } from "../../src/modules/legacy-import/closeout.service.js";
import {
  CLOSEOUT_POST_CUTOVER_DOMAINS,
  type CloseoutDailyReceipt, type CloseoutDomainState, type CloseoutPostCutoverDomain, type LegacyCloseoutChecklistInput,
} from "../../src/modules/legacy-import/closeout.types.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import { parseStrictJson, StrictJsonError } from "../../src/modules/legacy-import/strict-json.js";
import { isTenantId } from "./load-fingerprint.js";
import { readLocalDatabase, readOnlyTenant, resolveReceiptDestination, writeReceipt } from "./operational-evidence.js";

/** O que se procura em cada área. A lista é fechada: pendência nova exige código e motivo aqui. */
export const FOLLOWUP_CHECKS = {
  payment_receipt_pending: ["receipts", "Pagamento recebido que ainda não foi baixado no processo."],
  payment_held: ["receipts", "Pagamento recebido e retido para conferência."],
  payment_notice_unmatched: ["receipts", "Aviso do provedor sem cobrança correspondente no ERP."],
  payout_failed: ["transfers", "Repasse ou devolução recusado pelo provedor."],
  payout_waiting: ["transfers", "Repasse ou devolução ainda na fila."],
  service_invoice_refused: ["fiscal", "Nota de serviço recusada ou sem resposta conhecida."],
  service_invoice_waiting: ["fiscal", "Nota de serviço ainda não confirmada."],
  transport_invoice_refused: ["fiscal", "Conhecimento de transporte recusado ou sem resposta conhecida."],
  transport_invoice_waiting: ["fiscal", "Conhecimento de transporte ainda não confirmado."],
  legacy_photo_missing: ["photos", "Arquivo do sistema antigo ainda não guardado no ERP."],
  legacy_upload_failed: ["photos", "Envio de arquivo do sistema antigo que falhou ou expirou."],
  charge_queue: ["queues", "Cobrança do pátio ainda na fila ou recusada."],
  auction_queue: ["queues", "Aviso de leilão ainda na fila ou recusado."],
  impound_queue: ["queues", "Comunicação do processo ainda na fila ou recusada."],
  billing_queue: ["queues", "Cobrança da assinatura ainda na fila, recusada ou em revisão."],
  vehicle_charge_queue: ["queues", "Cobrança direta do veículo sem resultado final."],
} as const satisfies Record<string, readonly [CloseoutPostCutoverDomain, string]>;
export type FollowupCode = keyof typeof FOLLOWUP_CHECKS;
export type FollowupCounts = Readonly<Record<FollowupCode, number>>;
const codes = Object.keys(FOLLOWUP_CHECKS) as FollowupCode[];

/** Conta só o que nasceu até o corte do dia, sempre na organização pedida. */
export async function readFollowupCounts(tx: Prisma.TransactionClient, tenantId: string, until: Date): Promise<FollowupCounts> {
  const born = { tenant_id: tenantId, created_at: { lte: until } };
  const refused = { in: ["REJECTED", "UNKNOWN"] };
  const waiting = { in: ["DRAFT", "PROCESSING", "CANCELLING"] };
  return {
    payment_receipt_pending: await tx.impoundPaymentReceipt.count({ where: { ...born, pending_code: { not: null } } }),
    payment_held: await tx.impoundPaymentReceipt.count({ where: { ...born, held_service_cents: { gt: 0 } } }),
    payment_notice_unmatched: await tx.providerWebhookEvent.count({
      where: { tenant_id: tenantId, received_at: { lte: until }, outcome: { in: ["rejected", "unmatched"] } },
    }),
    payout_failed: await tx.payoutOutboxEvent.count({ where: { ...born, status: "FAILED" } }),
    payout_waiting: await tx.payoutOutboxEvent.count({ where: { ...born, status: "PENDING" } }),
    service_invoice_refused: await tx.fiscalDocument.count({ where: { ...born, status: refused } }),
    service_invoice_waiting: await tx.fiscalDocument.count({ where: { ...born, status: waiting } }),
    transport_invoice_refused: await tx.fiscalCteDocument.count({ where: { ...born, status: refused } }),
    transport_invoice_waiting: await tx.fiscalCteDocument.count({ where: { ...born, status: waiting } }),
    legacy_photo_missing: await tx.historicalAttachment.count({ where: { ...born, status: { not: "stored" } } }),
    legacy_upload_failed: await tx.legacyMediaUpload.count({ where: { ...born, status: { in: ["failed", "aborted", "expired"] } } }),
    charge_queue: await tx.patioChargeOutbox.count({ where: { ...born, status: { not: "DONE" } } }),
    auction_queue: await tx.auctionLotDispatchOutbox.count({ where: { ...born, status: { not: "COMPLETED" } } }),
    impound_queue: await tx.impoundOutboxEvent.count({ where: { ...born, status: { in: ["PENDING", "FAILED"] } } }),
    billing_queue: await tx.billingOutbox.count({ where: { ...born, status: { notIn: ["SENT", "SKIPPED"] } } }),
    // Esta fila não guarda a hora de criação: conta tudo o que está sem resultado.
    vehicle_charge_queue: await tx.vehicleDirectChargeOutbox.count({ where: { tenant_id: tenantId, state: { notIn: ["sent", "refused"] } } }),
  };
}

/** Pendência que alguém assumiu: quantas, quem responde e até quando. */
type Acceptance = { readonly code: FollowupCode; readonly count: number; readonly responsibleRef: string; readonly deadlineUtc: string };
export type FollowupRequest = {
  readonly tenantId: string;
  readonly approvedHead: string;
  readonly cutoverReceiptSha256: string;
  readonly openedAt: string;
  readonly businessDayUtc: string;
  readonly accepted: readonly Acceptance[];
};
export type FollowupLine = {
  readonly domain: CloseoutPostCutoverDomain; readonly code: FollowupCode; readonly count: number; readonly reason: string;
  readonly accepted: boolean; readonly responsibleRef?: string; readonly deadlineUtc?: string;
};

const refuse = (reason: string): never => { throw new OperationalEvidenceError(reason); };
const DAY_MS = 86_400_000;
const dayStart = (day: unknown) => {
  const at = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00.000Z`) : NaN;
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === day ? at : undefined;
};
const hasExactly = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

export function readFollowupRequest(input: unknown, now: Date): FollowupRequest {
  if (!hasExactly(input, ["tenantId", "approvedHead", "cutoverReceiptSha256", "openedAt", "businessDayUtc", "accepted"])) return refuse("followup_request_invalid");
  const start = dayStart(input.businessDayUtc);
  const opened = typeof input.openedAt === "string" ? Date.parse(input.openedAt) : NaN;
  const seen = new Set<unknown>();
  const acceptances = Array.isArray(input.accepted) && input.accepted.every((item: unknown) => {
    if (!hasExactly(item, ["code", "count", "responsibleRef", "deadlineUtc"]) || seen.has(item.code)) return false;
    seen.add(item.code);
    const deadline = dayStart(item.deadlineUtc);
    return codes.includes(item.code as FollowupCode) && Number.isSafeInteger(item.count) && Number(item.count) > 0 &&
      typeof item.responsibleRef === "string" && item.responsibleRef.trim() !== "" && deadline !== undefined && start !== undefined && deadline >= start;
  });
  if (!isTenantId(input.tenantId) || !/^[a-f0-9]{40}$/.test(String(input.approvedHead)) || !/^[a-f0-9]{64}$/.test(String(input.cutoverReceiptSha256)) ||
      start === undefined || !Number.isFinite(opened) || start <= opened || start > now.getTime() || !acceptances) return refuse("followup_request_invalid");
  return input as unknown as FollowupRequest;
}

/** Pendência sem responsável, ou maior que a assumida, deixa o dia sem recibo. Nenhuma some do relatório. */
export function evaluateFollowupDay(request: FollowupRequest, counts: FollowupCounts): {
  readonly lines: readonly FollowupLine[]; readonly receipt: CloseoutDailyReceipt | null;
} {
  if (!hasExactly(counts, codes) || !codes.every((code) => Number.isSafeInteger(counts[code]) && counts[code] >= 0)) return refuse("followup_measurement_invalid");
  const lines = codes.filter((code) => counts[code] > 0).map((code): FollowupLine => {
    const [domain, reason] = FOLLOWUP_CHECKS[code];
    const owner = request.accepted.find((item) => item.code === code && item.count >= counts[code]);
    return {
      domain, code, count: counts[code], reason, accepted: !!owner,
      ...(owner && { responsibleRef: owner.responsibleRef, deadlineUtc: owner.deadlineUtc }),
    };
  });
  if (lines.some((line) => !line.accepted)) return { lines, receipt: null };
  const domains = Object.fromEntries(CLOSEOUT_POST_CUTOVER_DOMAINS.map((domain): [string, CloseoutDomainState] =>
    [domain, lines.some((line) => line.domain === domain) ? "accepted_pending" : "passed"])) as CloseoutDailyReceipt["domains"];
  const { approvedHead, cutoverReceiptSha256, businessDayUtc } = request;
  return { lines, receipt: { approvedHead, cutoverReceiptSha256, businessDayUtc, domains } };
}

/** Confere a seco se a semana já pode ser encerrada. Quem encerra é o serviço autenticado. */
export function reviewCloseout(input: unknown, now: Date) {
  try {
    const { closed, blockedBy, acceptedPendingCodes } = evaluateLegacyCloseout(input as LegacyCloseoutChecklistInput, now);
    return { ready: closed, blockedBy, acceptedPendingCodes };
  } catch (error) {
    if (error instanceof CloseoutValidationError) return refuse(`closeout_${error.code}`);
    return refuse("closeout_checklist_invalid");
  }
}

async function readStrict(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8").catch(() => refuse("evidence_request_unreadable"));
  return parseStrictJson(text);
}

export async function runFollowup(args: readonly string[], env: NodeJS.ProcessEnv = process.env, now = new Date(),
  measure = (url: URL, tenantId: string, until: Date) => readOnlyTenant(url, tenantId, (tx) => readFollowupCounts(tx, tenantId, until))) {
  const [mode, path, output] = args[0]?.startsWith("--") ? args : ["--day", ...args];
  const recording = mode === "--record";
  if (!["--day", "--record", "--review"].includes(mode!) || !path || path.startsWith("-") || output?.startsWith("-") ||
      args.length !== (args[0]?.startsWith("--") ? 2 : 1) + (recording ? 1 : 0)) refuse("followup_usage");
  if (mode === "--review") return reviewCloseout(await readStrict(path!), now);
  // A medida sai da cópia do dia restaurada nesta máquina; a produção não é lida nem tocada.
  if (env.NODE_ENV === "production") refuse("evidence_production_forbidden");
  const url = readLocalDatabase(env.DATABASE_URL, "source");
  const request = readFollowupRequest(await readStrict(path!), now);
  const destination = recording ? await resolveReceiptDestination(output!) : undefined;
  const until = new Date(Math.min(now.getTime(), dayStart(request.businessDayUtc)! + DAY_MS - 1));
  const { lines, receipt } = evaluateFollowupDay(request, await measure(url, request.tenantId, until));
  if (destination && receipt) await writeReceipt(destination, receipt);
  return { ready: !!receipt, recorded: !!(destination && receipt), lines };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runFollowup(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ready ? 0 : 1;
  } catch (error) {
    const reason = error instanceof OperationalEvidenceError || error instanceof StrictJsonError ? error.reason : "followup_failed";
    console.error(reason === "followup_usage"
      ? "Uso: post-cutover-followup.ts <pedido.json>, --record <pedido.json> <recibo-novo.json> ou --review <lista.json>" : reason);
    process.exitCode = 2;
  }
}
