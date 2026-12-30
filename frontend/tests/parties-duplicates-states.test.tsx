import assert from "node:assert/strict";
import test from "node:test";

import { installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { mockSession } = await import("../src/mocks/auth/context");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { DuplicadasPage } = await import("../src/modules/registry/parties/pages/DuplicadasPage");

const permissions = ["parties:read", "parties:merge"];
const tenantId = "org-duplicadas";

for (const unavailable of [false, true]) {
  const state = unavailable ? "erro de carregamento" : "fila vazia";
  test("P-732-DUPLICADAS-ESTADOS: " + state, async (context) => {
    dom.storage.clear();
    setStoredSessionPermissions({
      ...mockSession,
      tenant: { id: tenantId, name: "Organização de exemplo" },
      user: { ...mockSession.user, roles: ["Gestor Operacional"] },
    }, permissions);
    dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
      tenantId, tenantName: "Organização de exemplo", tenantStatus: "active", role: "Gestor Operacional",
      permissions, enabledModules: ["customers"], scope: "tenant",
    }));
    const requested: string[] = [];
    context.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      requested.push(path);
      const status = unavailable && path.endsWith("/duplicates") ? 503 : 200;
      const data = path.endsWith("/duplicates") ? { rows: [], total: 0, page: 1, pageSize: 25 } : [];
      return new Response(JSON.stringify({ data }), { status, headers: { "content-type": "application/json" } });
    });

    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    try {
      await React.act(async () => {
        root.render(
          <MemoryRouter initialEntries={["/cadastros/pessoas?vista=duplicadas"]}>
            <AuthProvider>
              <TenantProvider>
                <PermissionProvider>
                  <DuplicadasPage />
                </PermissionProvider>
              </TenantProvider>
            </AuthProvider>
          </MemoryRouter>,
        );
      });
      assert.ok(requested.includes("/api/v1/parties/duplicates"));
      const screen = text(container);
      if (unavailable) {
        assert.match(screen, /Não foi possível carregar/);
        assert.match(screen, /Tentar de novo/);
        assert.doesNotMatch(screen, /Nenhuma pessoa parecida/);
      } else {
        assert.match(screen, /Nenhuma pessoa parecida/);
        assert.doesNotMatch(screen, /Não foi possível carregar/);
      }
    } finally {
      await React.act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    }
  });
}
