import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const files = [
  "docs/migracao-legado/lgpd-retencao.md",
  "docs/migracao-legado/segredos-do-legado.md",
  "scripts/legacy-import/vault-check.mjs",
  "src/modules/legacy-archive/retention.service.ts",
];

test("B-LEG-M14-12: artefatos do bloco não carregam segredo nem caminho pessoal", () => {
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
  const namedWindowsHome = new RegExp(["C:", String.raw`\\`, "Users", String.raw`\\[^\\\s]+`].join(""), "i");
  assert.doesNotMatch(source, /\bAKIA[0-9A-Z]{16}\b/);
  assert.doesNotMatch(source, /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/);
  assert.doesNotMatch(source, namedWindowsHome);
  assert.doesNotMatch(source, /(?:access|secret)[_-]?key\s*[:=]\s*["'][^"']{8,}["']/i);
});
