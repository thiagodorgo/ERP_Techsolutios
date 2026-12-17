import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const { doc } = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ProcessPeopleCard } = await import("../src/modules/patios/processes/components/ProcessPeopleCard");
const settle = async () => { for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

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
  await settle();
  assert.match(text(rootElement), /Proprietário/);
  assert.match(text(rootElement), /T\. S\./);
  assert.match(text(rootElement), /\*\*\*123/);
  assert.doesNotMatch(text(rootElement), /12345678901|Nome de cadastro/);
  assert.equal(elements(rootElement, (element) => element.localName === "button").some((button) => text(button).includes("Registrar pessoa")), false);
  assert.equal(calls.some((url) => url.includes("/impound-processes/process-1/parties")), true);
  await React.act(async () => root.unmount());
});

test("T-06: 403 oculta a ação de cadastro e não revela dados do papel", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "FORBIDDEN" } }), { status: 403, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1" }, canUpdate: false, onChanged: () => undefined })));
  await settle();
  assert.match(text(host), /Acesso não permitido/);
  assert.doesNotMatch(text(host), /Registrar pessoa|T\. S\./);
  await React.act(async () => root.unmount());
});

test("T-06: registrar pessoa usa a rota real e o papel novo só aparece após a resposta", async () => {
  let registered: Record<string, unknown> | null = null;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    calls.push(path);
    if (init?.method === "POST") registered = JSON.parse(String(init.body)) as Record<string, unknown>;
    const data = path.endsWith("/insights") ? [] : registered ? [{ id: "role-new", partyId: "party-new", role: "OWNER", roleLabel: "Proprietário", endedAt: null, effectiveAt: "2026-12-01T12:00:00.000Z", snapshot: { displayName: "Pessoa Nova", document: "***111" }, party: { displayName: "Pessoa Nova" } }] : [];
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  await React.act(async () => root.render(React.createElement(ProcessPeopleCard, { processId: "process-1", context: { tenantId: "org-1" }, canUpdate: true, onChanged: () => undefined })));
  await settle();
  assert.match(text(host), /Nenhuma pessoa registrada/);
  const open = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Registrar pessoa"));
  assert.ok(open);
  await React.act(async () => open.click());
  const inputs = elements(host, (element) => element.localName === "input");
  const name = inputs.find((element) => element.parentNode?.textContent.includes("Nome"));
  const document = inputs.find((element) => element.parentNode?.textContent.includes("Documento"));
  assert.ok(name);
  assert.ok(document);
  await React.act(async () => { (propsOf(name).onChange as (event: unknown) => void)({ target: { value: "Pessoa Nova" } }); });
  await React.act(async () => { (propsOf(document).onChange as (event: unknown) => void)({ target: { value: "12345678911" } }); });
  const save = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Salvar pessoa"));
  assert.ok(save);
  await React.act(async () => save.click());
  await settle();
  assert.equal(registered?.role, "OWNER");
  assert.equal(registered?.display_name, "Pessoa Nova");
  assert.equal(calls.some((url) => url.endsWith("/impound-processes/process-1/parties")), true);
  assert.match(text(host), /Pessoa Nova/);
  await React.act(async () => root.unmount());
});
