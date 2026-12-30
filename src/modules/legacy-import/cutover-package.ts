import { createHash } from "node:crypto";
import type { CutoverIdentity } from "./cutover-origins.js";
import { isCutoverIdentity, validateRollbackProof } from "./cutover-gates.js";

export const CUTOVER_PACKAGE_VERSION = "cutover_package@2" as const;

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
  // O pacote selado em tempo de PR prova a maquinaria (validação de provas e
  // integridade), nunca a execução operacional. As duas execuções integrais, o
  // restore medido e o dry-run final sobre o lote acontecem fora de PR; enquanto
  // não existirem, o artefato público fica bloqueado com este código.
  | "operational_rehearsal_pending";

type PackageScope = CutoverIdentity & { readonly organization_ref: string };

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
  { identity: unknown } & Partial<Record<ProofName, unknown>>
>;

export type CutoverPackage = Readonly<{
  schema_version: typeof CUTOVER_PACKAGE_VERSION;
  sealed: true;
  status: "ready" | "blocked";
  blocker_codes: readonly CutoverPackageBlocker[];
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

function readScope(value: unknown): PackageScope | undefined {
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

function passedDigest(proof: ProofPayload): string {
  return proof.status === "passed" ? safeString(proof.integrity_sha256, SHA256) : "";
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

/** Seals receipts already obtained from their operational origins. The public
 * package commits to the organization without exposing its private reference. */
export function sealCutoverPackage(input: CutoverPackageInput): CutoverPackage {
  const blockers = new Set<CutoverPackageBlocker>();
  const scope = readScope(input.identity);
  const proofs: Partial<Record<ProofName, ProofPayload>> = {};
  if (!scope) blockers.add("identity_invalid");
  if (hasProductionAuthorization(input) || hasProductionAuthorization(input.identity)) {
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
  const unsigned = {
    schema_version: CUTOVER_PACKAGE_VERSION,
    sealed: true,
    status: blockers.size === 0 ? "ready" : "blocked",
    blocker_codes: [...blockers].sort(),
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
  } as const;
  return frozen({ ...unsigned, integrity_sha256: digestOf(unsigned) });
}

export function verifyCutoverPackage(pkg: CutoverPackage): { readonly status: "ready" | "blocked" } {
  if (pkg.sealed !== true || pkg.schema_version !== CUTOVER_PACKAGE_VERSION) return { status: "blocked" };
  const { integrity_sha256, ...unsigned } = pkg;
  if (digestOf(unsigned) !== integrity_sha256) return { status: "blocked" };
  return unsigned.status === "ready" && unsigned.blocker_codes.length === 0
    ? { status: "ready" }
    : { status: "blocked" };
}

/** Verifica um arquivo pelo escopo e pelo digest aprovados fora do próprio pacote. */
export function verifyCutoverPackageForScope(
  pkg: unknown, pin: unknown,
): { readonly status: "ready" | "blocked" } {
  if (!isRecord(pkg) || !isRecord(pin)) return { status: "blocked" };
  const scope = readScope(pin.identity);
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
  const receivedScope = readScope(authorization.identity);
  const expected = isRecord(pin) ? pin : {};
  const expectedScope = readScope(expected.identity);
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