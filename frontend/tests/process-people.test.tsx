import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const { doc } = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ProcessPeopleCard } = await import("../src/modules/patios/processes/components/ProcessPeopleCard");

test("T-06: o cartão real mostra o papel e o retrato mascarado recebido do servidor", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const body = url.endsWith("/parties/insights")
      ? { data: [{ partyId: "party-1", erpCount: 2, historicalCount: null, avgRoleDelayHours: 3 }] }
      : { data: [{ id: "role-1", processId: "process-1", partyId: "party-1", role: "OWNER", roleLabel: "Proprietário", source: "MANUAL", effectiveAt: "2026-12-01T12:00:00.000Z", endedAt: null, snapshot: { displayName: "T. S.", document: "***123", contacts: [] }, party: { displayName: "Nome de cadastro", document: "12345678901" }, recordedByName: "Operador" }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const rootElement = doc.createElement("div");
  doc.body.appendChild(rootElement);
  const root = createRoot(rootElement as unknown as Element);
  await React.act(async () => {
    root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1", permissions: ["impound:read"] }, canUpdate: false, onChanged: () => undefined }));
  });
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.match(text(rootElement), /Proprietário/);
  assert.match(text(rootElement), /T\. S\./);
  assert.match(text(rootElement), /\*\*\*123/);
  assert.doesNotMatch(text(rootElement), /12345678901|Nome de cadastro/);
  assert.equal(elements(rootElement, (element) => element.localName === "button").some((button) => text(button).includes("Registrar pessoa")), false);
  assert.equal(calls.some((url) => url.includes("/impound-processes/process-1/parties")), true);
  await React.act(async () => root.unmount());
});
