import assert from "node:assert/strict";
import test from "node:test";

import type { ProcessDetail } from "../src/modules/patios/processes/processes.types";
import { elements, installMiniDom, propsOf } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation, useNavigate } = await import("react-router-dom");
const { ProcessoAtosPanel } = await import("../src/modules/patios/processes/components/ProcessoAtosPanel");
const { DuplicateWorkOrderModal } = await import("../src/modules/work-orders/components/DuplicateWorkOrderModal");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const context = { tenantId: "org-casca" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json" },
});

const actions = [
  {
    name: "reentrada",
    endpoint: "/impound-processes/processo-a/reentry",
    response: { data: { reentry: { newProcessId: "processo-b" } } },
    destination: "/patios/processos/processo-b",
    screen: () => h(ProcessoAtosPanel, {
      process: { id: "processo-a", status: "RELEASED" } as ProcessDetail,
      activeHold: null, context, onDone: () => {},
    }),
    async submit() {
      const [reason] = elements(dom.doc.body, (el) => el.getAttribute("id") === "ato-reentrada-motivo");
      assert.ok(reason);
      const change = propsOf(reason).onChange as (event: { target: { value: string } }) => void;
      await act(async () => change({ target: { value: "NEW_REMOVAL" } }));
      const [submit] = elements(dom.doc.body, (el) => el.getAttribute("aria-label") === "Reentrar no pátio");
      assert.ok(submit);
      assert.ok(!propsOf(submit).disabled);
      await act(async () => submit.click());
    },
  },
  {
    name: "duplicação da OS",
    endpoint: "/work-orders/os-a/duplicate",
    response: { data: { id: "os-b", title: "Ordem duplicada", status: "open", priority: "medium" } },
    destination: "/work-orders/os-b",
    screen: () => h(DuplicateWorkOrderModal, {
      workOrderId: "os-a", workOrderCode: "OS-1", storedIsVehicle: false, context, onClose: () => {},
    }),
    async submit() {
      const [form] = elements(dom.doc.body, (el) => el.localName === "form");
      assert.ok(form);
      const submit = propsOf(form).onSubmit as (event: { preventDefault: () => void }) => void;
      await act(async () => { void submit({ preventDefault: () => {} }); });
    },
  },
];

for (const action of actions) {
  test(`T-12 ${action.name}: só abre o destino se a tela de origem continuar aberta`, async (t) => {
    for (const leave of [false, true]) {
      await t.test(leave ? "resposta recebida após sair" : "resposta recebida na tela de origem", async () => {
        dom.storage.clear();
        setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions: ["impound:create", "impound:transition"] } });
        let complete: ((response: Response) => void) | undefined;
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
          const pathname = new URL(String(input), "http://localhost").pathname;
          if (init?.method === "POST" && pathname.endsWith(action.endpoint)) {
            return new Promise<Response>((resolve) => { complete = resolve; });
          }
          if (pathname.endsWith("/work-orders/options/yards")) {
            return json(200, { data: { yards: [{ id: "patio-a", name: "Pátio A" }] } });
          }
          return json(404, {});
        };

        let currentPath = "";
        let navigate: ReturnType<typeof useNavigate> | undefined;
        function LocationProbe() {
          currentPath = useLocation().pathname;
          navigate = useNavigate();
          return null;
        }
        const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
        const root = createRoot(container as unknown as Element);
        try {
          await act(async () => {
            root.render(h(MemoryRouter, { initialEntries: ["/origem"] },
              h(LocationProbe),
              h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
                h(Routes, null, h(Route, { path: "/origem", element: action.screen() }), h(Route, { path: "*", element: null })),
              ))),
            ));
          });
          await action.submit();
          assert.ok(complete, `a ação enviou POST ${action.endpoint}`);
          const respond = complete;
          if (leave) {
            assert.ok(navigate);
            const go = navigate;
            await act(async () => { void go("/escolhida"); });
            assert.equal(currentPath, "/escolhida");
          }
          await act(async () => respond(json(201, action.response)));
          assert.equal(currentPath, leave ? "/escolhida" : action.destination);
        } finally {
          await act(async () => root.unmount());
          dom.doc.body.removeChild(container);
          globalThis.fetch = originalFetch;
        }
      });
    }
  });
}
