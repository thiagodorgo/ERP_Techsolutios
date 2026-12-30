import { createHash } from "node:crypto";
import type { CutoverIdentity } from "./cutover-origins.js";
import { validateRollbackProof } from "./cutover-gates.js";

/**
 * Pacote imutável da virada (B-LEG-M14-10 · F10d / etapa 10d).
 *
 * Consolida, numa única estrutura gravada uma vez, o conjunto de provas da
 * virada: identidade do snapshot aprovado, ensaio de aceite (2º ensaio),
 * comparação dos ensaios, prova de restore, as duas provas do M14-11
 * (pre_open e post_open), manifesto final previsto e janela. Após fechar
 * (`sealCutoverPackage`), o pacote é somente leitura e qualquer divergência de
 * um único hash derruba a verificação (fail-closed). O resumo público não
 * carrega dado pessoal nem segredo: o selo só copia campos validados e nunca
 * propaga o conteúdo bruto, e toda chave proibida é recusada antes de assinar.
 */

export const CUTOVER_PACKAGE_VERSION = "cutover_package@1" as const;

const SHA256 = /^[a-f0-9]{64}$/;
const HEAD = /^[a-f0-9]{40,64}$/;
const OPAQUE_REF = /^[a-zA-Z0-9_-]{1,80}$/;

export type CutoverPackageBlocker =
  | "identity_invalid"
  | "acceptance_rehearsal_invalid"
  | "comparison_invalid"
  | "restore_proof_invalid"
  | "rollback_pre_open_invalid"
  | "rollback_post_open_invalid"
  | "final_manifest_invalid"
  | "window_invalid"
  | "production_authorization_forbidden";

export type CutoverPackageInput = Readonly<{
  identity: CutoverIdentity;
  /** 2º ensaio (aceite): referência opaca + resumo de integridade. */
  acceptance_rehearsal: Readonly<{ execution_ref: string; integrity_sha256: string }>;
  comparison: Readonly<{ consistent: boolean; differences: readonly string[] }>;
  restore: Readonly<{ status: "passed" | "failed"; integrity_sha256: string }>;
  rollback_pre_open: unknown;
  rollback_post_open: unknown;
  /** Manifesto final previsto (resumo criptográfico), antes do evento. */
  final_manifest_sha256: string;
  window_ms: number;
}>;

export type CutoverPackageIdentity = Readonly<{
  batch_ref: string;
  snapshot_sha256: string;
  manifest_sha256: string;
  approved_head: string;
  contract_version: string;
  transformer_version: string;
}>;

export type CutoverPackage = Readonly<{
  schema_version: typeof CUTOVER_PACKAGE_VERSION;
  sealed: true;
  status: "ready" | "blocked";
  blocker_codes: readonly CutoverPackageBlocker[];
  identity: CutoverPackageIdentity;
  acceptance_rehearsal_sha256: string;
  comparison: Readonly<{ consistent: boolean }>;
  restore_sha256: string;
  rollback: Readonly<{ pre_open: string; post_open: string }>;
  final_manifest_sha256: string;
  window_ms: number;
  integrity_sha256: string;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

/** Assinatura canônica: JSON com chaves ordenadas, estável para qualquer ordem de declaração. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function digestOf(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/** Lê um campo-string sancionado; nunca copia objeto bruto para o resumo público. */
function safeString(value: unknown, pattern: RegExp): string {
  return typeof value === "string" && pattern.test(value) ? value : "";
}

/** Impede autorização de produção antecipada: o pacote imutável não carrega ordem de abrir. */
function assertNoProductionAuthorization(input: CutoverPackageInput, blockers: CutoverPackageBlocker[]): void {
  const forbidden = ["authorized", "unanimous_joint", "owner_order", "execute", "order_to_open", "production_authorized"];
  if (isRecord(input.acceptance_rehearsal) && Object.keys(input.acceptance_rehearsal).some((key) => forbidden.includes(key))) {
    blockers.push("production_authorization_forbidden");
  }
  if ((input as Readonly<Record<string, unknown>>).owner_order !== undefined ||
      (input as Readonly<Record<string, unknown>>).authorized !== undefined) {
    blockers.push("production_authorization_forbidden");
  }
}

function checkIdentity(identity: unknown, blockers: CutoverPackageBlocker[]): CutoverPackageIdentity {
  const empty: CutoverPackageIdentity = {
    batch_ref: "", snapshot_sha256: "", manifest_sha256: "",
    approved_head: "", contract_version: "", transformer_version: "",
  };
  if (!isRecord(identity)) {
    blockers.push("identity_invalid");
    return empty;
  }
  const snapshot = safeString(identity.snapshot_sha256, SHA256);
  const manifest = safeString(identity.manifest_sha256, SHA256);
  const head = safeString(identity.approved_head, HEAD);
  const contract = typeof identity.contract_version === "string" ? identity.contract_version : "";
  const transformer = typeof identity.transformer_version === "string" ? identity.transformer_version : "";
  const batch = safeString(identity.batch_ref, OPAQUE_REF);
  if (!snapshot || !manifest || !head || !contract || !transformer || !batch) {
    blockers.push("identity_invalid");
    return { batch_ref: batch, snapshot_sha256: snapshot, manifest_sha256: manifest, approved_head: head, contract_version: contract, transformer_version: transformer };
  }
  return { batch_ref: batch, snapshot_sha256: snapshot, manifest_sha256: manifest, approved_head: head, contract_version: contract, transformer_version: transformer };
}

/** Fecha o pacote: valida, sanea e assina uma única vez. O resultado é imutável. */
export function sealCutoverPackage(input: CutoverPackageInput): CutoverPackage {
  const blockers: CutoverPackageBlocker[] = [];
  const identity = checkIdentity(input.identity, blockers);

  const rehearsal = input.acceptance_rehearsal;
  let acceptanceRehearsalSha256 = "";
  if (isRecord(rehearsal) && safeString(rehearsal.execution_ref, OPAQUE_REF) &&
      safeString(rehearsal.integrity_sha256, SHA256)) {
    acceptanceRehearsalSha256 = rehearsal.integrity_sha256 as string;
  } else {
    blockers.push("acceptance_rehearsal_invalid");
  }

  if (input.comparison.consistent !== true || input.comparison.differences.length !== 0) {
    blockers.push("comparison_invalid");
  }

  let restoreSha256 = "";
  if (input.restore.status === "passed" && safeString(input.restore.integrity_sha256, SHA256)) {
    restoreSha256 = input.restore.integrity_sha256;
  } else {
    blockers.push("restore_proof_invalid");
  }

  if (validateRollbackProof(input.rollback_pre_open, "pre_open").status !== "passed") {
    blockers.push("rollback_pre_open_invalid");
  }
  if (validateRollbackProof(input.rollback_post_open, "post_open").status !== "passed") {
    blockers.push("rollback_post_open_invalid");
  }

  const finalManifestSha256 = safeString(input.final_manifest_sha256, SHA256);
  if (!finalManifestSha256) blockers.push("final_manifest_invalid");

  const windowMs = Number.isSafeInteger(input.window_ms) && input.window_ms > 0 ? input.window_ms : 0;
  if (windowMs === 0) blockers.push("window_invalid");

  assertNoProductionAuthorization(input, blockers);

  const unsigned = {
    schema_version: CUTOVER_PACKAGE_VERSION,
    sealed: true,
    status: blockers.length === 0 ? "ready" : "blocked",
    blocker_codes: [...new Set(blockers)].sort(),
    identity,
    acceptance_rehearsal_sha256: acceptanceRehearsalSha256,
    comparison: { consistent: input.comparison.consistent },
    restore_sha256: restoreSha256,
    rollback: {
      pre_open: digestOf(input.rollback_pre_open),
      post_open: digestOf(input.rollback_post_open),
    },
    final_manifest_sha256: finalManifestSha256,
    window_ms: windowMs,
  } as const;
  const integrity_sha256 = digestOf(unsigned);
  return frozen({ ...unsigned, integrity_sha256 });
}

/** Recompute o resumo criptográfico e compara: qualquer divergência (um hash) falha fechado. */
export function verifyCutoverPackage(pkg: CutoverPackage): { readonly status: "ready" | "blocked" } {
  if (pkg.sealed !== true || pkg.schema_version !== CUTOVER_PACKAGE_VERSION) {
    return { status: "blocked" };
  }
  const { integrity_sha256, ...unsigned } = pkg;
  if (digestOf(unsigned) !== integrity_sha256) return { status: "blocked" };
  return unsigned.status === "ready" && unsigned.blocker_codes.length === 0
    ? { status: "ready" }
    : { status: "blocked" };
}

/** Congela o pacote em todas as profundidades: depois de fechado, nada muda. */
function frozen<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const child = (value as Record<string, unknown>)[key];
      if (child !== null && typeof child === "object") frozen(child);
    }
    Object.freeze(value);
  }
  return value;
}