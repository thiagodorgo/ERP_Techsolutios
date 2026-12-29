import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const folder = new URL("../docs/migracao-legado/m10/", import.meta.url);
function readDocument(name: string) {
  return readFileSync(new URL(name, folder), "utf8");
}

function assertStepBefore(steps: string[], before: string, after: string) {
  const first = steps.indexOf(before);
  const second = steps.indexOf(after);
  assert.ok(first >= 0 && second >= 0 && first < second, `${before} deve vir antes de ${after}`);
}

test("M10-08 08d T-D04: roteiro exige UTC, dois ensaios, freeze, reconciliação, rollback e go/no-go", () => {
  const runbook = readDocument("roteiro-ensaio-app.md");
  const decision = readDocument("go-no-go-app.md");
  const steps = [...runbook.matchAll(/^\| \d+ \| `([^\x60]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(steps, ["freeze", "load", "reconcile", "rollback-drill", "go-no-go"]);
  assertStepBefore(steps, "rollback-drill", "go-no-go");

  const documentedDrills = ["ensaio técnico", "de aceite"].filter((name) => runbook.includes(name)).length;
  assert.equal(documentedDrills, 2);
  assert.match(runbook, /bancos descartáveis independentes, horários em UTC/);
  assert.match(runbook, /somente dados sintéticos/);
  assert.match(runbook, /mesmo conteúdo reconciliado|hash do conteúdo reconciliado/);

  assert.match(decision, /^\| M14-10 \|/m);
  assert.match(decision, /^\| M14-11 \|/m);
  assert.match(decision, /ata de aprovação da junta e ordem expressa do dono/i);
  assert.match(decision, /lote falho, eventos desde T0 e organização fora do alvo/);
});
