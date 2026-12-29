import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOWS = path.join(ROOT, ".github", "workflows");

type ImageLine = { line: number; image: string };
type Violation = ImageLine & { reason: string };

// Exceções nomeadas. Só estes repositórios não possuem imagem oficial em docker/library.
const ALLOWED_IMAGES_WITHOUT_ECR_MIRROR: Readonly<Record<string, string>> = {
  "clamav/clamav": "ClamAV não publica imagem oficial no ECR Public",
  "traccar/traccar": "Traccar não publica imagem oficial no ECR Public",
};
// Imagem construída pelo próprio compose; não é uma imagem remota a espelhar.
const LOCAL_BUILT_IMAGE = "${API_IMAGE:-erp-techsolutions-api:local}";

function repositoryFiles(): { compose: string[]; dockerfiles: string[] } {
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
  })
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  return {
    compose: files.filter((file) => /(?:^|\/)docker-compose[^/]*\.yml$/.test(file)).sort(),
    dockerfiles: files.filter((file) => /(?:^|\/)Dockerfile[^/]*$/.test(file)).sort(),
  };
}

function splitImage(image: string): { registry: string | null; repository: string } {
  const normalized = image.replace(/^['"]|['"]$/g, "");
  const withoutDigest = normalized.split("@")[0] ?? normalized;
  if (!withoutDigest.includes("/")) {
    return {
      registry: null,
      repository: withoutDigest.includes(":")
        ? withoutDigest.split(":", 1)[0] ?? withoutDigest
        : withoutDigest,
    };
  }
  const parts = withoutDigest.split("/");
  const first = parts[0] ?? "";
  let registry: string | null = null;
  if (first === "localhost" || first.includes(".") || first.includes(":")) {
    registry = first;
    parts.shift();
  }
  const last = parts[parts.length - 1] ?? "";
  if (last.includes(":")) {
    parts[parts.length - 1] = last.split(":", 1)[0] ?? "";
  }
  return { registry, repository: parts.join("/") };
}

function violationFor(image: string): string | null {
  if (image === LOCAL_BUILT_IMAGE) return null;
  const { registry, repository } = splitImage(image);
  if (registry === "public.ecr.aws" && repository.startsWith("docker/library/")) return null;
  if (registry === null && Object.hasOwn(ALLOWED_IMAGES_WITHOUT_ECR_MIRROR, repository)) return null;
  return registry === "docker.io" || registry === "registry-1.docker.io"
    ? "Docker Hub"
    : "fora do ECR Public sem exceção nomeada";
}

function serviceImages(source: string): ImageLine[] {
  const images: ImageLine[] = [];
  const lines = source.split(/\r?\n/);
  let servicesIndent: number | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = line.length - line.trimStart().length;
    if (/^services:\s*(?:#.*)?$/.test(trimmed)) {
      servicesIndent = indent;
      continue;
    }

    if (servicesIndent === null) continue;
    if (indent <= servicesIndent) {
      servicesIndent = null;
      continue;
    }

    const image = trimmed.match(/^image:\s*([^#\s]+)(?:\s+#.*)?$/)?.[1];
    if (image) images.push({ line: index + 1, image });
  }

  return images;
}

// `FROM ${NOME}` vale pelo padrão do ARG global (antes do primeiro FROM). ARG sem padrão fica cru e a trava recusa.
function dockerfileBaseImages(source: string): ImageLine[] {
  const images: ImageLine[] = [];
  const lines = source.split(/\r?\n/);
  const defaults = new Map<string, string>();

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    const arg = images.length === 0 ? trimmed.match(/^arg\s+(\w+)=(\S+)$/i) : null;
    if (arg) defaults.set(arg[1]!, arg[2]!);
    if (!/^from\s+/i.test(trimmed)) continue;
    const written = trimmed.match(/^from\s+(?:--platform\S+\s+)?(\S+)/i)?.[1];
    const image = written?.replace(/^\$\{(\w+)\}$/, (raw, name: string) => defaults.get(name) ?? raw);
    if (image) images.push({ line: index + 1, image });
  }

  return images;
}

function violationsIn(
  source: string,
  kind: "workflow" | "compose" | "dockerfile",
): Violation[] {
  const lines = kind === "dockerfile" ? dockerfileBaseImages(source) : serviceImages(source);
  const violations: Violation[] = [];
  for (const { line, image } of lines) {
    const reason = violationFor(image);
    if (reason) violations.push({ line, image, reason });
  }
  return violations;
}

test("exceções sem espelho ECR são nomeadas e justificadas", () => {
  assert.deepEqual(Object.keys(ALLOWED_IMAGES_WITHOUT_ECR_MIRROR).sort(), ["clamav/clamav", "traccar/traccar"]);
  for (const reason of Object.values(ALLOWED_IMAGES_WITHOUT_ECR_MIRROR)) assert.ok(reason.length > 20);
});

test("recusa imagem sem registro", () => {
  assert.equal(violationFor("postgres:16"), "fora do ECR Public sem exceção nomeada");
});

test("recusa docker.io", () => {
  assert.equal(violationFor("docker.io/library/redis:7"), "Docker Hub");
});

test("recusa registry-1.docker.io", () => {
  assert.equal(violationFor("registry-1.docker.io/library/redis:7"), "Docker Hub");
});

test("aceita ECR Public", () => {
  assert.equal(violationFor("public.ecr.aws/docker/library/node:20-bookworm-slim"), null);
});

test("aceita a exceção clamav/clamav com tag e digest", () => {
  assert.equal(
    violationFor(
      "clamav/clamav:1.4.7@sha256:ac15046e610610347c459afabea6683a52cd041c7a10adf5f050ebb05525d62d",
    ),
    null,
  );
});

test("flagra imagem sem registro em bloco services de compose", () => {
  const source = ["services:", "  db:", "    image: postgres:16"].join("\n");
  assert.deepEqual(violationsIn(source, "compose"), [
    { line: 3, image: "postgres:16", reason: "fora do ECR Public sem exceção nomeada" },
  ]);
});

test("flagra FROM sem registro em Dockerfile", () => {
  const source = "FROM postgres:16\n";
  assert.deepEqual(violationsIn(source, "dockerfile"), [
    { line: 1, image: "postgres:16", reason: "fora do ECR Public sem exceção nomeada" },
  ]);
});

test("FROM com ARG vale pelo padrão do ARG, e ARG sem padrão é recusado", () => {
  const from = "FROM ${NODE_BASE_IMAGE} AS builder";
  assert.deepEqual(violationsIn(`ARG NODE_BASE_IMAGE=public.ecr.aws/docker/library/node:20\n${from}`, "dockerfile"), []);
  assert.equal(violationsIn(`ARG NODE_BASE_IMAGE=docker.io/library/node:20\n${from}`, "dockerfile")[0]?.reason, "Docker Hub");
  assert.equal(violationsIn(`ARG NODE_BASE_IMAGE\n${from}`, "dockerfile").length, 1);
});

test("toda imagem do repositório usa ECR ou exceção nomeada (workflows, compose e Dockerfile)", () => {
  const violations: string[] = [];
  const { compose, dockerfiles } = repositoryFiles();

  for (const file of compose) {
    for (const v of violationsIn(readFileSync(path.join(ROOT, file), "utf8"), "compose")) {
      violations.push(`${file}:${v.line}: ${v.image} (${v.reason})`);
    }
  }

  for (const file of dockerfiles) {
    for (const v of violationsIn(readFileSync(path.join(ROOT, file), "utf8"), "dockerfile")) {
      violations.push(`${file}:${v.line}: ${v.image} (${v.reason})`);
    }
  }

  const workflowFiles = readdirSync(WORKFLOWS)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
  for (const file of workflowFiles) {
    for (const v of violationsIn(readFileSync(path.join(WORKFLOWS, file), "utf8"), "workflow")) {
      violations.push(`.github/workflows/${file}:${v.line}: ${v.image} (${v.reason})`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `imagem fora da política ECR:\n${violations.join("\n")}`,
  );
});
