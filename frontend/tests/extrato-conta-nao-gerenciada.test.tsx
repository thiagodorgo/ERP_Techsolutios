import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { ExtratoProfissionalPage } = await import("../src/modules/fleet/statement/pages/ExtratoProfissionalPage");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const h = React.createElement;
const act = React.act;
const ID = "11111111-1111-4111-8111-111111111111";
const installment = { id: "i1", operatorProfileId: ID, groupId: "g1", entryType: "adjustment", direction: "debit", description: "Adiantamento", amount: 100, currency: "BRL", installmentNumber: 1, installmentTotal: 1, dueDate: "2027-01-10T12:00:00.000Z", competencia: "2027-01", status: "pending", runningBalance: -100, createdAt: "2026-12-22T12:00:00.000Z" };

for (const manageable of [false, true]) {
  test(`extrato: ${manageable ? "quem gerencia lança e retira" : "quem só consulta é avisado e não recebe os botões"}`, async () => {
    const previous = globalThis.fetch;
    globalThis.fetch = async (input) =>
      Response.json(
        String(input).includes("/professional-statements")
          ? { operatorProfileId: ID, professionalName: "Profissional", manageable, summary: { currentBalance: -100, totalDebits: 100, totalCredits: 0, count: 1 }, items: [installment], pagination: { limit: 100, offset: 0, total: 1 } }
          : { items: [], pagination: { limit: 100, offset: 0, total: 0 } },
      );
    const permissions = ["professional_statements:read", "professional_statements:create", "professional_statements:update"];
    dom.storage.clear();
    setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
    dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização", tenantStatus: "active", role: "Financeiro", permissions, enabledModules: [], scope: "tenant" }));
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    try {
      await act(async () =>
        root.render(h(MemoryRouter, { initialEntries: [`/fleet/statement/${ID}`] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Routes, null, h(Route, { path: "/fleet/statement/:operatorProfileId", element: h(ExtratoProfissionalPage) }))))))),
      );
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
      // "Retirar" fica no detalhe da linha.
      await act(async () => elements(container, (el) => el.getAttribute("data-row-key") === "i1")[0]!.click());
      const labels = elements(container, (el) => el.localName === "button").map((el) => text(el).trim());
      assert.equal(labels.includes("Novo ajuste"), manageable, labels.join(" | "));
      assert.equal(labels.includes("Retirar"), manageable, labels.join(" | "));
      assert.equal(text(container).includes("não pode lançar nem retirar"), !manageable);
    } finally {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
      globalThis.fetch = previous;
    }
  });
}
