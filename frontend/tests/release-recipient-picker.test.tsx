import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";
import type { RecipientInput, ReleaseDto } from "../src/modules/patios/release/release.types";

process.env.VITE_USE_MOCKS = "false";
const { doc } = installMiniDom();
const { setRecipient } = await import("../src/modules/patios/release/release.service");

test("T-07: a gravação de quem retira envia a pessoa ativa e o papel da nota ao servidor", async () => {
  let received: Record<string, unknown> = {};
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    received = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ data: { id: "release-1", processId: "process-1", kind: "STANDARD", status: "IN_PROGRESS" } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  await setRecipient({ tenantId: "org-1", permissions: ["release:process"] }, "process-1", {
    recipientPartyId: "party-1", recipientRelationship: "DRIVER", invoiceRecipient: "DRIVER",
  });
  assert.equal(received.recipient_party_id, "party-1");
  assert.equal(received.recipient_relationship, "DRIVER");
  assert.equal(received.invoice_recipient, "DRIVER");
});

test("T-07: a escolha visual usa o ID da pessoa ativa e a ação some sem release:process", async () => {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { DossieLiberacao } = await import("../src/modules/patios/release/components/DossieLiberacao");
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify(
    String(input).endsWith("/insights") ? { data: [] } : { data: [{ id: "role-1", partyId: "party-1", role: "DRIVER", roleLabel: "Condutor", endedAt: null, snapshot: { displayName: "T. S.", document: "***123" } }] },
  ), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  let captured: RecipientInput | null = null;
  const props = { processId: "process-1", context: { tenantId: "org-1" }, release: { id: "release-1", recipientName: null } as ReleaseDto, checks: [], busy: false, error: null, onRecipient: (input: RecipientInput) => { captured = input; }, onCheck: () => undefined };
  await React.act(async () => root.render(React.createElement(DossieLiberacao, { ...props, canProcess: true })));
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const inputs = elements(host, (element) => element.localName === "input");
  const choice = inputs[0];
  assert.ok(choice, `text=${text(host)}`);
  await React.act(async () => { (propsOf(choice).onChange as () => void)(); });
  const invoice = inputs[2];
  assert.ok(invoice);
  await React.act(async () => { (propsOf(invoice).onChange as () => void)(); });
  const save = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Salvar quem retira"));
  assert.ok(save);
  await React.act(async () => save.click());
  assert.equal(captured?.recipientPartyId, "party-1");
  assert.equal(captured?.invoiceRecipient, "DRIVER");
  await React.act(async () => root.render(React.createElement(DossieLiberacao, { ...props, canProcess: false })));
  assert.equal(elements(host, (element) => element.localName === "button").some((element) => text(element).includes("Salvar quem retira")), false);
  await React.act(async () => root.unmount());
});
