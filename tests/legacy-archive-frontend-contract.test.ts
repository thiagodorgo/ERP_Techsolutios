import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("frontend do arquivo legado expoe telas, guardas e servicos com contrato de leitura", async () => {
  const [app, page, holds, holdsTable, service, nav] = await Promise.all([
    readFile("frontend/src/App.tsx", "utf8"),
    readFile("frontend/src/modules/legacy-archive/pages/LegacyArchivePage.tsx", "utf8"),
    readFile("frontend/src/modules/legacy-archive/pages/LegacyHoldsPage.tsx", "utf8"),
    readFile("frontend/src/modules/legacy-archive/components/LegacyHoldsTable.tsx", "utf8"),
    readFile("frontend/src/modules/legacy-archive/legacy-archive.service.ts", "utf8"),
    readFile("src/modules/navigation/navigation.registry.ts", "utf8"),
  ]);

  // B-LEG-M14-08 (aceite 3): sem a chave de TELA a rota mostra "acesso não permitido", não redirect vazio.
  assert.match(app, /legacy_archive:read_yard/);
  assert.match(app, /legacy_archive:read_access_log/);
  assert.match(app, /legacy_archive:read_media/);
  assert.match(app, /legacy_import:read_holds/);
  assert.match(app, /<LegacyArchivePage/);
  assert.match(app, /<LegacyHoldsPage/);

  // A página do arquivo carrega o detalhe sem fabricar registro e mantém o rótulo permanente de arquivo antigo.
  assert.match(page, /Acervo do sistema velho/);
  assert.match(page, /Acesso não permitido/);
  assert.match(page, /LegacyArchiveDetail/);
  assert.match(page, /Nenhum registro neste recorte/);
  assert.match(page, /loading/);
  assert.match(page, /empty|EmptyState/); // estado vazio obrigatório (§7)

  // A área de espera só decide para quem tem a chave, com motivo obrigatório e chave opaca.
  assert.match(holds, /legacy_import:hold_resolve/);
  assert.match(holds, /resolutionNote/);
  assert.match(holdsTable, /header: "Origem", width: "15%", render: \(issue\) => legacyHoldSourceLabel\(issue\.sourceTable\)/);
  assert.match(holdsTable, /legacyHoldIssueLabel\(issue\.issueCode\)/);
  assert.match(holdsTable, /<DetailProp label="Registro">\{completion\?\.label \?\? legacyHoldSourceLabel\(issue\.sourceTable\)\}<\/DetailProp>/);
  assert.doesNotMatch(holdsTable, /sourceKeyRef/);
  assert.match(holds, /<LegacyHoldsTable/);
  assert.match(holdsTable, /renderDetail=/); // a decisão vive no detalhe aberto embaixo da linha
  assert.match(holds, /Nenhuma pendência/);

  // Serviços consomem os endpoints reais; o cliente nunca carrega caminho/segredo/binary.
  assert.match(service, /\/legacy-archive\/records/);
  assert.match(service, /\/legacy-import\/issues/);
  assert.match(service, /\/legacy-import\/issues\/\$\{encodeURIComponent\(issueId\)\}\/resolve/);
  for (const unsafe of ["storage_key", "local_path", "file_data", "base64"]) {
    assert.equal(service.includes(unsafe), false);
    assert.equal(page.includes(unsafe), false);
    assert.equal(holds.includes(unsafe), false);
    assert.equal(holdsTable.includes(unsafe), false);
  }

  // O registro de navegação liga a chave de tela ao item (módulo + tela; backend continua autoridade).
  assert.match(nav, /"tenant\.legacyArchive"/);
  assert.match(nav, /"legacy_archive:read_yard"/);
  assert.match(nav, /"tenant\.legacyHolds"/);
  assert.match(nav, /"legacy_import:read_holds"/);
  assert.match(nav, /GET \/api\/v1\/legacy-archive\/records/);
  assert.match(nav, /GET \/api\/v1\/legacy-import\/issues/);
});
