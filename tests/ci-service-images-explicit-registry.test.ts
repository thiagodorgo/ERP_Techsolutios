import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOWS = path.join(ROOT, ".github", "workflows");

type Violation = { line: number; image: string };

function hasExplicitRegistry(image: string): boolean {
  const normalized = image.replace(/^['"]|['"]$/g, "");
  if (!normalized.includes("/")) return false;
  const firstSegment = normalized.split("/", 1)[0] ?? "";
  return firstSegment === "localhost" || firstSegment.includes(".") || firstSegment.includes(":");
}

function implicitServiceImages(source: string): Violation[] {
  const violations: Violation[] = [];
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
    if (image && !hasExplicitRegistry(image)) {
      violations.push({ line: index + 1, image });
    }
  }

  return violations;
}

test("guard reconhece imagem de service sem registro explícito", () => {
  const source = [
    "jobs:",
    "  backend:",
    "    services:",
    "      db:",
    "        image: postgres:16",
    "      cache:",
    "        image: public.ecr.aws/docker/library/redis:7",
  ].join("\n");

  assert.deepEqual(implicitServiceImages(source), [{ line: 5, image: "postgres:16" }]);
});

test("workflows usam registro explícito em toda imagem de service", () => {
  const workflowFiles = readdirSync(WORKFLOWS)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort();
  const violations: string[] = [];

  for (const file of workflowFiles) {
    for (const violation of implicitServiceImages(readFileSync(path.join(WORKFLOWS, file), "utf8"))) {
      violations.push(`${file}:${violation.line}: ${violation.image}`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `service image sem registro explícito:\n${violations.join("\n")}`,
  );
});
