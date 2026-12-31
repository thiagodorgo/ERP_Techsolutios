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
  const props = { processId: "process-1", context: { tenantId: "org-1" }, release: { id: "release-1", version: "release-1:1", recipientName: null } as ReleaseDto, checks: [], busy: false, error: null, onRecipient: async (input: RecipientInput) => { captured = input; return { saved: true }; }, onCheck: () => undefined };
  await React.act(async () => root.render(React.createElement(DossieLiberacao, { ...props, canProcess: true })));
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const inputs = elements(host, (element) => element.localName === "input");
  const choice = inputs[0];
  assert.ok(choice, `text=${text(host)}`);
  await React.act(async () => { (propsOf(choice).onChange as () => void)(); });
  const invoice = inputs[1];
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

test("T-07: terceiro da lista exige autorização antes de salvar", async () => {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { DossieLiberacao } = await import("../src/modules/patios/release/components/DossieLiberacao");
  globalThis.fetch = (async (input: RequestInfo | URL) => new Response(JSON.stringify(
    String(input).endsWith("/insights") ? { data: [] } : { data: [
      { id: "role-owner", partyId: "owner-1", role: "OWNER", roleLabel: "Proprietário", endedAt: null, snapshot: { displayName: "O. W.", document: "***111" } },
      { id: "role-buyer", partyId: "buyer-1", role: "BUYER", roleLabel: "Comprador", endedAt: null, snapshot: { displayName: "B. Y.", document: "***222" } },
    ] },
  ), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  let captured: RecipientInput | null = null;
  await React.act(async () => root.render(React.createElement(DossieLiberacao, { processId: "process-1", context: { tenantId: "org-1" }, release: { id: "release-1", version: "release-1:1", recipientName: null } as ReleaseDto, checks: [], canProcess: true, busy: false, error: null, onRecipient: async (input) => { captured = input; return { saved: true }; }, onCheck: () => undefined })));
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const radios = elements(host, (element) => element.localName === "input");
  await React.act(async () => { (propsOf(radios[1]).onChange as () => void)(); });
  await React.act(async () => { (propsOf(radios[2]).onChange as () => void)(); });
  const save = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Salvar quem retira"));
  assert.ok(save);
  assert.equal(propsOf(save).disabled, true);
  const authorization = elements(host, (element) => element.localName === "input").find((element) => element.getAttribute("id") === "release-recipient-authorization");
  assert.ok(authorization);
  await React.act(async () => { (propsOf(authorization).onChange as (event: unknown) => void)({ target: { value: "Autorização registrada" } }); });
  assert.equal(propsOf(save).disabled, false);
  await React.act(async () => save.click());
  assert.equal(captured?.recipientPartyId, "buyer-1");
  assert.equal(captured?.recipientAuthorization, "Autorização registrada");
  await React.act(async () => root.unmount());
});

test("T-07: resposta antiga não permite salvar retirada após falha de atualização", async () => {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { DossieLiberacao } = await import("../src/modules/patios/release/components/DossieLiberacao");
  let fail = false;
  globalThis.fetch = (async () => fail
    ? new Response(JSON.stringify({ error: { code: "UNAVAILABLE" } }), { status: 503, headers: { "Content-Type": "application/json" } })
    : new Response(JSON.stringify({ data: [{ id: "role-owner", partyId: "owner-1", role: "OWNER", roleLabel: "Proprietário", endedAt: null, snapshot: { displayName: "O. W.", document: "***111" } }] }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  let calls = 0;
  const props = { processId: "process-1", release: { id: "release-1", version: "release-1:1", recipientName: null } as ReleaseDto, checks: [], canProcess: true, busy: false, error: null, onRecipient: async () => { calls += 1; return { saved: true }; }, onCheck: () => undefined };
  await React.act(async () => root.render(React.createElement(DossieLiberacao, { ...props, context: { tenantId: "org-1", token: "initial" } })));
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  let radios = elements(host, (element) => element.localName === "input");
  await React.act(async () => { (propsOf(radios[0]).onChange as () => void)(); (propsOf(radios[1]).onChange as () => void)(); });
  fail = true;
  await React.act(async () => root.render(React.createElement(DossieLiberacao, { ...props, context: { tenantId: "org-1", token: "renewed" } })));
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  assert.match(text(host), /Dados desatualizados/);
  assert.match(text(host), /Atualize as pessoas antes de salvar a retirada/);
  const save = elements(host, (element) => element.localName === "button").find((element) => text(element).includes("Salvar quem retira"));
  assert.ok(save);
  assert.equal(propsOf(save).disabled, true);
  await React.act(async () => save.click());
  assert.equal(calls, 0);
  await React.act(async () => root.unmount());
});
