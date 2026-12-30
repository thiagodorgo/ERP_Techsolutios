import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("B-LEG-M12-07b liga a tela, o menu e a permissão própria", async () => {
  const [app, menu, nav, page] = await Promise.all([
    read("frontend/src/App.tsx"),
    read("frontend/src/layouts/appSidebarNav.ts"),
    read("frontend/src/navigation/tenantNavigation.ts"),
    read("frontend/src/modules/registry/financial-institutions/pages/FinancialInstitutionsPage.tsx"),
  ]);
  assert.match(app, /path="\/cadastros\/financeiras"/);
  assert.match(app, /PermissionGuard permissions=\{\["financial_institutions:read"\]\}/);
  assert.match(app, /PermissionGuard permissions=\{\["screen:registry\.financialInstitutions"\]\}/);
  assert.match(menu, /Financeiras.*\/cadastros\/financeiras/);
  assert.match(nav, /tenant-registry-financial-institutions/);
  assert.match(await read("src/modules/navigation/navigation.registry.ts"), /screen:registry\.financialInstitutions/);
  assert.match(page, /Acesso não permitido/);
});

test("B-LEG-M12-07b mantém os 11 itens aprovados na tela e no dossiê", async () => {
  const [page, modal, dossier, processes] = await Promise.all([
    read("frontend/src/modules/registry/financial-institutions/pages/FinancialInstitutionsPage.tsx"),
    read("frontend/src/modules/registry/financial-institutions/components/FinancialInstitutionFormModal.tsx"),
    read("frontend/src/modules/patios/processes/components/ProcessFinancialInstitutionCard.tsx"),
    read("frontend/src/modules/patios/processes/pages/ProcessosPage.tsx"),
  ]);
  for (const marker of ["Com outros nomes", "Comuns a todas", "Veículos financiados em pátio", "Também conhecida como", "onUseExisting", "Todas", "Ativas", "Inativas", "Editar", "Inativar"]) assert.match(page, new RegExp(marker));
  for (const marker of ["Possui financiamento", "Incluir financeira", "Sem permissão para incluir", "Onde a financeira aparece", "Notificação ao proprietário", "Leilão", "Na lista de Processos", "Buscar financeira", "financiado=sim"]) assert.match(dossier, new RegExp(marker));
  // O aviso de nome parecido mora na janela de cadastro, que a página abre.
  for (const marker of ["Parecidas com o que você digitou", "Usar a existente"]) assert.match(modal, new RegExp(marker));
  assert.match(processes, /label="Financiados"/);
});

test("B-LEG-M12-07b usa somente tokens para cores novas", async () => {
  const files = await Promise.all([
    read("frontend/src/modules/registry/financial-institutions/pages/FinancialInstitutionsPage.tsx"),
    read("frontend/src/modules/patios/processes/components/ProcessFinancialInstitutionCard.tsx"),
  ]);
  assert.doesNotMatch(files.join("\n"), /#[0-9a-f]{3,8}\b/i);
});
