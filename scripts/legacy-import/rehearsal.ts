import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { compareIntegralRehearsals, isCutoverIdentity } from "../../src/modules/legacy-import/cutover-gates.js";
import { writeRehearsalReceipt, writeRehearsalReceiptFile } from "../../src/modules/legacy-import/rehearsal-receipt.js";
import {
  runDryRehearsal, type DryRehearsalPhase, type DryRehearsalScope,
} from "../../src/modules/legacy-import/rehearsal.service.js";

/** Cada fase responde `true` só depois de conferida. Ausência, erro ou outra resposta para o ensaio. */
export type RehearsalPorts = {
  readonly phases: Partial<Record<DryRehearsalPhase, (scope: DryRehearsalScope) => Promise<boolean>>>;
  /** Volume e pico medidos pelo ambiente do ensaio. */
  readonly probe: () => Promise<unknown>;
  readonly now?: () => number;
};

const withoutPorts: RehearsalPorts = {
  phases: {},
  probe: async () => { throw new Error("rehearsal_probe_unavailable"); },
};

function parseRequest(input: unknown): DryRehearsalScope {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("rehearsal_request_invalid");
  const { organization_ref, execution_ref, identity, ...extra } = input as Record<string, unknown>;
  if (Object.keys(extra).length || typeof organization_ref !== "string" || typeof execution_ref !== "string" ||
      !isCutoverIdentity(identity)) throw new Error("rehearsal_request_invalid");
  return { organization_ref, execution_ref, identity };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Mede um ensaio seco e grava o recibo público, que nunca substitui outro.
 * O destino é conferido antes da primeira fase, para não perder um ensaio inteiro na gravação.
 */
export async function runRehearsalCommand(input: unknown, destination: string, ports: RehearsalPorts = withoutPorts) {
  const scope = parseRequest(input);
  if (await exists(destination)) throw new Error("rehearsal_receipt_exists");
  const result = await runDryRehearsal({
    ...scope,
    now: ports.now ?? (() => Math.trunc(performance.now())),
    probe: ports.probe,
    async executePhase(phase, context) {
      const passed = await ports.phases[phase]?.(context) === true;
      return { ...scope, phase, status: passed ? "passed" : "failed" };
    },
  });
  if (result.status === "measured") {
    await writeRehearsalReceipt(destination, result.measurement.evidence, writeRehearsalReceiptFile);
  }
  return result;
}

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));

async function main(args: readonly string[]): Promise<number> {
  const [mode, first, second] = args;
  if (mode === "--execute") {
    console.error("rehearsal_execute_unavailable");
    return 2;
  }
  if (process.env.NODE_ENV === "production") {
    console.error("rehearsal_production_forbidden");
    return 2;
  }
  if (args.length !== 3 || (mode !== "--dry-run" && mode !== "--compare") || first!.startsWith("-") || second!.startsWith("-")) {
    console.error("Uso: rehearsal.sh --dry-run <solicitacao.json> <recibo.json> ou --compare <ensaio-1.json> <ensaio-2.json>");
    return 2;
  }
  if (mode === "--compare") {
    const comparison = compareIntegralRehearsals(await readJson(first!), await readJson(second!));
    console.log(JSON.stringify(comparison));
    return comparison.consistent ? 0 : 1;
  }
  let request: DryRehearsalScope;
  try {
    request = parseRequest(await readJson(first!));
  } catch {
    console.error("rehearsal_request_invalid");
    return 2;
  }
  const result = await runRehearsalCommand(request, second!);
  console.log(JSON.stringify(result));
  return result.status === "measured" ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error && error.message === "rehearsal_receipt_exists" ? error.message : "rehearsal_failed");
    process.exitCode = 1;
  }
}
