/**
 * CLI fina da catraca financeira. Recebe ator, serviço e testemunhos do executor autenticado;
 * nunca lê credencial, nunca abre banco/rede por conta própria. Lê o manifesto privado, chama a
 * função pura e escreve somente o DTO público no destino explícito, atomicamente.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  evaluateFinancialCutover,
  isValidFinancialCutoverPublicReport,
} from "../../src/modules/legacy-import/financial-cutover-gate.js";
import type {
  FinancialCutoverContext,
  FinancialCutoverEvidence,
} from "../../src/modules/legacy-import/financial-cutover.types.js";

export type AuthenticatedCutoverExecutor = {
  /** Lê o manifesto privado ficcional e devolve a evidência já vinculada ao ator/execução confiável. */
  readEvidence(inputPath: string): Promise<FinancialCutoverEvidence>;
  /** Emite o ID público da execução e o relógio de evidência ANTES e independente da fonte. */
  context(evidence: FinancialCutoverEvidence): FinancialCutoverContext;
};

const USAGE = "uso: node scripts/legacy-import/m04-financial-cutover-gate.ts <manifesto-privado.json> <saida-publica.json>";

export async function main(
  argv: readonly string[],
  authenticatedExecutor: AuthenticatedCutoverExecutor | undefined,
): Promise<number> {
  const [inputPath, outputPath] = argv;
  if (!inputPath || !outputPath) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  if (!authenticatedExecutor) {
    process.stderr.write("legacy_cutover_gate_authenticated_executor_required\n");
    return 1;
  }

  const evidence = await authenticatedExecutor.readEvidence(inputPath);
  const context = authenticatedExecutor.context(evidence);
  const publicReport = evaluateFinancialCutover(evidence, context);
  if (!isValidFinancialCutoverPublicReport(publicReport)) {
    throw new Error("legacy_cutover_gate_public_report_allowlist_violation");
  }

  const target = resolve(outputPath);
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(publicReport, null, 2)}\n`, "utf8");
  await rename(temporary, target);
  return publicReport.overall === "ready" ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw new Error("legacy_cutover_gate_direct_execution_forbidden:use_authenticated_service");
}