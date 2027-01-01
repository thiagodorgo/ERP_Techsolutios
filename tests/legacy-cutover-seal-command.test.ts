import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sealCutoverPackage } from "../src/modules/legacy-import/cutover-package.js";
import { finalDryRun, rehearsalEvidence, sealReceipt } from "./helpers/cutover-package-evidence.js";

const cli = fileURLToPath(new URL("../scripts/legacy-import/cutover.ts", import.meta.url));
const scope = {
  organization_ref: "organization-synthetic", batch_ref: "batch-synthetic",
  snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64), approved_head: "c".repeat(40),
  contract_version: "v1", transformer_version: "v1",
};

// Apenas dados fictícios: o teste exercita a ferramenta, não é recibo operacional.
function input() {
  const evidence = rehearsalEvidence(scope, { technical: "technical-1", acceptance: "acceptance-2" });
  const rollback = (mode: string) => {
    const body = {
      ...scope, mode, status: "passed", started_at: "2027-01-02T03:00:00.000Z", finished_at: "2027-01-02T03:02:00.000Z",
      source_frozen: true, other_organizations_unchanged: true, captured_new_events: "0", replayed_new_events: "0",
      missing_events: "0", money_duplicates: "0", fiscal_duplicates: "0", business_data_loss: "0",
    };
    return { ...body, integrity_sha256: createHash("sha256").update(JSON.stringify(body)).digest("hex") };
  };
  const receipt = sealReceipt({ ...scope, status: "passed" });
  return {
    identity: scope, acceptance_rehearsal: evidence.acceptance_rehearsal,
    comparison: { ...scope, consistent: true, differences: [] }, restore: evidence.measured_restore,
    rollback_pre_open: rollback("pre_open"), rollback_post_open: rollback("post_open"),
    load: receipt, counts: receipt, approvals: receipt,
    final_manifest: { ...scope, integrity_sha256: scope.manifest_sha256 }, window: { ...scope, window_ms: 5400000 },
    operational_evidence: evidence,
  };
}

async function files(value: unknown) {
  // Preservados para inspeção; o executor escolhe TEMP/TMP da tarefa.
  const folder = await mkdtemp(join(tmpdir(), "d01-m1410-seal-"));
  const source = join(folder, "input.json");
  const destination = join(folder, "package.json");
  await writeFile(source, JSON.stringify(value));
  return { source, destination };
}

function run(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    encoding: "utf8", timeout: 30_000,
    env: { ...process.env, NODE_ENV: "test", CORE_SAAS_PERSISTENCE: "memory", DATABASE_URL: "" },
  });
}

test("T-10D-CLI-01: sela candidato bloqueado sem banco e informa o dry-run ausente", async () => {
  const candidate = input();
  const { source, destination } = await files(candidate);
  const result = run("--seal-package", source, destination);
  assert.equal(result.status, 1, result.stderr);
  const saved = JSON.parse(await readFile(destination, "utf8"));
  assert.deepEqual(saved, sealCutoverPackage(candidate));
  assert.deepEqual(saved.missing_evidence, ["final_dry_run"]);
  assert.deepEqual(JSON.parse(result.stdout), {
    status: "blocked", opening: "blocked", integrity_sha256: saved.integrity_sha256,
    content_sha256: saved.content_sha256, blocker_codes: saved.blocker_codes, missing_evidence: saved.missing_evidence,
  });
  assert.equal(result.stdout.includes(scope.organization_ref), false);
  assert.equal(result.stdout.includes(source), false);
});

test("T-10D-CLI-02: sela pacote final sem autorizar abertura nem sobrescrever o candidato", async () => {
  const candidate = input();
  const final = { ...candidate, operational_evidence: {
    ...candidate.operational_evidence, final_dry_run: finalDryRun(scope, sealCutoverPackage(candidate).content_sha256),
  } };
  const { source, destination } = await files(final);
  const result = run("--seal-package", source, destination);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).opening, "blocked");
  const saved = await readFile(destination, "utf8");
  assert.deepEqual(JSON.parse(saved), sealCutoverPackage(final));
  // A segunda chamada traz conteúdo diferente: uma sobrescrita perderia a prova anterior.
  await writeFile(source, JSON.stringify({ identity: scope }));
  const repeated = run("--seal-package", source, destination);
  assert.equal(repeated.status, 1);
  assert.match(repeated.stderr, /evidence_destination_exists/);
  assert.equal(await readFile(destination, "utf8"), saved);
});

test("T-10D-CLI-03: medições ausentes permanecem bloqueadas e resultado digitado não promove pacote", async () => {
  const { source, destination } = await files({ identity: scope, status: "ready", sealed: true });
  const result = run("--seal-package", source, destination);
  assert.equal(result.status, 1, result.stderr);
  const saved = JSON.parse(await readFile(destination, "utf8"));
  assert.equal(saved.status, "blocked");
  assert.equal(saved.missing_evidence.length, 4);
});

test("T-10D-CLI-04: entrada inválida não cria pacote e erro não publica o conteúdo", async () => {
  for (const value of [null, [], "private-sentinel"]) {
    const { source, destination } = await files(value);
    const result = run("--seal-package", source, destination);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cutover_package_input_invalid/);
    assert.equal(result.stdout, "");
    await assert.rejects(readFile(destination), { code: "ENOENT" });
  }
});

test("T-10D-CLI-05: recusa uso inválido e ambiente de produção antes de ler arquivos", () => {
  for (const args of [["--seal-package"], ["--seal-package", "input.json"], ["--seal-package", "--execute", "out.json"]]) {
    const invalid = run(...args);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, "");
  }
  const production = spawnSync(process.execPath, ["--import", "tsx", cli, "--seal-package", "absent.json", "out.json"], {
    encoding: "utf8", timeout: 30_000,
    // Configuração fictícia completa para alcançar a recusa do comando, sem serviços ligados.
    env: {
      ...process.env, NODE_ENV: "production", CORE_SAAS_PERSISTENCE: "prisma",
      JWT_SECRET: "synthetic-test-jwt-secret-with-32-characters",
      JWT_REFRESH_SECRET: "synthetic-test-refresh-secret-with-32-characters",
      PORTAL_SESSION_SECRET: "synthetic-test-portal-session-secret",
      PORTAL_LOG_SECRET: "synthetic-test-portal-log-secret",
      PORTAL_AUTHORITY_SESSION_SECRET: "synthetic-test-authority-web-secret",
      PORTAL_AUTHORITY_MOBILE_SESSION_SECRET: "synthetic-test-authority-mobile-secret",
      PORTAL_TENANT_ID: "00000000-0000-0000-0000-000000000001",
      CORS_ORIGIN: "https://app.example.invalid", PORTAL_CORS_ORIGIN: "https://portal.example.invalid",
      DATABASE_URL: "postgresql://synthetic:synthetic@database.invalid/synthetic",
      REDIS_URL: "redis://redis.invalid:6379", JOBS_WORKER_ENABLED: "true",
      CHECKLIST_STORAGE_PROVIDER: "s3", CHECKLIST_STORAGE_S3_BUCKET: "synthetic-test-evidence",
      CHECKLIST_STORAGE_S3_REGION: "us-east-1", CHECKLIST_STORAGE_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com",
      EVIDENCE_SCANNER: "unavailable", DATABASE_RUNTIME_ROLE_GUARD: "enforce",
    },
  });
  assert.equal(production.status, 1, production.stderr);
  assert.match(production.stderr, /evidence_production_forbidden/);
  assert.equal(production.stdout, "");
});
