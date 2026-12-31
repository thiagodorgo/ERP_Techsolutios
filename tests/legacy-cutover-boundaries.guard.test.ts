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

const fixture = readFileSync("tests/fixtures/legacy-cutover-boundaries.json", "utf8");
const { candidates: reasons, publicWrites }: { candidates: Record<string, string>; publicWrites: string[][] } = JSON.parse(fixture);

test("T-X7-MAPA rejeita a inclusão de rota, job ou envio sem classificação", () => {
  const actual = new Set(inspect());
  const missing = [...actual].filter((entry) => !Object.hasOwn(reasons, entry));
  const stale = Object.keys(reasons).filter((entry) => !actual.has(entry));
  assert.deepEqual({ missing: missing.slice(0, 3), stale: stale.slice(0, 3) }, { missing: [], stale: [] }, "Revisar fronteiras");
});

test("T-X7-MAPA tem uma linha por fronteira, com motivo e sem repetição", () => {
  // JSON.parse esconde a chave repetida; por isso a repetição é procurada no texto do arquivo.
  const written = fixture.slice(fixture.indexOf('"candidates"')).split(/\r?\n/)
    .flatMap((line) => /^ {4}("(?:[^"\\]|\\.)*"): "/.exec(line)?.slice(1) ?? []).map((key) => JSON.parse(key) as string);
  assert.deepEqual(written.filter((entry, index) => written.indexOf(entry) !== index), [], "Fronteira repetida");
  assert.equal(written.length, Object.keys(reasons).length, "Cada fronteira ocupa uma linha");
  assert.deepEqual(Object.entries(reasons).filter(([, reason]) => reason.trim().length < 40).map(([entry]) => entry), [], "Fronteira sem motivo");
});

test("T-X7-MAPA não atribui a trava central a quem não passa por ela", () => {
  const outside = /^src\/(portal-app|integrations\/traccar\/|routes\/health|modules\/auth\/routes\/|modules\/(owner-portal|authority)\/[\w-]*(portal|mobile)\.routes|modules\/auction\/(auction-lot-public|auctioneer-portal-public)\.routes)/;
  assert.deepEqual(Object.entries(reasons)
    .filter(([entry, reason]) => outside.test(entry) && /atrás da trava central|passa por createCutoverHttpGuard/.test(reason))
    .map(([entry]) => entry), []);
});

test("T-X7-MAPA exige a trava antes do primeiro efeito das bordas ligadas", () => {
  const order = [
    ["src/app.ts", "app.use(\"/api/v1\", createCutoverHttpGuard());", "app.use(\"/api/v1\", createYardAreaGate());"],
    ["src/infra/jobs/job.worker.ts", 'beginCutoverWork(candidate.tenantId, "job"', "await handler(job.payload, job)"],
    ["src/modules/fiscal/nfse-dispatch.jobs.ts", 'runCutoverWork(tenantId, "dispatch"', "dependencies.repository.leaseNextPending("],
    ["src/modules/legacy-import/legacy-import-prisma.repository.ts", "await this.guardLoad?.(tx, tenantId, batchId);", "const lease = await acquireLeaseOnTx(tx, tenantId, batchId)"],
    ...publicWrites,
  ];
  for (const [file, guard, effect] of order) {
    const source = readFileSync(file!, "utf8");
    const start = source.indexOf(guard!);
    assert.ok(start >= 0 && start < source.indexOf(effect!), file);
  }
});
