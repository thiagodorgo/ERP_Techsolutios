import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

// Inventário de candidatos, inclusive as pendências anteriores à virada.
// Um novo candidato exige classificação explícita. O inventário não atesta cobertura.
function scan(file: string, source: string) {
  const calls = /\b([\w$]+)\.(get|post|patch|put|delete|all|use|register|send|sendMail|sendEmail|issue|dispatch|publish|transmit|enqueue)\s*\(\s*([^\n,)]*)/g;
  const entries: string[] = [];
  for (const match of source.matchAll(calls)) {
    const [, receiver, method, first] = match;
    if (method === "register" && !/registry/i.test(receiver)) continue;
    if (["get", "post", "patch", "put", "delete", "all", "use"].includes(method) &&
        !/^(app|router|\w+Router)$/i.test(receiver)) continue;
    if (["response", "res"].includes(receiver)) continue;
    const mount = method === "use" ? source.slice(match.index!).split("\n")[0] : undefined;
    entries.push(file + " " + (mount?.trim() ?? receiver + "." + method + " " + first.trim()));
  }
  return entries.sort();
}

function inspect() {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts")).map((file) => "src/" + file.replaceAll("\\", "/")).sort();
  return files.flatMap((file) => scan(file, readFileSync(file, "utf8")));
}

test("T-X7-MAPA rejeita a inclusão de rota, job ou envio sem classificação", () => {
  const { candidates: expected } = JSON.parse(readFileSync("tests/fixtures/legacy-cutover-boundaries.json", "utf8"));
  const actual = inspect();
  const changes = actual.filter((entry, index) => entry !== expected[index]);
  assert.ok(!changes.length && actual.length === expected.length,
    "Revisar fronteiras: " + changes.slice(0, 3).join("; "));
});

test("T-X7-MAPA exige motivo por fronteira classificada desde a virada", () => {
  const reasons: Record<string, string> = JSON.parse(readFileSync("tests/fixtures/legacy-cutover-boundary-reasons.json", "utf8"));
  const actual = new Set(inspect());
  assert.ok(Object.keys(reasons).length > 0);
  for (const [entry, reason] of Object.entries(reasons)) {
    assert.ok(actual.has(entry), "Motivo sem fronteira: " + entry);
    assert.ok(reason.trim().length >= 40, "Fronteira sem motivo: " + entry);
  }
});

test("T-X7-MAPA exige a trava antes do primeiro efeito das bordas ligadas", () => {
  const order = [
    ["src/app.ts", "app.use(\"/api/v1\", createCutoverHttpGuard());", "app.use(\"/api/v1\", createYardAreaGate());"],
    ["src/infra/jobs/job.worker.ts", 'beginCutoverWork(candidate.tenantId, "job"', "await handler(job.payload, job)"],
    ["src/modules/fiscal/nfse-dispatch.jobs.ts", 'runCutoverWork(tenantId, "dispatch"', "dependencies.repository.leaseNextPending("],
    ["src/modules/legacy-import/legacy-import-prisma.repository.ts", "await this.guardLoad?.(tx, tenantId, batchId);", "const lease = await acquireLeaseOnTx(tx, tenantId, batchId)"],
    ...JSON.parse(readFileSync("tests/fixtures/legacy-cutover-boundaries.json", "utf8")).publicWrites,
  ];
  for (const [file, guard, effect] of order) {
    const source = readFileSync(file!, "utf8");
    const start = source.indexOf(guard!);
    assert.ok(start >= 0 && start < source.indexOf(effect!), file);
  }
});
