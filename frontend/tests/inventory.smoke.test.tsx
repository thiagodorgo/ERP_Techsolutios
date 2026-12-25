import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { createRoot } from "react-dom/client";
import { installMiniDom, serialize } from "./helpers/mini-dom";
import { MemoryRouter } from "react-router-dom";

const dom = installMiniDom();
const browser = { clear: () => dom.storage.clear(), localStorage: dom.win.localStorage };

function seedContext(permissions: readonly string[]) {
  browser.localStorage.setItem(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: "ten-industrial-01",
      tenantName: "Techsolutions Industrial",
      tenantStatus: "active",
      branchId: "fil-sp-01",
      branchName: "Sao Paulo - Campo",
      role: "Gestor Operacional",
      permissions,
      enabledModules: ["dashboard", "work-orders"],
      scope: "branch",
    }),
  );
}

async function renderEstoque(permissions: readonly string[], path = "/inventory"): Promise<string> {
  process.env.VITE_USE_MOCKS = "false";
  browser.clear();
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { EstoquePage } = await import("../src/modules/inventory/pages/EstoquePage");

  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  seedContext(permissions);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ items: [], data: { items: [], costsVisible: true } }), { headers: { "content-type": "application/json" } })) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <TenantProvider>
            <PermissionProvider>
              <EstoquePage />
            </PermissionProvider>
          </TenantProvider>
        </AuthProvider>
      </MemoryRouter>,
    ));
    await React.act(async () => { for (let step = 0; step < 30; step++) await Promise.resolve(); });
    return serialize(container);
  } finally {
    await React.act(async () => root.unmount());
    globalThis.fetch = originalFetch;
  }
}

test("estoque page renderiza cabeçalho, abas Itens|Movimentações, ações gated, totais reais e vazio (D-007)", async () => {
  const html = await renderEstoque([
    "inventory_items:read",
    "inventory_items:create",
    "inventory_items:update",
    "stock_movements:read",
    "stock_movements:create",
  ]);

  assert.match(html, /Estoque/);
  // Abas — F7b entrega a Contagem (não é mais aba morta): as três precisam aparecer.
  assert.match(html, /Itens</);
  assert.match(html, /Movimentações</);
  assert.match(html, /Contagem</);
  // Ações do cabeçalho (gated por criação).
  assert.match(html, /Novo item/);
  assert.match(html, /Movimento</);
  // Tira de totais reais sempre presente (renderiza mesmo vazio).
  assert.match(html, /Itens ativos/);
  assert.match(html, /Abaixo do mínimo/);
  assert.match(html, /Movimentações no período/);
  // Estado vazio da aba Itens (modo demonstração não fabrica linhas).
  assert.match(html, /Nenhum item encontrado/);
  // D-007: NENHUM dado fabricado da casca estática antiga.
  assert.doesNotMatch(html, /NF-e 4471/);
  assert.doesNotMatch(html, /Indústria Alfa/);
  assert.doesNotMatch(html, /Fornecedor Beta/);
  assert.doesNotMatch(html, /Resistor 10k/);
  assert.doesNotMatch(html, /Cabo USB-C/);
  assert.doesNotMatch(html, /1\.284/);
});

test("estoque page esconde 'Novo item' e 'Movimento' sem permissão de criação", async () => {
  const html = await renderEstoque(["inventory_items:read", "stock_movements:read"]);

  assert.match(html, /Estoque/);
  assert.match(html, /Itens</);
  assert.match(html, /Movimentações</);
  assert.match(html, /Nenhum item encontrado/);
  // Sem inventory_items:create / stock_movements:create → botões de criação ausentes.
  assert.doesNotMatch(html, /Novo item/);
  assert.doesNotMatch(html, /Movimento</);
});

test("estoque page aba Movimentações via URL: filtros PT-BR, vazio real e nada fabricado", async () => {
  const html = await renderEstoque(
    ["inventory_items:read", "stock_movements:read", "stock_movements:create"],
    "/inventory?tab=movimentacoes",
  );

  // Filtros da aba (item/tipo) com vocabulário PT-BR do domínio.
  assert.match(html, /Todos os tipos/);
  assert.match(html, /Entrada/);
  assert.match(html, /Saída/);
  assert.match(html, /Consumo/);
  assert.match(html, /Ajuste/);
  // Estado vazio da aba Movimentações.
  assert.match(html, /Nenhuma movimentação encontrada/);
  // Imutabilidade comunicada; sem linhas fabricadas.
  assert.match(html, /definitivas/);
  assert.doesNotMatch(html, /NF-e 4471|Indústria Alfa|Fornecedor Beta/);
});

test("estoque F7b: aba Contagem presente e 'Nova contagem' gated por cycle_counts:create", async () => {
  // Com leitura+criação de contagem → botão 'Nova contagem' aparece na aba Contagem.
  const withCreate = await renderEstoque(
    ["inventory_items:read", "stock_movements:read", "cycle_counts:read", "cycle_counts:create"],
    "/inventory?tab=contagem",
  );
  assert.match(withCreate, /Contagem</); // aba legítima (F7b)
  assert.match(withCreate, /Contagens cíclicas/); // card da lista de sessões
  assert.match(withCreate, /Nova contagem/);
  assert.match(withCreate, /Nenhuma contagem encontrada/); // estado vazio real (D-007)
  assert.doesNotMatch(withCreate, /NF-e 4471|Indústria Alfa|Fornecedor Beta/);

  // Só leitura → sem 'Nova contagem', mas com acesso à lista.
  const readOnly = await renderEstoque(["inventory_items:read", "cycle_counts:read"], "/inventory?tab=contagem");
  assert.match(readOnly, /Contagens cíclicas/);
  assert.doesNotMatch(readOnly, /Nova contagem/);

  // Sem cycle_counts:read → estado de acesso não permitido (não vaza dados).
  const noAccess = await renderEstoque(["inventory_items:read"], "/inventory?tab=contagem");
  assert.match(noAccess, /Sem acesso à contagem cíclica/);
  assert.doesNotMatch(noAccess, /Nova contagem/);
});

test("estoque F7b: 'Recalcular ABC' e chip 'Repor' gated por inventory_items:update na aba Itens", async () => {
  // Com update → botão de recálculo ABC visível na área da aba Itens.
  const withUpdate = await renderEstoque(["inventory_items:read", "inventory_items:update"]);
  assert.match(withUpdate, /Recalcular ABC/);
  // Toggle de reposição do F7b sempre presente na aba Itens (a coluna 'Ponto de pedido'
  // só aparece com linhas; em modo demonstração a lista é vazia — D-007).
  assert.match(withUpdate, /Precisa repor/);
  // Sem dados fabricados.
  assert.doesNotMatch(withUpdate, /Resistor 10k|Cabo USB-C/);

  // Sem update → 'Recalcular ABC' não renderiza (some, não fica desabilitado de enfeite).
  const withoutUpdate = await renderEstoque(["inventory_items:read"]);
  assert.doesNotMatch(withoutUpdate, /Recalcular ABC/);
});
