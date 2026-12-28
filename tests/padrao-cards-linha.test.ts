import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// B-PADRAO-ONDAS-WEB 1A — guarda dos cinco cadastros que já estão no padrão (sem banco, só leitura de fonte):
// cada cartão é o da biblioteca e filtra (`pressed` + `onClick`), a linha abre o detalhe logo abaixo (nunca em janela)
// e a rota continua no roteiro que mede as quatro janelas.
const TELAS = [
  ["/cadastros/clientes", "frontend/src/modules/registry/customers/pages/ClientesPage.tsx", 4],
  ["/cadastros/fornecedores", "frontend/src/modules/registry/suppliers/pages/FornecedoresPage.tsx", 4],
  ["/cadastros/tags", "frontend/src/modules/registry/tags/pages/TagsPage.tsx", 4],
  ["/cadastros/cidades", "frontend/src/modules/registry/cities/pages/CitiesPage.tsx", 3],
  ["/cadastros/pontos-interesse", "frontend/src/modules/registry/pois/pages/PontosInteressePage.tsx", 4],
] as const;

const ler = (arquivo: string) => readFileSync(new URL(`../${arquivo}`, import.meta.url), "utf8");

for (const [rota, arquivo, cartoes] of TELAS) {
  test(`padrão 1A: ${rota} — ${cartoes} cartões que filtram e linha que abre o detalhe abaixo`, () => {
    const fonte = ler(arquivo);
    const usos = fonte.split("\n").filter((linha) => linha.includes("<KpiStatCard"));
    assert.equal(usos.length, cartoes, "quantidade de cartões");
    for (const uso of usos) {
      assert.match(uso, /\spressed=\{/, "cartão sem estado marcado");
      assert.match(uso, /\sonClick=\{/, "cartão que não filtra");
    }
    assert.match(fonte, /className="pat-kpi-row\b/);
    assert.doesNotMatch(fonte, /ClickableKpiCard/);
    assert.match(fonte, /\sexpandedKey=\{expandedId\}/);
    assert.match(fonte, /\srenderDetail=\{/);
    // A linha só liga e desliga o detalhe: nunca abre janela.
    for (const linha of fonte.split("\n").filter((texto) => texto.includes("onRowClick="))) {
      assert.match(linha, /setExpandedId\(/);
    }
  });

  test(`padrão 1A: ${rota} está no roteiro das quatro janelas`, () => {
    assert.match(ler("scripts/padrao-cards-medir.mjs"), new RegExp(`"${rota}"`));
  });
}
