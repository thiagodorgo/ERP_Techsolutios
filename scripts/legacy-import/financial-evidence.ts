import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assembleFinancialEvidence, composeEvidenceSnapshot, type FinancialEvidenceSections, type LegacyMoneyRows, type MissingCells,
} from "../../src/modules/legacy-import/financial-evidence.js";
import type { FinancialCutoverEvidence } from "../../src/modules/legacy-import/financial-cutover.types.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import type { LegacyReconciliationReport, LegacyReconciliationSnapshot } from "../../src/modules/legacy-import/reconciliation.types.js";
import { parseStrictJson, StrictJsonError } from "../../src/modules/legacy-import/strict-json.js";
import { resolveReceiptDestination, writeReceipt } from "./operational-evidence.js";

type ComposeInput = {
  readonly snapshot: LegacyReconciliationSnapshot;
  readonly legacy: LegacyMoneyRows;
  readonly parityCompositions: FinancialCutoverEvidence["parityCompositions"];
};
type AssembleInput = {
  readonly snapshot: LegacyReconciliationSnapshot;
  readonly report: LegacyReconciliationReport;
  readonly sections: FinancialEvidenceSections;
};
type Built = { readonly output: unknown; readonly missing: readonly MissingCells[] };

const STEPS = {
  compose: {
    keys: ["snapshot", "legacy", "parityCompositions"],
    build: (input: unknown): Built => {
      const { snapshot, legacy, parityCompositions } = input as ComposeInput;
      const result = composeEvidenceSnapshot(snapshot, legacy, parityCompositions);
      return { output: result, missing: result.missing };
    },
  },
  assemble: {
    keys: ["snapshot", "report", "sections"],
    build: (input: unknown): Built => {
      const { snapshot, report, sections } = input as AssembleInput;
      return { output: assembleFinancialEvidence(snapshot, report, sections), missing: [] };
    },
  },
} as const;
type Step = keyof typeof STEPS;

/** Só lê arquivos: não abre banco nem rede. Seco por padrão; a tela mostra apenas quantidades. */
export async function runFinancialEvidence(args: readonly string[]) {
  const recording = args[0] === "--record";
  const [step, input, output] = recording ? args.slice(1) : args;
  if (!step || !Object.hasOwn(STEPS, step) || !input || args.length !== (recording ? 4 : 2) || [input, output].some((path) => path?.startsWith("-"))) {
    throw new OperationalEvidenceError("evidence_usage");
  }
  const destination = recording ? await resolveReceiptDestination(output!) : undefined;
  const text = await readFile(input, "utf8").catch(() => { throw new OperationalEvidenceError("evidence_input_unreadable"); });
  const { output: built, missing } = buildStep(step as Step, parseStrictJson(text));
  if (destination) await writeReceipt(destination, built);
  const areas: Record<string, number> = {};
  for (const { area } of missing) areas[area] = (areas[area] ?? 0) + 1;
  return { recorded: recording, step: step as Step, missing: areas };
}

function buildStep(step: Step, value: unknown): Built {
  const { keys, build } = STEPS[step];
  const given = value && typeof value === "object" ? value : {};
  if (Object.keys(given).length !== keys.length || !keys.every((key) => Object.hasOwn(given, key))) {
    throw new OperationalEvidenceError("evidence_input_invalid");
  }
  try {
    return build(given);
  } catch (error) {
    if (error instanceof OperationalEvidenceError) throw error;
    throw new OperationalEvidenceError("evidence_input_invalid");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runFinancialEvidence(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = Object.keys(result.missing).length === 0 ? 0 : 1;
  } catch (error) {
    const reason = error instanceof OperationalEvidenceError || error instanceof StrictJsonError ? error.reason : "evidence_failed";
    console.error(reason === "evidence_usage"
      ? "Uso: financial-evidence.ts [--record] <compose|assemble> <entrada.json> [<saida-nova.json>]" : reason);
    process.exitCode = 2;
  }
}
