import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const source = new URL("../scripts/legacy-import/load.mjs", import.meta.url);

test("T-13/load: execução direta é proibida e importação não executa carga", () => {
  const dir = mkdtempSync(join(tmpdir(), "legacy carga ação "));
  const entry = join(dir, "load.mjs");
  copyFileSync(source, entry);
  const before = readdirSync(dir);

  const direct = spawnSync(process.execPath, [entry], { cwd: dir, encoding: "utf8" });
  assert.ifError(direct.error);
  assert.notEqual(direct.status, 0);
  assert.match(direct.stderr, /legacy_load_direct_execution_forbidden:use_authenticated_service/);
  assert.equal(direct.stdout, "");
  assert.deepEqual(readdirSync(dir), before);

  const imported = spawnSync(process.execPath, ["--input-type=module", "-e", "const m = await import(process.argv[1]); if (typeof m.loadLegacySnapshot !== 'function') process.exit(2);", pathToFileURL(entry).href], { cwd: dir, encoding: "utf8" });
  assert.ifError(imported.error);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, "");
  assert.equal(imported.stderr, "");
  assert.deepEqual(readdirSync(dir), before);
});
