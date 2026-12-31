import { measureRehearsal, type RehearsalMeasurement, type RehearsalMeasurementInput } from "./rehearsal-measurement.js";
import { writeRehearsalReceipt, type RehearsalReceiptWriter } from "./rehearsal-receipt.js";
import { isCutoverIdentity, matchesCutoverIdentity } from "./cutover-gates.js";
import type { CutoverIdentity } from "./cutover-origins.js";

export type RehearsalServiceInput = RehearsalMeasurementInput & {
  readonly destination: string;
  readonly writer: RehearsalReceiptWriter;
};

export async function runRehearsal(input: RehearsalServiceInput): Promise<RehearsalMeasurement> {
  const measurement = await measureRehearsal(input);
  await writeRehearsalReceipt(input.destination, measurement.evidence, input.writer);
  return measurement;
}

export const dryRehearsalPhases = [
  "source_frozen", "load", "reconciliation", "restore", "return_pre_open", "return_post_open", "external_effects",
] as const;
export type DryRehearsalPhase = typeof dryRehearsalPhases[number];

export type DryRehearsalScope = {
  readonly organization_ref: string;
  readonly execution_ref: string;
  readonly identity: CutoverIdentity;
};

type DryPhaseReceipt = DryRehearsalScope & {
  readonly phase: DryRehearsalPhase;
  readonly status: "passed" | "failed";
};

type DryRehearsalInput = DryRehearsalScope & Pick<RehearsalMeasurementInput, "now" | "probe"> & {
  executePhase(
    phase: DryRehearsalPhase, context: DryRehearsalScope & { readonly mode: "dry-run" },
  ): Promise<DryPhaseReceipt | undefined>;
};

type DryRehearsalResult =
  | { readonly status: "measured"; readonly opening: "blocked"; readonly measurement: RehearsalMeasurement }
  | {
      readonly status: "blocked"; readonly opening: "blocked"; readonly phase?: DryRehearsalPhase;
      readonly reason: "scope_invalid" | "phase_failed" | "phase_evidence_mismatch" | "measurement_invalid";
    };

class DryRehearsalPhaseError extends Error {
  constructor(readonly phase: DryRehearsalPhase, readonly reason: "phase_failed" | "phase_evidence_mismatch") {
    super(reason);
  }
}

/** Mede as portas de um ensaio seco sem emitir recibo de aceite ou ordem de abertura. */
export async function runDryRehearsal(input: DryRehearsalInput): Promise<DryRehearsalResult> {
  const { identity, organization_ref, execution_ref } = input;
  const opaqueRef = /^[a-zA-Z0-9_-]{1,80}$/;
  if (!isCutoverIdentity(identity) || typeof organization_ref !== "string" || !opaqueRef.test(organization_ref) ||
      typeof execution_ref !== "string" || !opaqueRef.test(execution_ref)) {
    return { status: "blocked", opening: "blocked", reason: "scope_invalid" };
  }
  const scope = Object.freeze({ identity: Object.freeze({ ...identity }), organization_ref, execution_ref, mode: "dry-run" as const });
  try {
    const measurement = await measureRehearsal({
      execution_ref, now: input.now, probe: input.probe,
      phases: dryRehearsalPhases.map((phase) => async () => {
        let proof: DryPhaseReceipt | undefined;
        try {
          proof = await input.executePhase(phase, scope);
        } catch {
          throw new DryRehearsalPhaseError(phase, "phase_failed");
        }
        if (!proof || proof.phase !== phase || proof.execution_ref !== execution_ref ||
            proof.organization_ref !== organization_ref || !isCutoverIdentity(proof.identity) ||
            !matchesCutoverIdentity(proof.identity, scope.identity)) {
          throw new DryRehearsalPhaseError(phase, "phase_evidence_mismatch");
        }
        if (proof.status !== "passed") throw new DryRehearsalPhaseError(phase, "phase_failed");
      }),
    });
    return { status: "measured", opening: "blocked", measurement };
  } catch (error) {
    return error instanceof DryRehearsalPhaseError
      ? { status: "blocked", opening: "blocked", phase: error.phase, reason: error.reason }
      : { status: "blocked", opening: "blocked", reason: "measurement_invalid" };
  }
}
