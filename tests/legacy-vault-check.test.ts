import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

test("B-LEG-M14-12: gate aceita confirmação anterior ao ensaio sem valor secreto", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "legacy-vault-check-"));
  const document = path.join(directory, "confirmation.md");
  writeFileSync(document, "Estado: DESATIVADA\nResponsável: responsável técnico do sistema antigo\nConfirmação em: 2026-12-01\n");
  const output = execFileSync(process.execPath, ["scripts/legacy-import/vault-check.mjs", document], {
    env: { ...process.env, LEGACY_REHEARSAL_1_DATE: "2026-12-02" },
    encoding: "utf8",
  });
  assert.match(output, /confirmation-before-rehearsal=ok/);
});

test("B-LEG-M14-12: gate falha fechado sem confirmação externa", () => {
  assert.throws(() => execFileSync(process.execPath, ["scripts/legacy-import/vault-check.mjs"], {
    env: { ...process.env, LEGACY_REHEARSAL_1_DATE: "2026-12-02" },
    stdio: "pipe",
  }));
});
