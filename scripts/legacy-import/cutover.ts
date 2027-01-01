import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../../src/database/pg-connection.js";
import { withTenantRls } from "../../src/database/rls.js";
import { isCutoverIdentity } from "../../src/modules/legacy-import/cutover-gates.js";
import { checkCutoverAuthorization, sealCutoverPackage, verifyCutoverPackageForScope } from "../../src/modules/legacy-import/cutover-package.js";
import { isCutoverStage } from "../../src/modules/legacy-import/cutover-origins.js";
import { OperationalEvidenceError, recordFinalDryRun } from "../../src/modules/legacy-import/operational-evidence.js";
import { runPrismaCutoverDryRun, type PrismaCutoverDryRunPorts } from "../../src/modules/legacy-import/cutover-state-prisma.repository.js";
import { loadCutoverPorts, measureWriterCoverage } from "./cutover-origins.js";
import {
  countDatabaseWrites, countOutboundCalls, readPrivateJson, recordEvidence, resolveReceiptDestination, systemClock, writeReceipt,
} from "./operational-evidence.js";

const tenantIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function parseRequest(input: unknown) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("cutover_request_invalid");
  const data = input as Record<string, unknown>;
  const { tenantId, stage, identity } = data;
  if (typeof tenantId !== "string" || !tenantIdPattern.test(tenantId) || !isCutoverStage(stage) ||
      !isCutoverIdentity(identity)) {
    throw new Error("cutover_request_invalid");
  }
  return { tenantId, stage, identity, expectedPhase: "BEFORE_OPEN" as const };
}

/** Sem as fontes prontas, o relatório sai com a trava e o parecer financeiro bloqueados. */
export async function runCutoverCommand(
  client: ReturnType<typeof createPrismaClient>, input: unknown, ports?: PrismaCutoverDryRunPorts,
) {
  const request = parseRequest(input);
  const { report } = await withTenantRls(client, request.tenantId, unitOfWork =>
    runPrismaCutoverDryRun({ ...request, unitOfWork }, ports), { isolationLevel: "RepeatableRead" });
  return report;
}

/** O mesmo ensaio seco, medido: conta o que a transação gravou e as chamadas de rede fora do banco. */
export async function runRecordedDryRun(
  client: ReturnType<typeof createPrismaClient>, request: ReturnType<typeof parseRequest>, pkg: unknown, pin: unknown,
  ports?: PrismaCutoverDryRunPorts,
) {
  return recordFinalDryRun({ pkg, pin, request }, {
    clock: systemClock,
    async dryRun() {
      const { value, calls } = await countOutboundCalls(() => withTenantRls(client, request.tenantId, async unitOfWork => {
        const { report } = await runPrismaCutoverDryRun({ ...request, unitOfWork }, ports);
        return { report, writes: await countDatabaseWrites(unitOfWork) };
      }, { isolationLevel: "RepeatableRead" }));
      return { report: value.report, externalEffects: value.writes + calls };
    },
  });
}

/** As medições fora do banco ficam prontas antes da transação, que segura a trava dos escritores. */
export async function prepareCutoverPorts(
  request: ReturnType<typeof parseRequest>, originsPath: string | undefined, measureCoverage = measureWriterCoverage,
): Promise<PrismaCutoverDryRunPorts> {
  const covered = await measureCoverage(request.identity.approved_head);
  return {
    ...(originsPath !== undefined && await loadCutoverPorts(await readPrivateJson(originsPath), request.identity)),
    readWriterCoverage: async () => covered,
  };
}

/** `--origins` e `--record` são opcionais e vêm nesta ordem. */
export function readDryRunArguments(args: readonly string[]) {
  const [mode, request, ...rest] = args;
  const origins = rest[0] === "--origins" ? rest.splice(0, 2)[1] : undefined;
  const recording = rest[0] === "--record" && rest.length === 4 ? rest.splice(0, 4).slice(1) : undefined;
  const paths = [request, ...(args.includes("--origins") ? [origins] : []), ...(recording ?? [])];
  if (mode !== "--dry-run" || rest.length || paths.some((path) => !path || path.startsWith("-"))) return undefined;
  return { request: request!, origins, recording };
}

async function main(args: readonly string[]): Promise<number> {
  if (args[0] === "--execute") {
    console.error("cutover_execute_unavailable");
    return 2;
  }
  if (args[0] === "--record-evidence") {
    console.log(JSON.stringify(await recordEvidence(args.slice(1))));
    return 0;
  }
  if (args[0] === "--seal-package" && args.length === 3 && args.slice(1).every((path) => !path.startsWith("-"))) {
    if (process.env.NODE_ENV === "production") throw new OperationalEvidenceError("evidence_production_forbidden");
    const destination = await resolveReceiptDestination(args[2]!);
    const input = await readPrivateJson(args[1]!);
    if (typeof input !== "object" || input === null || Array.isArray(input) || !("identity" in input)) {
      throw new OperationalEvidenceError("cutover_package_input_invalid");
    }
    const pkg = sealCutoverPackage(input);
    await writeReceipt(destination, pkg);
    console.log(JSON.stringify({
      status: pkg.status, opening: "blocked", integrity_sha256: pkg.integrity_sha256,
      content_sha256: pkg.content_sha256, blocker_codes: pkg.blocker_codes, missing_evidence: pkg.missing_evidence,
    }));
    return pkg.status === "ready" ? 0 : 1;
  }
  const verifyPackage = args[0] === "--verify-package" && args.length === 3;
  const verifyAuthorization = args[0] === "--verify-authorization" && args.length === 4;
  if ((verifyPackage || verifyAuthorization) && args.slice(1).every((path) => !path.startsWith("-"))) {
    try {
      const [pkg, pin, authorization] = await Promise.all(args.slice(1).map(async (path) => JSON.parse(await readFile(path, "utf8"))));
      const result = verifyCutoverPackageForScope(pkg, pin);
      if (verifyAuthorization && result.status === "ready") {
        const audit = checkCutoverAuthorization(authorization, pin, new Date());
        console.log(JSON.stringify(audit));
        return audit.status === "checked" ? 0 : 1;
      }
      console.log(JSON.stringify(result));
      return result.status === "ready" ? 0 : 1;
    } catch {
      console.error("cutover_package_unreadable");
      return 1;
    }
  }
  const command = readDryRunArguments(args);
  if (!command) {
    console.error("Uso: cutover.sh --seal-package <entrada.json> <pacote-novo.json>, --dry-run <solicitacao.json> [--origins <indice.json>] [--record <pacote.json> <aprovacao.json> <recibo-novo.json>], --record-evidence technical_rehearsal|measured_restore <pedido.json> <recibo-novo.json>, --record-evidence acceptance_rehearsal <pedido.json> <recibo-novo.json> <recibo-tecnico.json>, --verify-package <pacote.json> <aprovacao.json> ou --verify-authorization <pacote.json> <aprovacao.json> <recibo.json>");
    return 2;
  }
  let request: ReturnType<typeof parseRequest>;
  try {
    request = parseRequest(JSON.parse(await readFile(command.request, "utf8")));
  } catch {
    console.error("cutover_request_invalid");
    return 2;
  }
  const [pkgPath, pinPath, receiptPath] = command.recording ?? [];
  const recording = command.recording ? {
    destination: await resolveReceiptDestination(receiptPath!), pkg: await readPrivateJson(pkgPath!), pin: await readPrivateJson(pinPath!),
  } : undefined;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("cutover_database_url_required");
    return 2;
  }
  const ports = await prepareCutoverPorts(request, command.origins);
  const client = createPrismaClient(databaseUrl);
  try {
    if (recording) {
      const { receipt } = await runRecordedDryRun(client, request, recording.pkg, recording.pin, ports);
      await writeReceipt(recording.destination, receipt);
      console.log(JSON.stringify({ status: "recorded", evidence: "final_dry_run", integrity_sha256: receipt.integrity_sha256 }));
      return 0;
    }
    const report = await runCutoverCommand(client, request, ports);
    console.log(JSON.stringify(report));
    return report.status === "ready" ? 0 : 1;
  } finally {
    await client.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof OperationalEvidenceError ? error.reason : "cutover_dry_run_failed");
    process.exitCode = 1;
  }
}
