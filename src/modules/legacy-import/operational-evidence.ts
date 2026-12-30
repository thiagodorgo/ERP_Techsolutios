import {
  acceptsOperationalReceipt, readPackageScope, sealOperationalReceipt as sealReceipt, verifyCutoverPackageForScope, type PackageScope,
} from "./cutover-package.js";
import { matchesCutoverIdentity } from "./cutover-gates.js";
import type { CutoverGateReport, CutoverIdentity } from "./cutover-origins.js";
import { dryRehearsalPhases, runDryRehearsal, type DryRehearsalPhase } from "./rehearsal.service.js";

/** Os códigos são a única coisa que sai do comando: nem caminho, nem comando, nem mensagem de terceiros. */
export class OperationalEvidenceError extends Error {
  constructor(readonly reason: string) { super(reason); }
}

export type EvidenceClock = {
  /** Hora de início. A de fim sai da soma do tempo decorrido: ajuste do relógio no meio não altera a medida. */
  readonly startedAt: () => Date;
  /** Milissegundos inteiros, sempre crescentes. */
  readonly elapsed: () => number;
};

export type EvidenceCommand = readonly [string, ...string[]];
export type RehearsalContext = {
  readonly organization_ref: string;
  readonly execution_ref: string;
  readonly identity: CutoverIdentity;
  readonly step: DryRehearsalPhase | "probe";
};
export type DatabaseCounts = {
  readonly tenants: number; readonly users: number; readonly rls_policies: number; readonly tables: number;
};

const sealOperationalReceipt: typeof sealReceipt = (name, scope, measured) => {
  try {
    return sealReceipt(name, scope, measured);
  } catch {
    throw new OperationalEvidenceError("evidence_measurement_invalid");
  }
};

const invalid = (): never => { throw new OperationalEvidenceError("evidence_request_invalid"); };

/** Só as chaves previstas. Uma medida digitada no pedido (segundos, bytes, contagem) é recusada, não ignorada. */
function readFields<K extends string>(value: unknown, keys: readonly K[]): Record<K, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  const received = Object.keys(value);
  if (received.length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) return invalid();
  return value as Record<K, unknown>;
}

function readScopeField(value: unknown): PackageScope {
  const scope = readPackageScope(value);
  readFields(value, [
    "organization_ref", "batch_ref", "snapshot_sha256", "manifest_sha256", "approved_head", "contract_version", "transformer_version",
  ]);
  return scope && isOpaque(scope.organization_ref) && isOpaque(scope.batch_ref) ? scope : invalid();
}

/** Só algarismos pode ser documento de pessoa; uma referência opaca tem letra. */
function isOpaque(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value) && /[a-zA-Z]/.test(value);
}

function readCommand(value: unknown): EvidenceCommand {
  return Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === "string" && part !== "")
    ? value as unknown as EvidenceCommand : invalid();
}

function identityOf({ organization_ref: _organization, ...identity }: PackageScope): CutoverIdentity {
  return identity;
}

async function timed<T>(clock: EvidenceClock, work: () => Promise<T>) {
  const started = clock.startedAt();
  const from = clock.elapsed();
  const value = await work();
  // Uma medida abaixo de 1 ms não separa início e fim; o selo a recusa.
  const finished = new Date(started.getTime() + (clock.elapsed() - from));
  return { value, started_at: started.toISOString(), finished_at: finished.toISOString() };
}

/** Executa e cronometra as sete fases do ensaio. Cada fase devolve o próprio recibo, preso a esta execução. */
export async function recordRehearsal(
  kind: "technical" | "acceptance", request: unknown, technicalReceipt: unknown,
  ports: { readonly clock: EvidenceClock; run(command: EvidenceCommand, context: RehearsalContext): Promise<unknown> },
) {
  const { scope: rawScope, execution_ref: executionRef, phases: rawPhases, probe: rawProbe } =
    readFields(request, ["scope", "execution_ref", "phases", "probe"]);
  const scope = readScopeField(rawScope);
  if (!isOpaque(executionRef)) return invalid();
  const received = readFields(rawPhases, dryRehearsalPhases);
  const commands = Object.fromEntries(dryRehearsalPhases.map((phase) => [phase, readCommand(received[phase])])) as Record<DryRehearsalPhase, EvidenceCommand>;
  const probe = readCommand(rawProbe);
  if (kind === "acceptance") {
    if (!acceptsOperationalReceipt("technical_rehearsal", scope, technicalReceipt)) {
      throw new OperationalEvidenceError("evidence_technical_rehearsal_invalid");
    }
    if (technicalReceipt.execution_ref === executionRef || ports.clock.startedAt().getTime() < Date.parse(String(technicalReceipt.finished_at))) {
      throw new OperationalEvidenceError("evidence_acceptance_not_after_technical");
    }
  }
  const context = { organization_ref: scope.organization_ref, execution_ref: executionRef, identity: identityOf(scope) };
  const { value: result, ...period } = await timed(ports.clock, () => runDryRehearsal({
    ...context, now: ports.clock.elapsed,
    executePhase: async (phase) => await ports.run(commands[phase], { ...context, step: phase }) as never,
    probe: () => ports.run(probe, { ...context, step: "probe" }),
  }));
  if (result.status !== "measured") throw new OperationalEvidenceError(`evidence_rehearsal_${result.phase ?? "measurement"}_failed`);
  const durations = (result.measurement.evidence as { phase_durations_ms: readonly number[] }).phase_durations_ms;
  const seconds = (phase: DryRehearsalPhase) => durations[dryRehearsalPhases.indexOf(phase)]! / 1000;
  return sealOperationalReceipt(kind === "technical" ? "technical_rehearsal" : "acceptance_rehearsal", scope, {
    kind, execution_ref: executionRef, ...period,
    restore_seconds: seconds("restore"), post_open_seconds: seconds("return_post_open"),
    measurements: result.measurement.evidence,
  });
}

/** Mede a cópia, restaura exatamente os bytes medidos num banco vazio e compara as contagens dos dois bancos. */
export async function recordMeasuredRestore(request: unknown, ports: {
  readonly clock: EvidenceClock;
  measureBackup(path: string): Promise<{ readonly bytes: number; readonly sha256: string }>;
  countSource(): Promise<DatabaseCounts>;
  /** Tabelas já existentes no banco descartável. */
  countRestoreTables(): Promise<number>;
  /** Devolve o hash dos bytes que entregou ao restaurador; rejeita se ele não terminar com sucesso. */
  restore(path: string): Promise<string>;
  countRestored(): Promise<DatabaseCounts>;
}) {
  const { scope: rawScope, backup_path: path } = readFields(request, ["scope", "backup_path"]);
  const scope = readScopeField(rawScope);
  if (typeof path !== "string" || !path) return invalid();
  if (await ports.countRestoreTables() !== 0) throw new OperationalEvidenceError("evidence_restore_target_not_empty");
  const expected = await ports.countSource();
  const backup = await ports.measureBackup(path);
  const { value: restoredSha256, ...period } = await timed(ports.clock, () => ports.restore(path));
  if (restoredSha256 !== backup.sha256) throw new OperationalEvidenceError("evidence_backup_changed");
  const restored = await ports.countRestored();
  const counts = ({ tenants, users, rls_policies, tables }: DatabaseCounts) => ({ tenants, users, rls_policies, tables });
  if (JSON.stringify(counts(expected)) !== JSON.stringify(counts(restored))) {
    throw new OperationalEvidenceError("evidence_restore_counts_differ");
  }
  return sealOperationalReceipt("measured_restore", scope, {
    ...period, backup_bytes: backup.bytes, backup_sha256: backup.sha256, restored_sha256: restoredSha256,
    expected_counts: counts(expected), restored_counts: counts(restored),
  });
}

/** O ensaio seco só vira recibo sobre o pacote aprovado, na etapa de abertura, sem outra pendência e sem efeito medido. */
export async function recordFinalDryRun(input: {
  readonly pkg: unknown; readonly pin: unknown;
  readonly request: { readonly stage: string; readonly identity: CutoverIdentity };
}, ports: {
  readonly clock: EvidenceClock;
  dryRun(): Promise<{ readonly report: Pick<CutoverGateReport, "status">; readonly externalEffects: number }>;
}) {
  const scope = readPackageScope((input.pin as { identity?: unknown } | null)?.identity);
  const verified = verifyCutoverPackageForScope(input.pkg, input.pin);
  if (!scope || verified.blocker_codes?.join() !== "operational_rehearsal_pending" || verified.missing_evidence?.join() !== "final_dry_run") {
    throw new OperationalEvidenceError("evidence_package_not_pending_dry_run");
  }
  if (input.request.stage !== "opening" || !matchesCutoverIdentity(input.request.identity, scope)) return invalid();
  const { value, ...period } = await timed(ports.clock, ports.dryRun);
  if (value.externalEffects !== 0) throw new OperationalEvidenceError("evidence_external_effect_detected");
  if (value.report.status !== "ready") throw new OperationalEvidenceError("evidence_dry_run_blocked");
  return {
    report: value.report,
    receipt: sealOperationalReceipt("final_dry_run", scope, {
      ...period, content_sha256: (input.pkg as { content_sha256: string }).content_sha256, external_effects: value.externalEffects,
    }),
  };
}
