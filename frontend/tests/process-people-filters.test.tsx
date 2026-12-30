import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

import { buildQuery } from "../src/modules/patios/processes/processes.service";
import { buildProcessListFilters } from "../src/modules/patios/processes/processes.list";

test("T-14: a lacuna de proprietário filtra o universo do servidor, inclusive total e página", () => {
  const filters = buildProcessListFilters({
    queue: "all", status: "all", yardId: "", vehicleTypeId: "", search: "", authority: "",
    periodStart: "", periodEnd: "", missingRequiredEntryPhotos: false, sort: null,
    page: 2, pageSize: 20, personGap: "missing_owner",
  });
  const query = buildQuery(filters);
  assert.match(query, /person_gap=missing_owner/);
  assert.match(query, /offset=20/);
});

test("T-14: o bloco da lista aplica person_gap no servidor e o filtro sai em um clique", async () => {
  process.env.VITE_USE_MOCKS = "false";
  const dom = installMiniDom();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { ProcessosPage } = await import("../src/modules/patios/processes/pages/ProcessosPage");
  const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
  const { mockSession } = await import("../src/mocks/auth/context");
  const permissions = ["impound:read", "impound:update"];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-filter", tenantName: "Organização", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Operação", permissions, enabledModules: ["patios"], scope: "tenant" }));
  const queries: URLSearchParams[] = [];
  let savedGap: string | null = null;
  let savedBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "");
    const url = new URL(`http://x${path}`);
    if (url.pathname === "/parties/process-filters/preferences") {
      if (init?.method === "PUT") savedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ data: { personGap: savedGap } }), { status: 200 });
    }
    if (url.pathname === "/impound-processes") {
      if (url.searchParams.get("limit") !== "1") queries.push(url.searchParams);
      const missing = url.searchParams.get("person_gap") === "missing_owner";
      const items = url.searchParams.get("limit") === "1" ? [] : [{ id: missing ? "proc-sem" : "proc-todos", vehiclePlate: missing ? "SEM1A23" : "TOD1A23", status: "ACTIVE_CUSTODY", statusLabel: "Custódia ativa", enteredAt: "2026-12-01T12:00:00.000Z", restrictionAlerts: [] }];
      return new Response(JSON.stringify({ items, pagination: { limit: 20, offset: 0, total: missing ? 1 : 2 } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  }) as typeof fetch;
  const host = dom.doc.createElement("div");
  dom.doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  const h = React.createElement;
  await React.act(async () => root.render(h(MemoryRouter, { initialEntries: ["/patios/processos"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ProcessosPage)))))));
  const settle = async () => { for (let i = 0; i < 8; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  await settle();
  assert.doesNotMatch(text(host), /Começar do zero/, "a barra não oferece reset sem filtros");
  const card = elements(host, (element) => element.localName === "button" && element.getAttribute("aria-label") === "Sem proprietário")[0];
  assert.ok(card, text(host));
  await React.act(async () => { (propsOf(card).onClick as () => void)(); });
  await settle();
  assert.equal(queries.at(-1)?.get("person_gap"), "missing_owner");
  assert.match(text(host), /1 registro\(s\)/);
  const clear = elements(host, (element) => element.localName === "button" && element.getAttribute("aria-label") === "Limpar filtro de pessoa")[0];
  assert.ok(clear);
  await React.act(async () => { (propsOf(clear).onClick as () => void)(); });
  await settle();
  assert.equal(queries.at(-1)?.get("person_gap"), null);
  await React.act(async () => root.unmount());

  savedGap = "owner_missing_address";
  queries.length = 0;
  const secondHost = dom.doc.createElement("div");
  dom.doc.body.appendChild(secondHost);
  const secondRoot = createRoot(secondHost as unknown as Element);
  await React.act(async () => secondRoot.render(h(MemoryRouter, { initialEntries: ["/patios/processos"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ProcessosPage)))))));
  await settle();
  assert.equal(queries.at(-1)?.get("person_gap"), "owner_missing_address", "a preferência do ator volta do servidor");
  const reset = elements(secondHost, (element) => element.localName === "button" && text(element).includes("Começar do zero"))[0];
  assert.ok(reset);
  await React.act(async () => { (propsOf(reset).onClick as () => void)(); });
  await settle();
  assert.equal(savedBody?.person_gap, null);
  assert.equal(queries.at(-1)?.get("person_gap"), null);
  await React.act(async () => secondRoot.unmount());
});
