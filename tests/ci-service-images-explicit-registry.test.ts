import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOWS = path.join(ROOT, ".github", "workflows");

type ImageLine = { line: number; image: string };
type Violation = ImageLine & { reason: string };

// Escopo deliberado (D-DONO-1612-CI-IMAGENS-ECR-PUBLIC / PR #927): o guard cobre os arquivos que o
// CI resolve e que estão em ECR Public, mais a exceção única do ClamAV. Fora do escopo, com motivo:
//   - docker-compose.prod.yml  -> produção ficou intocada no #927; as imagens sem registro são
//     sobrescritas pelo overlay docker-compose.ci.yml no CI (SMOKE_COMPOSE_EXTRA_FILE). Não migrar
//     produção aqui.
//   - docker-compose.traccar.yml -> não é usado por nenhum job do CI e traccar/traccar não tem
//     espelho oficial no ECR Public; está fora da política de imagem de CI.
//   - docker-compose.clamav.yml  -> contém apenas clamav/clamav, que já é a exceção única nomeada.
const COMPOSE_FILES = ["docker-compose.yml", "docker-compose.ci.yml"] as const;
const DOCKERFILES = ["Dockerfile"] as const;

// Exceção ÚNICA e NOMEADA (mandato fix-guard-ecr-dsp-2100): a imagem do ClamAV.
// Motivo: ClamAV não publica imagem oficial no ECR Public; `clamav/clamav` é o único antivírus
// autorizado e permanece no Docker Hub enquanto não existir espelho ECR oficial. O teste abaixo
// falha se aparecer OUTRA exceção sem decisão de dono.
const ALLOWED_IMAGES_WITHOUT_ECR_MIRROR = ["clamav/clamav"] as const;

const DOCKER_HUB_REGISTRIES = new Set(["docker.io", "registry-1.docker.io"]);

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
  const { registry, repository } = splitImage(image);
  if (registry !== null && DOCKER_HUB_REGISTRIES.has(registry)) {
    return "Docker Hub";
  }
  if (registry === null && !ALLOWED_IMAGES_WITHOUT_ECR_MIRROR.includes(repository)) {
    return "sem registro explícito";
  }
  return null;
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

function dockerfileBaseImages(source: string): ImageLine[] {
  const images: ImageLine[] = [];
  const lines = source.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (!/^from\s+/i.test(trimmed)) continue;
    const image = trimmed.match(/^from\s+(?:--platform\S+\s+)?(\S+)/i)?.[1];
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

test("exceção sem ECR é única: apenas clamav/clamav", () => {
  assert.deepEqual(
    [...ALLOWED_IMAGES_WITHOUT_ECR_MIRROR],
    ["clamav/clamav"],
    "apareceu outra exceção sem decisão de dono — o guard deve manter uma única exceção nomeada",
  );
});

test("recusa imagem sem registro", () => {
  assert.equal(violationFor("postgres:16"), "sem registro explícito");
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

test("aceita a exceção única clamav/clamav com tag e digest", () => {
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
    { line: 3, image: "postgres:16", reason: "sem registro explícito" },
  ]);
});

test("flagra FROM sem registro em Dockerfile", () => {
  const source = "FROM postgres:16\n";
  assert.deepEqual(violationsIn(source, "dockerfile"), [
    { line: 1, image: "postgres:16", reason: "sem registro explícito" },
  ]);
});

test("toda imagem de CI usa registro ECR (workflows, compose e Dockerfile)", () => {
  const violations: string[] = [];

  for (const file of COMPOSE_FILES) {
    for (const v of violationsIn(readFileSync(path.join(ROOT, file), "utf8"), "compose")) {
      violations.push(`${file}:${v.line}: ${v.image} (${v.reason})`);
    }
  }

  for (const file of DOCKERFILES) {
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
