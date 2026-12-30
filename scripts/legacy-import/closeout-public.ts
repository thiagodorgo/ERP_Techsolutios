import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { evaluateLegacyCloseout } from "../../src/modules/legacy-import/closeout.service.js";
import {
  CLOSEOUT_POST_CUTOVER_DOMAINS,
  type LegacyCloseoutChecklistInput,
  type LegacyCloseoutReceipt,
} from "../../src/modules/legacy-import/closeout.types.js";

type AuditedCloseout = {
  readonly receipt: LegacyCloseoutReceipt;
  readonly evidence: LegacyCloseoutChecklistInput;
};

export function buildPublicCloseoutResult({ receipt, evidence }: AuditedCloseout) {
  if (receipt?.status !== "closed" || typeof receipt.closedAt !== "string" ||
      !/^[a-f0-9]{64}$/.test(receipt.evidenceSha256) ||
      !Array.isArray(receipt.acceptedPendingCodes) ||
      !receipt.acceptedPendingCodes.every((code) => typeof code === "string" && /^[a-z0-9_]{1,80}$/.test(code))) {
    throw new Error("closeout_receipt_invalid");
  }
  const closedAt = new Date(receipt.closedAt);
  if (!Number.isFinite(closedAt.getTime()) || closedAt.toISOString() !== receipt.closedAt) {
    throw new Error("closeout_receipt_invalid");
  }
  const evaluated = evaluateLegacyCloseout(evidence, closedAt);
  if (!evaluated.closed || evaluated.batchId !== receipt.batchId ||
      evaluated.evidenceSha256 !== receipt.evidenceSha256 ||
      !isDeepStrictEqual([...evaluated.acceptedPendingCodes].sort(), [...receipt.acceptedPendingCodes].sort())) {
    throw new Error("closeout_evidence_mismatch");
  }

  return {
    schema_version: "legacy_closeout_public@1",
    status: "closed",
    batch_ref: receipt.batchId,
    closed_at: receipt.closedAt,
    evidence_sha256: receipt.evidenceSha256,
    approved_head: evidence.approvedHead,
    cutover_receipt_sha256: evidence.cutoverReceiptSha256,
    business_days: evidence.businessDayReceipts.map(({ businessDayUtc, domains }) => ({
      date: businessDayUtc,
      domains: Object.fromEntries(CLOSEOUT_POST_CUTOVER_DOMAINS.map((domain) => [domain, domains[domain]])),
    })),
    final_confirmations: evidence.finalConfirmations.map(({ role, written, atUtc, digestSha256 }) => ({
      role, written, confirmed_at: atUtc, digest_sha256: digestSha256,
    })),
    proofs: evidence.proofs.map(({ kind, status, digestSha256 }) => ({
      kind, status, digest_sha256: digestSha256,
    })),
    access_probes: evidence.accessProbes.map(({ kind, outcome, digestSha256, atUtc }) => ({
      kind, outcome, digest_sha256: digestSha256, measured_at: atUtc,
    })),
    temporary_credentials: evidence.temporaryCredentials,
    orphan_counts: {
      processes: evidence.orphanCounts.orphanProcesses,
      test_databases: evidence.orphanCounts.orphanTestDatabases,
      jobs: evidence.orphanCounts.orphanJobs,
    },
    active_flow_count: evidence.activeFlowCount,
    active_flow_receipt_sha256: evidence.activeFlowReceiptSha256,
    accepted_pending_codes: [...receipt.acceptedPendingCodes].sort(),
    retention: { mode: "retain_indefinitely", deletion_authorized: false },
  } as const;
}

/** Regenera a projeção pela trilha auditada, inclusive a lista fechada de campos. */
export function verifyPublicCloseoutResult(candidate: unknown, source: AuditedCloseout): boolean {
  try {
    return isDeepStrictEqual(candidate, buildPublicCloseoutResult(source));
  } catch {
    return false;
  }
}

async function main(args: readonly string[]): Promise<number> {
  const [command, sourcePath, publicPath] = args;
  const generate = command === "--generate" && args.length === 2;
  const verify = command === "--verify" && args.length === 3;
  if ((!generate && !verify) || args.slice(1).some((path) => path.startsWith("-"))) {
    console.error("Uso: closeout-public.ts --generate <fonte-auditada.json> ou --verify <fonte-auditada.json> <registro.json>");
    return 2;
  }
  try {
    const source = JSON.parse(await readFile(sourcePath!, "utf8")) as AuditedCloseout;
    if (generate) {
      console.log(JSON.stringify(buildPublicCloseoutResult(source), null, 2));
      return 0;
    }
    const candidate: unknown = JSON.parse(await readFile(publicPath!, "utf8"));
    if (verifyPublicCloseoutResult(candidate, source)) {
      console.log("closeout_public_verified");
      return 0;
    }
  } catch {
    // O erro público não inclui caminho, campos privados ou conteúdo dos arquivos.
  }
  console.error("closeout_public_invalid");
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
