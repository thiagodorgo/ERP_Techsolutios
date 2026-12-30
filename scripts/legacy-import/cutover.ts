import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../../src/database/pg-connection.js";
import { withTenantRls } from "../../src/database/rls.js";
import { isCutoverIdentity } from "../../src/modules/legacy-import/cutover-gates.js";
import { checkCutoverAuthorization, verifyCutoverPackageForScope } from "../../src/modules/legacy-import/cutover-package.js";
import { isCutoverStage } from "../../src/modules/legacy-import/cutover-origins.js";
import { OperationalEvidenceError, recordFinalDryRun } from "../../src/modules/legacy-import/operational-evidence.js";
import { runPrismaCutoverDryRun, type PrismaCutoverDryRunPorts } from "../../src/modules/legacy-import/cutover-state-prisma.repository.js";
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
) {
  return recordFinalDryRun({ pkg, pin, request }, {
    clock: systemClock,
    async dryRun() {
      const { value, calls } = await countOutboundCalls(() => withTenantRls(client, request.tenantId, async unitOfWork => {
        const { report } = await runPrismaCutoverDryRun({ ...request, unitOfWork });
        return { report, writes: await countDatabaseWrites(unitOfWork) };
      }, { isolationLevel: "RepeatableRead" }));
      return { report: value.report, externalEffects: value.writes + calls };
    },
  });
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
  const recordDryRun = args.length === 6 && args[2] === "--record" && args.slice(3).every((path) => !path.startsWith("-"));
  if ((args.length !== 2 && !recordDryRun) || args[0] !== "--dry-run" || args[1]!.startsWith("-")) {
    console.error("Uso: cutover.sh --dry-run <solicitacao.json> [--record <pacote.json> <aprovacao.json> <recibo-novo.json>], --record-evidence technical_rehearsal|measured_restore <pedido.json> <recibo-novo.json>, --record-evidence acceptance_rehearsal <pedido.json> <recibo-novo.json> <recibo-tecnico.json>, --verify-package <pacote.json> <aprovacao.json> ou --verify-authorization <pacote.json> <aprovacao.json> <recibo.json>");
    return 2;
  }
  let request: ReturnType<typeof parseRequest>;
  try {
    request = parseRequest(JSON.parse(await readFile(args[1]!, "utf8")));
  } catch {
    console.error("cutover_request_invalid");
    return 2;
  }
  const recording = recordDryRun ? {
    destination: await resolveReceiptDestination(args[5]!), pkg: await readPrivateJson(args[3]!), pin: await readPrivateJson(args[4]!),
  } : undefined;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("cutover_database_url_required");
    return 2;
  }
  const client = createPrismaClient(databaseUrl);
  try {
    if (recording) {
      const { receipt } = await runRecordedDryRun(client, request, recording.pkg, recording.pin);
      await writeReceipt(recording.destination, receipt);
      console.log(JSON.stringify({ status: "recorded", evidence: "final_dry_run", integrity_sha256: receipt.integrity_sha256 }));
      return 0;
    }
    const report = await runCutoverCommand(client, request);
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
