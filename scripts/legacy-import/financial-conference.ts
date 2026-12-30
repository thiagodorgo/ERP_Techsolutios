import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { conferFinancialEvidence } from "../../src/modules/legacy-import/financial-conference.js";
import type { FinancialCutoverContext } from "../../src/modules/legacy-import/financial-cutover.types.js";
import { OperationalEvidenceError } from "../../src/modules/legacy-import/operational-evidence.js";
import { parseStrictJson, StrictJsonError } from "../../src/modules/legacy-import/strict-json.js";
import { resolveReceiptDestination, writeReceipt } from "./operational-evidence.js";

const newContext = (): FinancialCutoverContext => ({ publicRunId: randomUUID(), utcAt: new Date().toISOString() });

/** Seco por padrão: a tela mostra só o parecer e as quantidades. As linhas, com referência privada, só com `--record`. */
export async function runFinancialConference(args: readonly string[], context = newContext()) {
  const recording = args[0] === "--record";
  const [input, output] = recording ? args.slice(1) : args;
  if (!input || args.length !== (recording ? 3 : 1) || [input, output].some((path) => path?.startsWith("-"))) {
    throw new OperationalEvidenceError("conference_usage");
  }
  const destination = recording ? await resolveReceiptDestination(output!) : undefined;
  const text = await readFile(input, "utf8").catch(() => { throw new OperationalEvidenceError("conference_evidence_unreadable"); });
  const { report, lines } = conferFinancialEvidence(parseStrictJson(text), context);
  if (destination) await writeReceipt(destination, { report, lines });
  const areas: Record<string, number> = {};
  for (const { area } of lines) areas[area] = (areas[area] ?? 0) + 1;
  return { recorded: recording, report, lines: areas, unexplained: lines.filter((line) => !line.explained).length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runFinancialConference(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.report.overall === "ready" && result.unexplained === 0 ? 0 : 1;
  } catch (error) {
    const reason = error instanceof OperationalEvidenceError || error instanceof StrictJsonError ? error.reason : "conference_failed";
    console.error(reason === "conference_usage"
      ? "Uso: financial-conference.ts <evidencia.json> ou --record <evidencia.json> <relatorio-novo.json>" : reason);
    process.exitCode = 2;
  }
}
