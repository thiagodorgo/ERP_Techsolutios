import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/legacy-import/rollback.mjs", import.meta.url));
const tenant = "00000000-0000-4000-8000-000000000001";
const batch = "00000000-0000-4000-8000-000000000002";
const rollback = "00000000-0000-4000-8000-000000000003";
const reason = "Conferência do lote";
const session = "sessao-ficticia";
const target = ["--tenant", tenant, "--batch", batch, "--rollback", rollback, "--reason", reason];

async function run(args: readonly string[], token?: string) {
  const child = spawn(process.execPath, [script, ...args], {
    env: { SystemRoot: process.env.SystemRoot, LEGACY_ROLLBACK_SESSION: token },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (data: string) => { stdout += data; });
  child.stderr.setEncoding("utf8").on("data", (data: string) => { stderr += data; });
  const [code] = await once(child, "close") as [number | null];
  return { code, stdout, stderr };
}

test("T-11 · operador valida o alvo, faz ensaio e executa somente pela API autenticada", async (t) => {
  const calls: Array<{ path: string; method: string; organization?: string; authorization?: string; body: unknown }> = [];
  let confirmed = true;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const part of request) raw += part;
    calls.push({
      path: request.url!,
      method: request.method!,
      organization: request.headers["x-screen-organization"] as string | undefined,
      authorization: request.headers.authorization,
      body: JSON.parse(raw),
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: { status: confirmed ? "executed" : "pending", phase: "BEFORE_OPEN" } }));
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const dry = await run([...target, "--api", origin, "--dry-run"], session);
  assert.equal(dry.code, 0);
  assert.equal(JSON.parse(dry.stdout).dry_run, true);
  assert.equal(dry.stdout.includes(tenant), false);
  assert.equal(dry.stdout.includes(reason), false);
  assert.deepEqual(calls, []);

  for (const invalid of ["", "global", "*", "a".repeat(36)]) {
    const rejected = await run([...target.slice(0, 1), invalid, ...target.slice(2), "--api", origin, "--execute"], session);
    assert.notEqual(rejected.code, 0);
  }
  assert.notEqual((await run([...target, "--api", origin, "--execute"])).code, 0);
  assert.deepEqual(calls, []);

  const applied = await run([...target, "--api", origin, "--execute"], session);
  assert.equal(applied.code, 0);
  assert.equal(JSON.parse(applied.stdout).dry_run, false);
  assert.equal((applied.stdout + applied.stderr).includes(session), false);
  assert.deepEqual(calls, [{
    path: `/api/v1/legacy-import/batches/${batch}/rollback/${rollback}/execute-before-open`,
    method: "POST",
    organization: tenant,
    authorization: `Bearer ${session}`,
    body: {
      reasonCode: "legacy_rollback_executed", reasonNote: reason,
      clientActionId: `${rollback}:execute:PREOPEN_EXECUTED`,
    },
  }]);

  confirmed = false;
  const unconfirmed = await run([...target, "--api", origin, "--execute"], session);
  assert.equal(unconfirmed.code, 1);
  assert.equal(unconfirmed.stdout, "");
});

test("F2 operador obtém o pacote por GET, sem executar a volta", async (t) => {
  const calls: string[] = [];
  let packet: object | null = { version: "legacy_rollback_reentry@1", integritySha256: "a".repeat(64), facts: [] };
  const server = createServer((request, response) => {
    calls.push(`${request.method} ${request.url}`);
    assert.equal(request.headers.authorization, `Bearer ${session}`);
    assert.equal(request.headers["x-screen-organization"], tenant);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: { reentryPackage: packet } }));
  });
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const args = [...target.slice(0, 6), "--package", "--api", origin];
  const exported = await run(args, session);
  assert.equal(exported.code, 0, exported.stderr);
  assert.deepEqual(JSON.parse(exported.stdout), packet);
  assert.deepEqual(calls, [`GET /api/v1/legacy-import/batches/${batch}/rollback/${rollback}`]);
  assert.equal((exported.stdout + exported.stderr).includes(session), false);
  assert.notEqual((await run([...args, "--execute"], session)).code, 0);
  assert.equal(calls.length, 1);
  const dry = await run([...args, "--dry-run"], session);
  assert.equal(dry.code, 0);
  assert.equal(JSON.parse(dry.stdout).dry_run, true);
  assert.equal(calls.length, 1);
  packet = null;
  const missing = await run(args, session);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /captura/);
});
