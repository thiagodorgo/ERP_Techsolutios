import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { LiquidacaoPanel } = await import("../src/modules/patios/settlement/components/LiquidacaoPanel");

test("liquidação: venda importada mostra o aviso e nenhum botão", async () => {
  const permissions = ["impound:read", "impound:transition"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-teste", tenantName: "Organização de teste", tenantStatus: "active",
    branchId: "filial", branchName: "Matriz", role: "Gestor Operacional", permissions,
    enabledModules: ["patios"], scope: "tenant",
  }));
  const cases = [
    { soldAmount: "100.00", message: "Venda feita no sistema antigo. O valor foi recebido lá e não é repartido aqui." },
    { soldAmount: null, message: "Venda feita no sistema antigo, sem valor informado. Nada é repartido aqui." },
  ];
  for (const { soldAmount, message } of cases) {
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      if (String(input).endsWith("/auction")) {
        return Response.json({
          status: "AUCTION_CLOSED",
          attempts: [{ id: "venda", processId: "processo", roundNumber: 1, outcome: "SOLD", saleOrigin: "LEGACY_IMPORT", soldAmount }],
          edicts: [],
        });
      }
      return Response.json({ error: { reason: "settlement_not_found" } }, { status: 404 });
    };
    try {
      await React.act(async () => {
        root.render(
          <AuthProvider>
            <TenantProvider>
              <PermissionProvider>
                <LiquidacaoPanel process={{ id: "processo", status: "AUCTION_CLOSED" } as never} context={{}} onDone={() => {}} />
              </PermissionProvider>
            </TenantProvider>
          </AuthProvider>,
        );
      });
      assert.ok(text(container).includes(message), text(container));
      assert.equal(elements(container, (el) => ["button", "form"].includes(el.localName)).length, 0);
    } finally {
      await React.act(async () => root.unmount());
      globalThis.fetch = originalFetch;
    }
  }
});

test("D9b: venda de leiloeiro oculta distribuição; venda interna mantém o formulário", async () => {
  const permissions = ["impound:read", "impound:transition"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-teste", tenantName: "Organização de teste", tenantStatus: "active", branchId: "filial", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }));
  const originalFetch = globalThis.fetch;
  try {
    for (const conduct of ["AUCTIONEER", "INTERNAL"]) {
      const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
      const root = createRoot(container as unknown as Element);
      globalThis.fetch = async (input) => String(input).endsWith("/auction")
        ? Response.json({ status: "AUCTION_CLOSED", attempts: [{ id: "venda", processId: "processo", roundNumber: 1, outcome: "SOLD", soldAmount: "100.00" }], edicts: [{ id: "edital", processId: "processo", roundNumber: 1, conduct }] })
        : Response.json({ error: { reason: "settlement_not_found" } }, { status: 404 });
      try {
        await React.act(async () => root.render(<AuthProvider><TenantProvider><PermissionProvider><LiquidacaoPanel process={{ id: "processo", status: "AUCTION_CLOSED" } as never} context={{}} onDone={() => {}} /></PermissionProvider></TenantProvider></AuthProvider>));
        const forms = elements(container, (el) => el.localName === "form");
        assert.equal(forms.length, conduct === "AUCTIONEER" ? 0 : 1, text(container));
        if (conduct === "AUCTIONEER") assert.match(text(container), /distribuição desta venda é feita pelo leiloeiro/);
      } finally {
        await React.act(async () => root.unmount());
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
