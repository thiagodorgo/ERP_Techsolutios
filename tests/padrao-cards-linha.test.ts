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

test("B-PADRAO-TRAVA-a: a grade canônica tem teto de 280 px a partir de 924 px", () => {
  const css = ler("frontend/src/styles/app.css");
  const start = css.indexOf("/* B-PADRAO-TRAVA-a:");
  assert.notEqual(start, -1, "bloco da grade de indicadores");
  const end = css.indexOf("\n}", start);
  assert.ok(end > start, "fim da regra de 924 px");
  const grade = css.slice(start, end);

  assert.match(grade, /@media \(min-width: 924px\) \{/);
  assert.match(grade, /--pat-kpi-max:\s*280px;/);
  assert.match(grade, /--pat-kpi-gap:\s*12px;/);
  assert.match(grade, /gap:\s*var\(--pat-kpi-gap\);/);
  assert.ok(grade.includes("max-width: calc(var(--pat-kpi-cols) * var(--pat-kpi-max) + (var(--pat-kpi-cols) - 1) * var(--pat-kpi-gap));"));

  for (const columns of [2, 3, 4, 5, 6]) {
    const selector = `.pat-kpi-row--${columns} {`;
    const declarations = `--pat-kpi-cols: ${columns}; grid-template-columns: repeat(${columns}, minmax(0, 1fr));`;
    assert.ok(grade.includes(`${selector} ${declarations}`), `regra de ${columns} colunas`);
  }
  assert.match(grade, /@media \(max-width: 1180px\) \{\s*\.pat-kpi-row--5, \.pat-kpi-row--6 \{ --pat-kpi-cols: 3; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
});

test("G3 Pátios usa a grade automática da biblioteca", () => {
  const base = "frontend/src/modules/patios/yards/components/aparencias";
  for (const name of ["PatiosViewB"]) {
    const source = ler(`${base}/${name}.tsx`);
    assert.match(source, /className="pat-kpi-row pat-kpi-row--auto" aria-live="polite"/, name);
  }
  const css = ler("frontend/src/styles/app.css");
  assert.match(css, /\.pat-kpi-row--auto \{ grid-template-columns: repeat\(auto-fill, minmax\(170px, 1fr\)\); max-width: none; \}/);
  assert.match(css, /\.pat-kpi-row--auto > \* \{ width: 100%; max-width: var\(--pat-kpi-max\); \}/);
});

test("G3/G4 Duplicadas e Auditoria usam o modificador canônico de quatro cartões", () => {
  const fields = [
    ["registry/parties/pages/DuplicadasPage.tsx", /className="pat-kpi-row pat-kpi-row--4" data-kpi-duplicadas/],
    ["audit/pages/AuditTenantPage.tsx", /className="pat-kpi-row pat-kpi-row--4" aria-live="polite"/],
  ] as const;
  for (const [file, marker] of fields) {
    assert.ok(marker.test(ler(`frontend/src/modules/${file}`)), file);
  }
});

test("G5 a grade de Usuários atualiza o teto quando passa de seis para três colunas", () => {
  const css = ler("frontend/src/styles/app.css");
  assert.match(css, /\.users-appearance \.pat-kpi-row--6 \{ --pat-kpi-cols: 3; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
});

test("captura das ondas: sessão sintética fornece o contrato de telas do menu atual", async () => {
  const runner = await import("../scripts/padrao-cards-medir.mjs");
  assert.equal(typeof runner.menuParaCaptura, "function", "sem metadata atual a captura para em acesso não autorizado");
  const menu = await runner.menuParaCaptura();
  for (const route of ["/cadastros/clientes", "/cadastros/fornecedores", "/cadastros/tags", "/cadastros/cidades", "/cadastros/pontos-interesse", "/relatorios/financeiro"]) {
    const item = menu.data.find((entry: { path: string }) => entry.path === route);
    assert.ok(item, route);
    assert.ok(menu.metadata.governedPaths.includes(route), route);
    assert.ok(menu.metadata.allowedScreenPermissions.includes("screen:" + item.id), route);
    assert.ok(menu.metadata.screenRoutes.some((screen: { id: string; paths: string[] }) => screen.id === item.id && screen.paths.includes(route)), route);
  }
  assert.equal(menu.data.some((item: { platformOnly?: boolean; group: string }) => item.platformOnly || item.group === "platform"), false, "sessão de organização mantém o menu do ERP");
});

test("captura de Clientes: resumo do servidor e paginação usam o mesmo recorte sintético", async () => {
  const runner = await import("../scripts/padrao-cards-medir.mjs");
  assert.equal(typeof runner.montarApi, "function");
  const api = runner.montarApi();
  const response = api("clientes", "/customers", new URLSearchParams("summary=true&limit=1&offset=0"));
  assert.equal(response.data.items.length, 1);
  assert.equal(response.data.pagination.total, 3);
  assert.equal(response.data.summary.active, 2);
  assert.equal(response.data.summary.inactive, 1);
  assert.equal(response.data.summary.noDocument, 1);
  assert.equal(response.data.summary.noPhone, 1);
  assert.equal(response.data.summary.locations.reduce((sum: number, location: { count: number }) => sum + location.count, 0), 3);
  const inactive = api("clientes", "/customers", new URLSearchParams("summary=true&is_active=false"));
  assert.equal(inactive.data.items[0].id, "c-2");
  assert.equal(inactive.data.summary.active, 0);
  assert.equal(inactive.data.summary.inactive, 1);
});
