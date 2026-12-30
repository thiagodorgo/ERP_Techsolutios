import { createHash } from "node:crypto";
import type { CutoverIdentity } from "./cutover-origins.js";
import { isCutoverIdentity, validateRollbackProof } from "./cutover-gates.js";

export const CUTOVER_PACKAGE_VERSION = "cutover_package@3" as const;

const SHA256 = /^[a-f0-9]{64}$/;
const OPAQUE_REF = /^[a-zA-Z0-9_-]{1,80}$/;

export type CutoverPackageBlocker =
  | "identity_invalid"
  | "acceptance_rehearsal_invalid"
  | "comparison_invalid"
  | "restore_proof_invalid"
  | "rollback_pre_open_invalid"
  | "rollback_post_open_invalid"
  | "load_proof_invalid"
  | "counts_proof_invalid"
  | "approvals_proof_invalid"
  | "final_manifest_invalid"
  | "window_invalid"
  | "production_authorization_forbidden"
  // Sem as medições dos dois ensaios integrais, do restore e do ensaio seco final o
  // pacote nunca fica pronto; `missing_evidence` nomeia as que faltam.
  | "operational_rehearsal_pending";

const operationalEvidenceNames = [
  "technical_rehearsal", "acceptance_rehearsal", "measured_restore", "final_dry_run",
] as const;
export type OperationalEvidenceName = (typeof operationalEvidenceNames)[number];
type OperationalDigests = Record<OperationalEvidenceName, string>;

export type PackageScope = CutoverIdentity & { readonly organization_ref: string };

const scopeKeys = [
  "organization_ref", "batch_ref", "snapshot_sha256", "manifest_sha256",
  "approved_head", "contract_version", "transformer_version",
] as const satisfies readonly (keyof PackageScope)[];

const proofBlockers = {
  acceptance_rehearsal: "acceptance_rehearsal_invalid",
  comparison: "comparison_invalid",
  restore: "restore_proof_invalid",
  rollback_pre_open: "rollback_pre_open_invalid",
  rollback_post_open: "rollback_post_open_invalid",
  load: "load_proof_invalid",
  counts: "counts_proof_invalid",
  approvals: "approvals_proof_invalid",
  final_manifest: "final_manifest_invalid",
  window: "window_invalid",
} as const satisfies Record<string, CutoverPackageBlocker>;

type ProofName = keyof typeof proofBlockers;
type ProofPayload = Record<string, unknown>;

export type CutoverPackageInput = Readonly<
  { identity: unknown; operational_evidence?: unknown } & Partial<Record<ProofName, unknown>>
>;

export type CutoverPackage = Readonly<{
  schema_version: typeof CUTOVER_PACKAGE_VERSION;
  sealed: true;
  status: "ready" | "blocked";
  blocker_codes: readonly CutoverPackageBlocker[];
  missing_evidence: readonly OperationalEvidenceName[];
  identity: Readonly<CutoverIdentity> | null;
  scope_sha256: string;
  acceptance_rehearsal_sha256: string;
  comparison: Readonly<{ consistent: boolean }>;
  restore_sha256: string;
  rollback: Readonly<{ pre_open: string; post_open: string }>;
  load_sha256: string;
  counts_sha256: string;
  approvals_sha256: string;
  final_manifest_sha256: string;
  window_ms: number;
  /** Compromisso com as provas; o ensaio seco final tem de citar exatamente este valor. */
  content_sha256: string;
  operational_evidence: Readonly<OperationalDigests>;
  integrity_sha256: string;
}>;

const isRecord = (value: unknown): value is ProofPayload =>
  value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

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

function safeString(value: unknown, pattern: RegExp): string {
  return typeof value === "string" && pattern.test(value) ? value : "";
}

const forbiddenAuthorization = [
  "authorized", "unanimous_joint", "owner_order", "execute", "order_to_open", "production_authorized",
];

function hasProductionAuthorization(value: unknown): boolean {
  return isRecord(value) && forbiddenAuthorization.some((key) => Object.hasOwn(value, key));
}

export function readPackageScope(value: unknown): PackageScope | undefined {
  if (!isRecord(value)) return undefined;
  const organizationRef = safeString(value.organization_ref, OPAQUE_REF);
  if (!organizationRef || !isCutoverIdentity(value)
    || !safeString(value.batch_ref, OPAQUE_REF)) return undefined;
  return {
    organization_ref: organizationRef,
    batch_ref: value.batch_ref,
    snapshot_sha256: value.snapshot_sha256,
    manifest_sha256: value.manifest_sha256,
    approved_head: value.approved_head,
    contract_version: value.contract_version,
    transformer_version: value.transformer_version,
  };
}

function matchesScope(proof: ProofPayload, scope: PackageScope): boolean {
  return scopeKeys.every((key) => Object.hasOwn(proof, key) && proof[key] === scope[key]);
}

/** Digest do recibo, só quando ele confere com o próprio conteúdo. */
function receiptDigest(receipt: ProofPayload): string {
  const { integrity_sha256, ...content } = receipt;
  return digestOf(content) === integrity_sha256 ? integrity_sha256 : "";
}

function passedDigest(proof: ProofPayload): string {
  return proof.status === "passed" ? receiptDigest(proof) : "";
}

function readWindow(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

const proofValidators = {
  acceptance_rehearsal: (proof) =>
    safeString(proof.execution_ref, OPAQUE_REF) !== "" && safeString(proof.integrity_sha256, SHA256) !== "",
  comparison: (proof) => proof.consistent === true && Array.isArray(proof.differences) && proof.differences.length === 0,
  restore: (proof) => passedDigest(proof) !== "",
  rollback_pre_open: (proof) => validateRollbackProof(proof, "pre_open").status === "passed",
  rollback_post_open: (proof) => validateRollbackProof(proof, "post_open").status === "passed",
  load: (proof) => passedDigest(proof) !== "",
  counts: (proof) => passedDigest(proof) !== "",
  approvals: (proof) => passedDigest(proof) !== "",
  final_manifest: (proof, scope) => proof.integrity_sha256 === scope.manifest_sha256,
  window: (proof) => readWindow(proof.window_ms) > 0,
} satisfies Record<ProofName, (proof: ProofPayload, scope: PackageScope) => boolean>;

function publicIdentity(scope: PackageScope | undefined): CutoverIdentity | null {
  if (!scope) return null;
  const { organization_ref: _privateReference, ...identity } = scope;
  return identity;
}

const isPositive = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value > 0;

function utcMillis(value: unknown): number {
  const millis = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(millis) && new Date(millis).toISOString() === value ? millis : NaN;
}

/** Comparações com horário inválido (NaN) são sempre falsas e, portanto, recusam. */
function ranAfter(receipt: ProofPayload, previousEnd: number): boolean {
  const start = utcMillis(receipt.started_at);
  return start >= previousEnd && utcMillis(receipt.finished_at) > start;
}

function measuredRehearsal(receipt: ProofPayload, kind: "technical" | "acceptance"): boolean {
  return receipt.kind === kind && safeString(receipt.execution_ref, OPAQUE_REF) !== "" &&
    isPositive(receipt.restore_seconds) && isPositive(receipt.post_open_seconds);
}

function measuredRestore(receipt: ProofPayload): boolean {
  const { expected_counts: expected, restored_counts: restored } = receipt;
  return isPositive(receipt.backup_bytes) && safeString(receipt.backup_sha256, SHA256) !== "" &&
    receipt.restored_sha256 === receipt.backup_sha256 && isRecord(expected) && isRecord(restored) &&
    ["tenants", "users", "rls_policies", "tables"].every((key) => Number.isSafeInteger(expected[key]) && isPositive(expected[key])) &&
    canonicalJson(expected) === canonicalJson(restored);
}

const evidenceForm: Record<OperationalEvidenceName, (receipt: ProofPayload) => boolean> = {
  technical_rehearsal: (receipt) => measuredRehearsal(receipt, "technical") && ranAfter(receipt, 0),
  acceptance_rehearsal: (receipt) => measuredRehearsal(receipt, "acceptance") && ranAfter(receipt, 0),
  measured_restore: measuredRestore,
  final_dry_run: (receipt) => receipt.external_effects === 0 && ranAfter(receipt, 0) &&
    safeString(receipt.content_sha256, SHA256) !== "",
};

/** Fecha uma medição no formato que o selo aceita. O selo ainda confere vínculo e ordem entre os recibos. */
export function sealOperationalReceipt<T extends ProofPayload>(name: OperationalEvidenceName, scope: PackageScope, measured: T) {
  const content = { ...measured, ...scope, status: "passed" as const };
  if (!evidenceForm[name](content)) throw new Error("evidence_measurement_invalid");
  return { ...content, integrity_sha256: digestOf(content) };
}

/** O recibo recebido é desta virada, está íntegro e tem a forma da medição pedida. */
export function acceptsOperationalReceipt(name: OperationalEvidenceName, scope: PackageScope, receipt: unknown): receipt is ProofPayload {
  return isRecord(receipt) && matchesScope(receipt, scope) && passedDigest(receipt) !== "" && evidenceForm[name](receipt);
}

/** Digest de cada medição operacional aceita; vazio para a que falta ou não confere. */
function readOperationalEvidence(
  received: ProofPayload, scope: PackageScope | undefined, proofs: Partial<Record<ProofName, ProofPayload>>, contentSha256: string,
): OperationalDigests {
  const digests: OperationalDigests = { technical_rehearsal: "", acceptance_rehearsal: "", measured_restore: "", final_dry_run: "" };
  const receipt = (name: OperationalEvidenceName): ProofPayload | undefined => {
    const candidate = received[name];
    return scope && isRecord(candidate) && matchesScope(candidate, scope) && passedDigest(candidate) ? candidate : undefined;
  };
  const accept = (name: OperationalEvidenceName, candidate: ProofPayload) => { digests[name] = receiptDigest(candidate); };

  const technical = receipt("technical_rehearsal");
  if (technical && measuredRehearsal(technical, "technical") && ranAfter(technical, 0)) accept("technical_rehearsal", technical);

  const acceptance = receipt("acceptance_rehearsal");
  const approved = proofs.acceptance_rehearsal;
  if (technical && digests.technical_rehearsal && acceptance && measuredRehearsal(acceptance, "acceptance") &&
      acceptance.execution_ref !== technical.execution_ref && ranAfter(acceptance, utcMillis(technical.finished_at)) &&
      approved?.execution_ref === acceptance.execution_ref && approved?.integrity_sha256 === acceptance.integrity_sha256) {
    accept("acceptance_rehearsal", acceptance);
  }

  const restore = receipt("measured_restore");
  if (restore && measuredRestore(restore) && proofs.restore?.integrity_sha256 === restore.integrity_sha256) {
    accept("measured_restore", restore);
  }

  const dryRun = receipt("final_dry_run");
  if (acceptance && digests.acceptance_rehearsal && dryRun && dryRun.content_sha256 === contentSha256 &&
      dryRun.external_effects === 0 && ranAfter(dryRun, utcMillis(acceptance.finished_at))) {
    accept("final_dry_run", dryRun);
  }
  return digests;
}

/** Seals receipts already obtained from their operational origins. The public
 * package commits to the organization without exposing its private reference. */
export function sealCutoverPackage(input: CutoverPackageInput): CutoverPackage {
  const blockers = new Set<CutoverPackageBlocker>();
  const scope = readPackageScope(input.identity);
  const proofs: Partial<Record<ProofName, ProofPayload>> = {};
  if (!scope) blockers.add("identity_invalid");
  const received = isRecord(input.operational_evidence) ? input.operational_evidence : {};
  if ([input, input.identity, received, ...Object.values(received)].some(hasProductionAuthorization)) {
    blockers.add("production_authorization_forbidden");
  }
  for (const name of Object.keys(proofBlockers) as ProofName[]) {
    const proof = input[name];
    if (hasProductionAuthorization(proof)) blockers.add("production_authorization_forbidden");
    if (!scope || !isRecord(proof) || !matchesScope(proof, scope) || !proofValidators[name](proof, scope)) {
      blockers.add(proofBlockers[name]);
    } else {
      proofs[name] = proof;
    }
  }

  const proofDigest = (name: ProofName) => safeString(proofs[name]?.integrity_sha256, SHA256);
  const content = {
    identity: publicIdentity(scope),
    scope_sha256: scope ? digestOf(scope) : "",
    acceptance_rehearsal_sha256: proofDigest("acceptance_rehearsal"),
    comparison: { consistent: proofs.comparison !== undefined },
    restore_sha256: proofDigest("restore"),
    rollback: { pre_open: proofDigest("rollback_pre_open"), post_open: proofDigest("rollback_post_open") },
    load_sha256: proofDigest("load"),
    counts_sha256: proofDigest("counts"),
    approvals_sha256: proofDigest("approvals"),
    final_manifest_sha256: proofDigest("final_manifest"),
    window_ms: readWindow(proofs.window?.window_ms),
  };
  const contentSha256 = digestOf(content);
  const evidence = readOperationalEvidence(received, scope, proofs, contentSha256);
  const missing = operationalEvidenceNames.filter((name) => !evidence[name]);
  if (missing.length) blockers.add("operational_rehearsal_pending");
  const unsigned = {
    schema_version: CUTOVER_PACKAGE_VERSION,
    sealed: true,
    status: blockers.size === 0 ? "ready" : "blocked",
    blocker_codes: [...blockers].sort(),
    missing_evidence: missing,
    ...content,
    content_sha256: contentSha256,
    operational_evidence: evidence,
  } as const;
  return frozen({ ...unsigned, integrity_sha256: digestOf(unsigned) });
}

export type CutoverPackageVerification = Readonly<{
  status: "ready" | "blocked";
  /** Presentes só quando o pacote está íntegro e o próprio selo o bloqueia. */
  blocker_codes?: readonly CutoverPackageBlocker[];
  missing_evidence?: readonly OperationalEvidenceName[];
}>;

export function verifyCutoverPackage(pkg: CutoverPackage): CutoverPackageVerification {
  if (pkg.sealed !== true || pkg.schema_version !== CUTOVER_PACKAGE_VERSION) return { status: "blocked" };
  const { integrity_sha256, ...unsigned } = pkg;
  if (digestOf(unsigned) !== integrity_sha256) return { status: "blocked" };
  // O que falta sai dos digests, não da lista declarada: um "pronto" sem medição é recusado.
  const missing = operationalEvidenceNames.filter((name) => !safeString(unsigned.operational_evidence?.[name], SHA256));
  return unsigned.status === "ready" && unsigned.blocker_codes.length === 0 && missing.length === 0
    ? { status: "ready" }
    : { status: "blocked", blocker_codes: unsigned.blocker_codes, missing_evidence: missing };
}

/** Verifica um arquivo pelo escopo e pelo digest aprovados fora do próprio pacote. */
export function verifyCutoverPackageForScope(
  pkg: unknown, pin: unknown,
): CutoverPackageVerification {
  if (!isRecord(pkg) || !isRecord(pin)) return { status: "blocked" };
  const scope = readPackageScope(pin.identity);
  const approvedDigest = safeString(pin.integrity_sha256, SHA256);
  if (!scope || !approvedDigest || pkg.integrity_sha256 !== approvedDigest ||
      pkg.scope_sha256 !== digestOf(scope) || !Array.isArray(pkg.blocker_codes)) {
    return { status: "blocked" };
  }
  try {
    return verifyCutoverPackage(pkg as CutoverPackage);
  } catch {
    return { status: "blocked" };
  }
}

type AuthorizationBlocker =
  | "authorization_missing"
  | "authorization_scope_mismatch"
  | "authorization_package_mismatch"
  | "authorization_expired"
  | "authorization_already_used"
  | "unanimous_joint_missing"
  | "owner_order_missing";

/** Confere as condições do recibo privado. O comando seco conserva a abertura bloqueada. */
export function checkCutoverAuthorization(authorization: unknown, pin: unknown, now: Date): {
  readonly status: "checked" | "blocked";
  readonly opening: "blocked";
  readonly blockers: readonly AuthorizationBlocker[];
} {
  if (!isRecord(authorization)) return { status: "blocked", opening: "blocked", blockers: ["authorization_missing"] };
  const blockers: AuthorizationBlocker[] = [];
  const receivedScope = readPackageScope(authorization.identity);
  const expected = isRecord(pin) ? pin : {};
  const expectedScope = readPackageScope(expected.identity);
  if (!receivedScope || !expectedScope || !matchesScope(receivedScope, expectedScope)) {
    blockers.push("authorization_scope_mismatch");
  }
  if (!safeString(expected.integrity_sha256, SHA256) || authorization.package_integrity_sha256 !== expected.integrity_sha256) {
    blockers.push("authorization_package_mismatch");
  }
  const expiry = typeof authorization.valid_until_utc === "string" ? Date.parse(authorization.valid_until_utc) : NaN;
  if (!Number.isFinite(expiry) || !(expiry > now.getTime()) || new Date(expiry).toISOString() !== authorization.valid_until_utc) {
    blockers.push("authorization_expired");
  }
  if (authorization.used_at !== null) blockers.push("authorization_already_used");
  if (authorization.unanimous_joint !== true) blockers.push("unanimous_joint_missing");
  if (authorization.owner_order !== true) blockers.push("owner_order_missing");
  return { status: blockers.length ? "blocked" : "checked", opening: "blocked", blockers };
}

function frozen<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
}