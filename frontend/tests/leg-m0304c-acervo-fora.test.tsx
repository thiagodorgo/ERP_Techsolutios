// B-LEG-M03-04c — T-15a: a liberação não abre caminho para o acervo financeiro do sistema antigo (CA-10).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const RELEASE = fileURLToPath(new URL("../src/modules/patios/release", import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });

test("T-15a nenhum arquivo da liberacao aponta para o acervo do sistema antigo", () => {
  const all = files(RELEASE);
  assert.ok(all.length >= 20, "a varredura leu o módulo inteiro");
  const pointing = all.filter((path) => /\/legacy-archive|LEGACY_FINANCIAL_SOURCES|legacy_archive:/.test(readFileSync(path, "utf8")));
  assert.deepEqual(pointing, []);
});
