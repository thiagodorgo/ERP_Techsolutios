import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// -----------------------------------------------------------------------------------------------
// B-TRC-LIGA-TESTE — guardas de finitude (CA-06) e de fronteira local×produção (CA-07).
// Só LEEM fonte, runbook e workflow: não sobem contêiner e não dependem de Docker nem de Postgres. A
// prova real (viatura no `latest`, login/SSE, projeto sem recurso residual) continua sendo o demo
// vertical, executado no job `docker` da CI e localmente com `node scripts/traccar-dev-demo.mjs`.
// -----------------------------------------------------------------------------------------------

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEMO_SCRIPT = path.join(ROOT, "scripts", "traccar-dev-demo.mjs");
const WORKFLOW = path.join(ROOT, ".github", "workflows", "ci.yml");
const RUNBOOK = path.join(ROOT, "docs", "deployment.md");

test("traccar liga: teardown de saída permanece instalado e o demo do CI é finito", () => {
  const demo = readFileSync(DEMO_SCRIPT, "utf8");
  // M-06 — sem este handler o demo derrubado no meio deixa contêiner/rede/volume vivos.
  assert.match(demo, /process\.on\("exit",\s*teardown\);/);

  // CA-06 — o job `docker` chama o demo UMA vez, como comando finito (pasteurizado por `timeout`),
  // nunca como watch/loop. O `VERDE` e o teardown são do próprio demo; aqui só se guarda a chamada finita.
  const workflow = readFileSync(WORKFLOW, "utf8");
  assert.match(workflow, /\btimeout\s+\d+\s+node\s+scripts\/traccar-dev-demo\.mjs\b/);
});

test("traccar liga: runbook separa demo local de produção e exige os três OKs", () => {
  const runbook = readFileSync(RUNBOOK, "utf8").replace(/\s+/g, " ");

  // M-07 — a proibição inteira de servidor público do Traccar, em qualquer ambiente.
  assert.ok(
    runbook.includes("Nunca usar os servidores públicos de demonstração do Traccar, em ambiente nenhum."),
    "o runbook proíbe os servidores públicos de demonstração do Traccar",
  );

  // CA-07 — separação explícita entre o demo local e a produção/staging.
  assert.ok(runbook.includes("Produção e staging do Traccar NÃO estão ligados aqui"));

  // CA-07 — os três OKs do dono sem os quais nenhum recurso AWS é autorizado.
  assert.ok(runbook.includes("recurso AWS pago"));
  assert.ok(runbook.includes("rastreador físico"));
  assert.ok(runbook.includes("abertura de porta de protocolo"));

  // A chamada finita do demo pelo workflow também fica registrada no runbook×workflow (mesmo contrato do CA-06).
  const workflow = readFileSync(WORKFLOW, "utf8");
  assert.match(workflow, /\bnode\s+scripts\/traccar-dev-demo\.mjs\b/);
});