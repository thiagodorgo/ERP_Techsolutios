import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const { doc } = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ProcessPeopleCard } = await import("../src/modules/patios/processes/components/ProcessPeopleCard");

test("T-15: histórico ausente não vira zero e o próximo requisito tem ação", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify(
    String(input).endsWith("/insights")
      ? { data: [{ partyId: "party-2", erpCount: 1, historicalCount: null, avgRoleDelayHours: 5.5 }] }
      : { data: [{ id: "role-2", processId: "process-1", partyId: "party-2", role: "BUYER", roleLabel: "Comprador", source: "MANUAL", effectiveAt: "2026-12-01T12:00:00.000Z", endedAt: null, snapshot: { displayName: "B. A.", document: "***987", contacts: [] }, party: { displayName: "B. A." }, recordedByName: null }] },
  ), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1", permissions: ["impound:update"] }, canUpdate: true, enteredAt: "2026-12-01T05:00:00.000Z", onChanged: () => undefined })));
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const row = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Comprador"));
  assert.ok(row);
  await React.act(async () => row.click());
  assert.match(text(host), /histórico ainda não disponível/);
  assert.match(text(host), /5\.5 h/);
  assert.match(text(host), /Registro acima da média/);
  assert.equal(elements(host, (element) => element.localName === "button").some((element) => text(element).includes("Registrar proprietário")), true);
  await React.act(async () => root.unmount());
});
