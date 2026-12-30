import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "../../src/database/pg-connection.js";
import { withTenantRls } from "../../src/database/rls.js";
import { isCutoverIdentity } from "../../src/modules/legacy-import/cutover-gates.js";
import { checkCutoverAuthorization, verifyCutoverPackageForScope } from "../../src/modules/legacy-import/cutover-package.js";
import { isCutoverStage } from "../../src/modules/legacy-import/cutover-origins.js";
import { runPrismaCutoverDryRun, type PrismaCutoverDryRunPorts } from "../../src/modules/legacy-import/cutover-state-prisma.repository.js";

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

async function main(args: readonly string[]): Promise<number> {
  if (args[0] === "--execute") {
    console.error("cutover_execute_unavailable");
    return 2;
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
  if (args.length !== 2 || args[0] !== "--dry-run" || args[1]!.startsWith("-")) {
    console.error("Uso: cutover.sh --dry-run <solicitacao.json>, --verify-package <pacote.json> <aprovacao.json> ou --verify-authorization <pacote.json> <aprovacao.json> <recibo.json>");
    return 2;
  }
  let request: ReturnType<typeof parseRequest>;
  try {
    request = parseRequest(JSON.parse(await readFile(args[1]!, "utf8")));
  } catch {
    console.error("cutover_request_invalid");
    return 2;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("cutover_database_url_required");
    return 2;
  }
  const client = createPrismaClient(databaseUrl);
  try {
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
  } catch {
    console.error("cutover_dry_run_failed");
    process.exitCode = 1;
  }
}
