import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

// B-LEG-M10-08 08a · T-A06 — guarda de superfície: as telas do registro de paridade que o
// canal decidido mandou para a web/portal apontam superfícies e provas que EXISTEM no
// repositório, e nenhuma tela saída do app volta para o app. Não substitui os testes de
// produto dos blocos donos (01..07); valida o registro docs/migracao-legado/m10.
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const registryPath = `${repoRoot}docs/migracao-legado/m10/paridade-app-campo.csv`;

interface Row {
  kind: string;
  item_id: string;
  channel: string;
  erp_surface: string;
  evidence_test_file: string;
  evidence_test_name: string;
  status: string;
}

function loadRows(): Row[] {
  const lines = readFileSync(registryPath, "utf8").trimEnd().split(/\r?\n/);
  lines.shift(); // cabeçalho
  return lines.map((line) => {
    const c = line.split(";");
    return {
      kind: c[0],
      item_id: c[1],
      channel: c[3],
      erp_surface: c[5],
      evidence_test_file: c[6],
      evidence_test_name: c[7],
      status: c[9],
    };
  });
}

// Telas que SAÍRAM do app na virada (regra vigente: escritório usa a web; autoridade usa o
// portal/app de campo; foto de saída na web responsiva).
const REMOVIDAS_DO_APP = new Set([
  "SCREEN:app-campo-031",
  "SCREEN:app-campo-040",
  "SCREEN:app-campo-041",
  "SCREEN:app-campo-042",
  "SCREEN:app-campo-045",
]);

test("M10-08 08a web: as superfícies web e portal do registro existem", () => {
  const rows = loadRows();
  assert.equal(rows.length, 96);
  const webPortal = rows.filter((r) => r.channel === "web" || r.channel === "portal");
  assert.ok(webPortal.length >= 48, `esperado ≥48 linhas web/portal, vieram ${webPortal.length}`);
  for (const row of webPortal) {
    const chave = `${row.kind}:${row.item_id}`;
    assert.ok(row.erp_surface.length > 0, `${chave}: linha web/portal sem superfície`);
    if (row.status !== "covered") continue;
    assert.ok(row.evidence_test_file.length > 0, `${chave}: covered sem arquivo de prova`);
    const source = readFileSync(`${repoRoot}${row.evidence_test_file}`, "utf8");
    assert.equal(source.includes(row.evidence_test_name), true, `${chave}: título não literal em ${row.evidence_test_file}`);
  }
  // Nenhuma tela saída do app tem canal app no registro.
  for (const row of rows) {
    if (REMOVIDAS_DO_APP.has(`${row.kind}:${row.item_id}`)) {
      assert.notEqual(row.channel, "app", `${row.kind}:${row.item_id}: tela removida do app com canal app`);
    }
  }
  // A superfície de login web existe no roteador entregue (sidebar/rotas de produção).
  const app = readFileSync(`${repoRoot}frontend/src/App.tsx`, "utf8");
  assert.equal(app.includes('path="/login"'), true, "App.tsx sem a rota /login");
});
